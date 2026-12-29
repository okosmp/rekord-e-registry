#!/usr/bin/env python3
"""Поиск похожих и одинаковых фотографий по CLIP-эмбеддингам и pHash.

Читает data/junk-emb.npz (CLIP-эмбеддинги фото, кэш распознавания) и базу,
пишет data/photo-duplicates.json:
  pairs  — пары фото разных машин, похожих по CLIP (косинус >= порога);
  within — пары фото внутри одной машины (повтор одного и того же снимка);
  stats  — сколько фото участвовало.

Результат используется:
  * /api/photos/duplicates  — список похожих фото для проверки;
  * server/dupcars.mjs      — как признак дубликата машины.
"""
import json
import os
import sqlite3
import sys
import time

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
DB = os.path.join(DATA, 'rekord.db')
EMB = os.path.join(DATA, 'junk-emb.npz')
OUT = os.path.join(DATA, 'photo-duplicates.json')
THRESHOLD = float(os.environ.get('PHOTO_DEDUP_THRESHOLD', '0.96'))
MAX_PAIRS = 800


def ham(a, b):
    try:
        return bin(int(a, 16) ^ int(b, 16)).count('1')
    except Exception:
        return 99


def main():
    t0 = time.time()
    if not os.path.exists(EMB):
        print('Нет файла эмбеддингов:', EMB)
        return
    d = np.load(EMB, allow_pickle=False)
    urls = [str(u) for u in d['urls'].tolist()]
    E = d['E'].astype(np.float32)
    norms = np.linalg.norm(E, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    E = E / norms
    url_idx = {u: i for i, u in enumerate(urls)}

    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    rows = con.execute(
        """SELECT p.id, p.car_id, p.url, p.phash, p.position, c.registry_no,
                  c.year, c.body, c.color_simple, c.series
             FROM photos p JOIN cars c ON c.id = p.car_id
            WHERE COALESCE(p.disputed, 0) = 0 AND p.url IS NOT NULL AND p.url <> ''
            ORDER BY p.car_id, p.position, p.id"""
    ).fetchall()
    con.close()

    items = []
    for r in rows:
        i = url_idx.get(r['url'])
        if i is None:
            continue
        v = E[i]
        if not np.any(v):
            continue
        items.append({
            'id': r['id'], 'car_id': r['car_id'], 'url': r['url'], 'phash': r['phash'],
            'registry_no': r['registry_no'], 'year': r['year'], 'body': r['body'],
            'color': r['color_simple'], 'series': r['series'], 'pos': i,
        })
    n = len(items)
    idx = np.array([it['pos'] for it in items], dtype=np.int64)
    V = E[idx]

    def contextual(a, b, dist):
        if dist is not None and dist <= 10:
            return True
        ya, yb = a['year'], b['year']
        same_year = ya is not None and yb is not None and abs(int(ya) - int(yb)) <= 1
        same_color = bool(a['color']) and a['color'] == b['color']
        same_body = bool(a['body']) and a['body'] == b['body']
        return (same_year and same_body) or (same_year and same_color) or (same_color and same_body)

    pairs = []
    within = []
    chunk = 512
    for start in range(0, n, chunk):
        end = min(n, start + chunk)
        S = V[start:end] @ V.T
        for li in range(end - start):
            i = start + li
            # только верхний треугольник: j > i
            js = np.where(S[li, i + 1:] >= THRESHOLD)[0]
            for off in js:
                j = i + 1 + int(off)
                sim = float(S[li, j])
                a, b = items[i], items[j]
                dist = ham(a['phash'], b['phash']) if a['phash'] and b['phash'] else None
                if a['car_id'] == b['car_id']:
                    if sim >= 0.985 or (dist is not None and dist <= 4):
                        within.append({
                            'photoA': a['id'], 'photoB': b['id'], 'carId': a['car_id'],
                            'registryNo': a['registry_no'], 'urlA': a['url'], 'urlB': b['url'],
                            'sim': round(sim, 4), 'phashDist': dist,
                        })
                    continue
                if not contextual(a, b, dist):
                    continue
                pairs.append({
                    'sim': round(sim, 4), 'phashDist': dist,
                    'a': {'photoId': a['id'], 'carId': a['car_id'], 'registryNo': a['registry_no'], 'url': a['url']},
                    'b': {'photoId': b['id'], 'carId': b['car_id'], 'registryNo': b['registry_no'], 'url': b['url']},
                })
    pairs.sort(key=lambda p: (-p['sim'], p['phashDist'] if p['phashDist'] is not None else 99))
    within.sort(key=lambda p: (-p['sim'], p['phashDist'] if p['phashDist'] is not None else 99))
    report = {
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'threshold': THRESHOLD,
        'photos': n,
        'pairsTotal': len(pairs),
        'pairs': pairs[:MAX_PAIRS],
        'withinTotal': len(within),
        'within': within[:300],
        'seconds': round(time.time() - t0, 1),
    }
    tmp = OUT + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False)
    os.replace(tmp, OUT)
    print('Фото:', n, 'похожих пар:', len(pairs), 'внутри машин:', len(within), f'{report["seconds"]}s')


if __name__ == '__main__':
    main()
