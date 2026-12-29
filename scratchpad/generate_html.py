import json, html

ROOT='/workspace/chats/1c58288e6b6a5237754e0972'
data=json.load(open(ROOT+'/scratchpad/visual_review_data.json'))

def esc(x):
    return html.escape(str(x)) if x is not None else ''

def img_tag(p):
    url=p.get('url')
    if not url:
        return '<div class="missing">нет URL</div>'
    if url.startswith('http'):
        return '<div class="missing">внешний URL, файл не скачан<br><a href="%s" target="_blank">%s</a></div>' % (esc(url), esc(url[:60]))
    rel='../public'+url
    if p.get('file_exists'):
        return '<img src="%s" loading="lazy" alt="photo %s">' % (esc(rel), esc(p.get('photo_id')))
    else:
        return '<div class="missing">файл отсутствует<br>%s</div>' % esc(url)

def meta(p, extra=''):
    lines=[]
    lines.append('photo_id: %s' % esc(p.get('photo_id')))
    if 'current_car_id' in p:
        lines.append('текущая карточка: %s' % esc(p.get('current_car_reg') or p.get('current_car_id')))
    if 'car_reg' in p:
        lines.append('карточка: %s' % esc(p.get('car_reg')))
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
    if extra:
        lines.append(extra)
    return '<br>'.join(lines)

cards=[]
# Merge pairs
cards.append('<h1>Визуальный аудит (read-only)</h1>')
cards.append('<p>Локальный просмотрщик. Файлы берутся из public/images по URL из БД. Внешние/отсутствующие файлы явно помечены.</p>')
cards.append('<h2>1. Восемь неподтверждённых слияний карточек</h2>')
for mp in data['merge_pairs']:
    cards.append('<section class="pair">')
    cards.append('<h3>%s → %s</h3>' % (esc(mp['old_reg']), esc(mp['new_reg'])))
    oc=mp['old_car_snapshot'] or {}
    nc=mp['new_car_current'] or {}
    cards.append('<div class="carinfo"><b>Старая карточка (снимок 24.12):</b> %s | год %s | серия %s | город %s | источник %s | создано %s</div>' % (
        esc(oc.get('registry_no')), esc(oc.get('year')), esc(oc.get('series')), esc(oc.get('city')), esc(oc.get('source')), esc(oc.get('created_at'))))
    cards.append('<div class="carinfo"><b>Новая карточка (текущая БД):</b> %s | год %s | серия %s | город %s | источник %s | создано %s</div>' % (
        esc(nc.get('registry_no')), esc(nc.get('year')), esc(nc.get('series')), esc(nc.get('city')), esc(nc.get('source')), esc(nc.get('created_at'))))
    cards.append('<h4>Фото старой карточки (из снимка 24.12)</h4>')
    cards.append('<div class="grid">')
    for p in mp['old_photos_from_snapshot']:
        cards.append('<div class="card">%s<div class="meta">%s</div></div>' % (img_tag(p), meta(p, 'в снимке car_id: %s' % esc(p.get('current_car_id') or ''))))
    cards.append('</div>')
    cards.append('<h4>Фото новой карточки (текущая БД)</h4>')
    cards.append('<div class="grid">')
    for p in mp['new_photos_current']:
        cards.append('<div class="card">%s<div class="meta">%s</div></div>' % (img_tag(p), meta(p)))
    cards.append('</div>')
    cards.append('</section>')

# phash pair
cards.append('<h2>2. Пара RE-1984-143 / RE-1984-323 (pHash-группы 29–36)</h2>')
cards.append('<div class="grid">')
for p in data['phash_pair']['photos']:
    cards.append('<div class="card">%s<div class="meta">%s</div></div>' % (img_tag(p), meta(p)))
cards.append('</div>')

# near 9
cards.append('<h2>3. Девять near-lev фото, оставшихся на целевой карточке</h2>')
for p in data['near_photos']:
    cards.append('<section class="pair">')
    cards.append('<h3>photo_id %s</h3>' % esc(p['photo_id']))
    cards.append('<div class="grid one">')
    cards.append('<div class="card">%s<div class="meta">%s</div></div>' % (img_tag(p), meta(p)))
    cards.append('</div>')
    cards.append('<div class="carinfo"><b>Текущая карточка:</b> %s</div>' % esc(p.get('current_car_reg')))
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
            cards.append('<div class="carinfo">- %s</div>' % esc(r))
    cards.append('</section>')

html_doc=html_doc='''<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>Visual review</title>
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
</style></head><body>
%s
__CONTENT__</body></html>'''
html_doc=html_doc.replace('__CONTENT__', '\n'.join(cards))

open(ROOT+'/scratchpad/visual_review.html','w').write(html_doc)
print('html written')
