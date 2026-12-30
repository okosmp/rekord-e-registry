#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Локальное заполнение color_simple для машин с color_source='local' и пустым color_simple.

Глоссарий:
- color_simple — каноническое название цвета на русском (нижний регистр).
- local — цвет, полученный локально (OpenCV). Источник оставляем 'local'.
- human — цвет, заданный человеком; не перезаписываем.

Скрипт:
1. Берёт все машины с color_source='local' и (color_name IS NULL AND color_hex IS NULL
   AND (color_simple IS NULL OR color_simple = '' OR color_simple = 'неизвестно')).
2. Для каждой машины берёт первые N фото (по position), пропуская фото без локального файла.
3. Для каждого фото запускает predict-color.py (модель color_model.npz) и
   recognizeColorLocal (OpenCV majority vote). Выбирает результат, который не "неизвестно",
   при отсутствии уверенного ответа — оставляет NULL (не議院).
4. Если модель ответила "неизвестно" на всех фото — машина остаётся без color_simple.
   Это нужно, чтобы не загаживать реестр слепой догадкой.
5. Лог пишется в data/color-fill-local.log: ts, car_id, reg, n_photos, votes,
   decision, source, note.
6. Также пишет в data/changes (action='update', field='color_simple').
"""

import os, sys, json, sqlite3, time, subprocess, tempfile, shutil
from datetime import datetime, timezone, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, 'data/rekord.db')
PREDICT = os.path.join(ROOT, 'scripts', 'predict-color.py')
LOG = os.path.join(ROOT, 'data', 'color-fill-local.log')
CHANGES_NOTE = 'local color fill: OpenCV majority vote + model, local source kept'

ALIAS = {
    'желтый': 'жёлтый', 'вишневый': 'красный', 'вишнёвый': 'красный',
    'антрацит': 'чёрный', 'темно-синий': 'синий', 'тёмно-синий': 'синий',
    'серебро': 'серебристый', 'золотой': 'жёлтый',
    'черный': 'чёрный', 'зеленый': 'зелёный',
    'тёмно-зелёный': 'зелёный', 'темно-зеленый': 'зелёный',
    'тёмно-серый': 'серый', 'темно-серый': 'серый',
    'светло-серый': 'серый', 'серо-зелёный': 'серый',
    'стальной': 'серебристый', 'тёмно-красный': 'красный', 'темно-красный': 'красный',
    'бежевый металлик': 'бежевый', 'серебристый металлик': 'серебристый',
}

def norm(c):
    if not c:
        return ''
    return ALIAS.get(c.strip().lower(), c.strip().lower())

VALID = {
    'красный','оранжевый','жёлтый','зелёный','голубой','синий','фиолетовый',
    'розовый','коричневый','белый','серый','чёрный','бежевый','золотистый',
    'серебристый','бирюзовый','неизвестно'
}

def is_valid_color(w):
    return w in VALID

def run_predict(path):
    try:
        out = subprocess.run(
            ['python3', PREDICT, path],
            capture_output=True, text=True, timeout=60,
            cwd=ROOT
        )
        word = norm((out.stdout or '').strip().splitlines()[-1] if out.stdout else '')
        if not word or not is_valid_color(word):
            return 'неизвестно', 0.0, 'predict-error'
        # predict-color.py печатает одно слово
        return word, 1.0, 'predict-ok'
    except Exception as e:
        return 'неизвестно', 0.0, f'predict-exc:{type(e).__name__}'

def run_local_opencv(path):
    """Обёртка над recognizeColorLocal (из server/collectors/color.mjs).
    Чтобы не поднимать сервер, вызываем тот же Python-скрипт predict-color.py,
    а OpenCV majority vote — это отдельная логика в server/color-batch.mjs.
    Здесь делаем упрощённый majority vote по HSV-кластерам локально.
    """
    import numpy as np
    import cv2
    img = cv2.imread(path)
    if img is None:
        return 'неизвестно', 0.0
    h, w = img.shape[:2]
    sc = 240.0 / max(w, 1)
    if sc < 1:
        img = cv2.resize(img, (int(w*sc), int(h*sc)), interpolation=cv2.INTER_AREA)
    h, w = img.shape[:2]
    y0, y1, x0, x1 = int(0.10*h), int(0.90*h), int(0.06*w), int(0.94*w)
    reg = img[y0:y1, x0:x1]
    if reg.size == 0:
        reg = img
        y0, y1, x0, x1 = 0, h, 0, w
    hsv = cv2.cvtColor(reg, cv2.COLOR_BGR2HSV)
    H, S, V = hsv[:,:,0].astype(np.int32), hsv[:,:,1].astype(np.int32), hsv[:,:,2].astype(np.int32)
    veg = (H>=35)&(H<=88)&(S>105)
    sky = (H>=88)&(H<=132)&(V>140)
    mask = ~veg & ~sky & (V>40) & ~((V>248)&(S<25))
    if mask.sum() < 200:
        mask = np.ones_like(mask, bool)
    pix = reg[mask].reshape(-1,3).astype(np.float32)
    if len(pix) < 200:
        return 'неизвестно', 0.0
    # k-means 4 кластера, берём самый крупный
    try:
        crit = (cv2.TERM_CRITERIA_EPS|cv2.TERM_CRITERIA_MAX_ITER, 12, 1.0)
        _, lab, centers = cv2.kmeans(pix, 4, None, crit, 2, cv2.KMEANS_PP_CENTERS)
    except Exception:
        return 'неизвестно', 0.0
    lab = lab.flatten()
    cnt = np.bincount(lab, minlength=4)
    top = int(np.argmax(cnt))
    c = centers[top]
    # BGR -> HSV
    hsv_c = cv2.cvtColor(np.array([[c]], dtype=np.uint8), cv2.COLOR_BGR2HSV)[0,0]
    Hc, Sc, Vc = float(hsv_c[0]), float(hsv_c[1])/255.0, float(hsv_c[2])/255.0
    # классификатор по тону/насыщению/яркости (грубая палитра)
    def hue_name(h):
        if h < 15 or h >= 345: return 'красный'
        if h < 45: return 'оранжевый'
        if h < 70: return 'жёлтый'
        if h < 95: return 'зелёный'
        if h < 140: return 'голубой'
        if h < 190: return 'синий'
        if h < 260: return 'фиолетовый'
        if h < 300: return 'розовый'
        return 'красный'
    if Sc < 0.12:
        if Vc > 0.85: return 'белый', float(cnt[top]/len(pix))
        if Vc < 0.18: return 'чёрный', float(cnt[top]/len(pix))
        return 'серый', float(cnt[top]/len(pix))
    if Vc > 0.90 and Sc < 0.30:
        return 'белый', float(cnt[top]/len(pix))
    name = hue_name(Hc)
    # корректировка для бронз/пепел/металлик по низкой насыщенности
    if Sc < 0.25 and Vc > 0.55:
        if name in ('красный','оранжевый'):
            return 'золотистый', float(cnt[top]/len(pix))
        if name in ('синий','голубой'):
            return 'серебристый', float(cnt[top]/len(pix))
        if name == 'зелёный':
            return 'серебристый', float(cnt[top]/len(pix))
    return norm(name), float(cnt[top]/len(pix))

def log(msg):
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(json.dumps(msg, ensure_ascii=False) + '\n')

def main():
    conn = sqlite3.connect(DB)
    cur = conn.cursor()

    # машины local с пустым color_simple
    rows = cur.execute("""
        SELECT id, registry_no FROM cars
        WHERE color_source='local'
          AND color_name IS NULL AND color_hex IS NULL
          AND (color_simple IS NULL OR color_simple = '' OR color_simple = 'неизвестно')
    """).fetchall()
    print(f'машин для обработки: {len(rows)}')
    if not rows:
        print('ни одной — выход')
        return

    processed = 0
    updated = 0
    skipped = 0

    for car_id, reg in rows:
        # фото машины, локальные, с сортировкой по position
        photos = cur.execute("""
            SELECT url, position FROM photos
            WHERE car_id=? AND url LIKE '/images/%'
            ORDER BY position
            LIMIT 6
        """, (car_id,)).fetchall()
        if not photos:
            log({'ts': datetime.now(timezone(timedelta(hours=3))).isoformat(),
                 'car_id': car_id, 'reg': reg, 'n_photos': 0,
                 'decision': 'no-photo', 'source': 'local', 'note': 'нет локальных фото'})
            skipped += 1
            continue

        votes = []
        for url, pos in photos:
            path = os.path.join(ROOT, 'public', url.lstrip('/'))
            if not os.path.exists(path):
                continue
            pred, conf_p, status_p = run_predict(path)
            loc, conf_l = run_local_opencv(path)
            votes.append({
                'url': url, 'pos': pos,
                'predict': pred, 'predict_conf': conf_p, 'predict_status': status_p,
                'local': loc, 'local_conf': conf_l,
            })
        if not votes:
            log({'ts': datetime.now(timezone(timedelta(hours=3))).isoformat(),
                 'car_id': car_id, 'reg': reg, 'n_photos': len(photos),
                 'decision': 'no-readable-photo', 'source': 'local',
                 'note': 'нет читаемых фото'})
            skipped += 1
            continue

        # пытаемся найти не "неизвестно"
        best = None
        for v in votes:
            for key in ('local', 'predict'):
                val = v[key]
                if val and val != 'неизвестно' and is_valid_color(val):
                    if best is None or v[key+'_conf'] > best['conf']:
                        best = {'color': val, 'conf': v[key+'_conf'],
                                'from': key, 'url': v['url']}
        if best is None:
            log({'ts': datetime.now(timezone(timedelta(hours=3))).isoformat(),
                 'car_id': car_id, 'reg': reg, 'n_photos': len(votes),
                 'decision': 'all-unknown', 'source': 'local',
                 'votes': [v['predict'] or v['local'] for v in votes],
                 'note': 'все фото дали "неизвестно"'})
            skipped += 1
            continue

        color = best['color']
        # проверка на дублирование ручного источника: если уже есть human — не трогаем
        cur.execute("SELECT color_source FROM cars WHERE id=?", (car_id,))
        existing = cur.fetchone()
        if existing and existing[0] == 'human':
            log({'ts': datetime.now(timezone(timedelta(hours=3))).isoformat(),
                 'car_id': car_id, 'reg': reg, 'n_photos': len(votes),
                 'decision': 'human-exists', 'source': 'local',
                 'note': f'ручной источник уже есть: {existing[0]}'})
            skipped += 1
            continue

        # обновляем color_simple, color_source остаётся local
        cur.execute("UPDATE cars SET color_simple=?, updated_at=? WHERE id=?",
                    (color, datetime.now(timezone(timedelta(hours=3))).isoformat(), car_id))
        conn.commit()
        log({'ts': datetime.now(timezone(timedelta(hours=3))).isoformat(),
             'car_id': car_id, 'reg': reg, 'n_photos': len(votes),
             'decision': 'updated', 'source': 'local',
             'color': color, 'conf': best['conf'],
             'from': best['from'], 'url': best['url'],
             'note': f'заполнено локально, источник local сохранён'})
        # в data/changes
        cur.execute("""
            INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note)
            VALUES (?,?,?,?,?,?,?,?)
        """, (datetime.now(timezone(timedelta(hours=3))).isoformat(), car_id, reg,
              'update', 'color_simple', None, color, CHANGES_NOTE))
        conn.commit()
        updated += 1
        processed += 1
        if processed % 20 == 0:
            print(f'обработано {processed}, обновлено {updated}, пропущено {skipped}')

    print(f'готово: обработано {processed}, обновлено {updated}, пропущено {skipped}')
    conn.close()

if __name__ == '__main__':
    main()
