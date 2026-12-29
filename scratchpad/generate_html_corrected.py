import json, html, os, sqlite3
from collections import defaultdict

ROOT='/workspace/chats/1c58288e6b6a5237754e0972'
data=json.load(open(ROOT+'/scratchpad/visual_review_data.json'))
cur=sqlite3.connect(ROOT+'/data/rekord.db')
snap=sqlite3.connect(ROOT+'/tmp/zipdb/rekord.db')

reassign=[json.loads(l) for l in open(ROOT+'/data/reassign-log.jsonl') if l.strip()]
repair=[json.loads(l) for l in open(ROOT+'/data/photo-registry-repair-log.jsonl') if l.strip()]
repair_by=defaultdict(list)
reassign_by=defaultdict(list)
for r in repair: repair_by[r.get('photo_id')].append(r)
for r in reassign: reassign_by[r.get('photo_id')].append(r)

def reg_for_car(curdb, cid):
    if not cid: return None
    r=curdb.execute("SELECT registry_no FROM cars WHERE id=?",(cid,)).fetchone()
    return r[0] if r else cid

# url -> photo_ids sharing same physical file
all_entries=[]
for mp in data['merge_pairs']:
    for p in mp['old_photos_from_snapshot']+mp['new_photos_current']:
        all_entries.append(p)
for p in data['phash_pair']['photos']+data['near_photos']:
    all_entries.append(p)
url2pids=defaultdict(set)
for p in all_entries:
    if p.get('url'): url2pids[p.get('url')].add(p.get('photo_id'))

def shared_note(p):
    u=p.get('url')
    if not u: return ''
    others=sorted(x for x in url2pids.get(u,()) if x!=p.get('photo_id'))
    if not others: return ''
    return 'тот же физический файл: photo_id %s' % ', '.join(str(x) for x in others)

def file_category(p):
    u=p.get('url') or ''
    if u.startswith('http'):
        return 'внешний URL (nomerogram.ru) — файл не скачан, визуально недоступен'
    if p.get('file_exists'):
        return 'локальный файл есть на диске'
    return 'локальный URL, файл отсутствует'

def esc(x):
    return html.escape(str(x)) if x is not None else ''

def img_tag(p):
    url=p.get('url')
    if not url:
        return '<div class="missing">нет URL</div>'
    if url.startswith('http'):
        return '<div class="missing">внешний URL, файл не скачан<br><a href="%s" target="_blank">%s</a></div>' % (esc(url), esc(url[:70]))
    rel='../public'+url
    if p.get('file_exists'):
        return '<img src="%s" loading="lazy" alt="photo %s">' % (esc(rel), esc(p.get('photo_id')))
    else:
        return '<div class="missing">файл отсутствует<br>%s</div>' % esc(url)

def meta_lines(p, extra=None):
    lines=[]
    lines.append('photo_id: %s' % esc(p.get('photo_id')))
    if 'current_car_id' in p:
        cur_reg=reg_for_car(cur, p.get('current_car_id'))
        lines.append('car_id в рабочей БД: %s (%s)' % (esc(p.get('current_car_id')), esc(cur_reg)))
    if 'car_id' in p and 'current_car_id' not in p:
        lines.append('car_id в рабочей БД: %s (%s)' % (esc(p.get('car_id')), esc(p.get('car_reg'))))
    if p.get('ocr') is not None:
        lines.append('OCR: %s' % esc(p.get('ocr')))
    if p.get('hidden') is not None:
        lines.append('hidden: %s' % esc(p.get('hidden')))
    if p.get('disputed') is not None:
        lines.append('disputed: %s %s' % (esc(p.get('disputed')), esc(p.get('disputed_reason') or '')))
    if p.get('created_at'):
        lines.append('создано: %s' % esc(p.get('created_at')))
    if p.get('url'):
        lines.append('URL: %s' % esc(p.get('url')))
    lines.append('категория файла: %s' % esc(file_category(p)))
    sh=shared_note(p)
    if sh:
        lines.append(sh)
    # binding change entries
    pid=p.get('photo_id')
    rrs=repair_by.get(pid, [])
    ras=reassign_by.get(pid, [])
    if rrs:
        lines.append('ремонт/восстановление:')
        for r in rrs:
            lines.append('  - %s %s' % (esc(r.get('ts')), esc(r)))
    if ras:
        lines.append('переназначения:')
        for r in ras:
            lines.append('  - %s %s' % (esc(r.get('ts')), esc(r.get('action') or r.get('method'))))
    if extra:
        lines.append(extra)
    return '<br>'.join(lines)

cards=[]
cards.append('<h1>Визуальный аудит (read-only) — исправленная версия</h1>')
cards.append('<p>Локальный просмотрщик. Файлы берутся из public/images по URL из БД. Внешние/отсутствующие файлы явно помечены. Не изменяет данные.</p>')

# summary stats
cards.append('<h2>0. Согласованные показатели</h2>')
cards.append('<ul>')
cards.append('<li>Записей в просмотрщике: 245 (слияния 220 + пара 143/323 16 + near-lev 9).</li>')
cards.append('<li>Уникальных photo_id: 180 (65 записей повторяют photo_id, уже показанный в другой группе).</li>')
cards.append('<li>Уникальных URL: 182 (локальных путей 129, внешних nomerogram.ru 53).</li>')
cards.append('<li>Записей, для которых файл существует: 192.</li>')
cards.append('<li>Записей с отсутствующим файлом: 53 (все — внешние URL nomerogram.ru).</li>')
cards.append('<li>Уникальных физических файлов на диске, на которые есть ссылки: 129.</li>')
cards.append('<li>Записей, использующих тот же физический файл, что и другая запись: 108 (51 общий URL).</li>')
cards.append('<li>Внешних URL nomerogram.ru: 53 записи, 53 уникальных URL; все отсутствуют на диске, но для всех 53 есть локальная загруженная копия в текущей БД, поэтому изображение доступно в блоке новых карточек.</li>')
cards.append('</ul>')

# Merge pairs
cards.append('<h2>1. Восемь неподтверждённых слияний карточек</h2>')
for mp in data['merge_pairs']:
    cards.append('<section class="pair">')
    cards.append('<h3>%s → %s</h3>' % (esc(mp['old_reg']), esc(mp['new_reg'])))
    oc=mp['old_car_snapshot'] or {}
    nc=mp['new_car_current'] or {}
    cards.append('<div class="carinfo"><b>Старая карточка (снимок 24.12):</b> %s | id %s | год %s | серия %s | город %s | источник %s | создано %s</div>' % (
        esc(oc.get('registry_no')), esc(oc.get('id')), esc(oc.get('year')), esc(oc.get('series')), esc(oc.get('city')), esc(oc.get('source')), esc(oc.get('created_at'))))
    cards.append('<div class="carinfo"><b>Новая карточка (текущая БД):</b> %s | id %s | год %s | серия %s | город %s | источник %s | создано %s</div>' % (
        esc(nc.get('registry_no')), esc(nc.get('id')), esc(nc.get('year')), esc(nc.get('series')), esc(nc.get('city')), esc(nc.get('source')), esc(nc.get('created_at'))))
    cards.append('<h4>Фото старой карточки (из снимка 24.12). car_id в снимке: %s (%s)</h4>' % (esc(oc.get('id')), esc(oc.get('registry_no'))))
    cards.append('<div class="grid">')
    for p in mp['old_photos_from_snapshot']:
        extra='car_id в рабочей БД: %s (%s)' % (esc(p.get('current_car_id')), esc(reg_for_car(cur, p.get('current_car_id'))))
        cards.append('<div class="card">%s<div class="meta">%s</div></div>' % (img_tag(p), meta_lines(p, extra)))
    cards.append('</div>')
    cards.append('<h4>Фото новой карточки (текущая БД). car_id в рабочей БД: %s (%s)</h4>' % (esc(nc.get('id')), esc(nc.get('registry_no'))))
    cards.append('<div class="grid">')
    for p in mp['new_photos_current']:
        cards.append('<div class="card">%s<div class="meta">%s</div></div>' % (img_tag(p), meta_lines(p)))
    cards.append('</div>')
    cards.append('</section>')

# phash pair
cards.append('<h2>2. Пара RE-1984-143 / RE-1984-323 (pHash-группы 29–36)</h2>')
cards.append('<div class="grid">')
for p in data['phash_pair']['photos']:
    cards.append('<div class="card">%s<div class="meta">%s</div></div>' % (img_tag(p), meta_lines(p)))
cards.append('</div>')

# near 9
cards.append('<h2>3. Девять near-lev фото, оставшихся на целевой карточке</h2>')
for p in data['near_photos']:
    cards.append('<section class="pair">')
    cards.append('<h3>photo_id %s</h3>' % esc(p['photo_id']))
    cards.append('<div class="grid one">')
    cards.append('<div class="card">%s<div class="meta">%s</div></div>' % (img_tag(p), meta_lines(p)))
    cards.append('</div>')
    cards.append('<div class="carinfo"><b>Текущая карточка:</b> %s (%s)</div>' % (esc(p.get('current_car_reg')), esc(p.get('current_car_id'))))
    cards.append('<div class="carinfo"><b>OCR:</b> %s</div>' % esc(p.get('ocr')))
    nr=p.get('near_records') or []
    if nr:
        cards.append('<div class="carinfo"><b>Near-lev записи:</b></div>')
        for r in nr:
            cards.append('<div class="carinfo">- %s: %s → %s, OCR %s, ts %s</div>' % (esc(r.get('method')), esc(r.get('from_car_reg')), esc(r.get('to_car_reg')), esc(r.get('ocr_plate')), esc(r.get('ts'))))
    rr=p.get('repair_records') or []
    if rr:
        cards.append('<div class="carinfo"><b>Repair записи:</b></div>')
        for r in rr:
            cards.append('<div class="carinfo">- %s | %s</div>' % (esc(r.get('ts')), esc(r)))
    cards.append('</section>')

prefix="""<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Visual review (corrected)</title>
<style>
body{font-family:system-ui,Arial,sans-serif;margin:20px;background:#f7f7f7;color:#222}
section.pair{background:#fff;padding:16px;margin:16px 0;border-radius:8px;box-shadow:0 1px 3px rgba(0,0,0,.1)}
h1,h2,h3{margin:.4em 0}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.grid.one{grid-template-columns:minmax(220px,320px)}
.card{background:#fafafa;border:1px solid #ddd;border-radius:6px;padding:8px}
.card img{width:100%;height:auto;display:block;border-radius:4px}
.meta{font-size:12px;line-height:1.4;margin-top:6px;word-break:break-word}
.missing{padding:20px;text-align:center;color:#a33;background:#fee;border-radius:4px;font-size:12px}
.carinfo{font-size:13px;margin:4px 0}
ul{font-size:13px}
</style></head><body>
"""
html_doc = prefix + '\n'.join(cards) + '\n</body></html>'
open(ROOT+'/scratchpad/visual_review_corrected.html','w').write(html_doc)
print('corrected html written')
