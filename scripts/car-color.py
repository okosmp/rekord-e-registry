#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Цвет кузова по фотографии машины (OpenCV, без AI-моделей).

Отличие от scripts/recognize-color.py: рассчитан на снимок в полном размере
(PlatesMania /o/, 1440x1080, или локальное фото) и подавляет фон:
цвет берётся не из центрального прямоугольника целиком, а из кластера,
который (а) занимает заметную долю, (б) не совпадает с цветом углов кадра
(небо, асфальт, трава), (в) находится ближе к центру картинки.

    python3 scripts/car-color.py photo.jpg      → одно слово (или «неизвестно»)

Код возврата: 0 — цвет определён, 2 — не определён, 3 — файл не читается.
"""
import sys

VALID = {
    'красный', 'оранжевый', 'жёлтый', 'зелёный', 'голубой', 'синий', 'фиолетовый',
    'розовый', 'коричневый', 'белый', 'серый', 'чёрный', 'бежевый', 'золотой', 'серебристый',
}


def hsv_name(h, s, v):
    """H ∈ [0,180), S,V ∈ [0,255] (как в cv2) → название цвета из VALID."""
    # нейтральные тона: белый / серебристый / серый / чёрный
    if s < 35:
        if v >= 205:
            return 'белый'
        if v >= 150:
            return 'серебристый'
        if v >= 70:
            return 'серый'
        return 'чёрный'
    if v < 45:
        return 'чёрный'

    if h < 6 or h >= 172:
        return 'красный' if s > 90 else 'розовый'
    if h < 12:                      # красновато-оранжевый: бордо, кирпичный, Braun
        if v < 150:
            return 'коричневый'
        if s < 90 and v > 170:
            return 'бежевый'
        return 'красный' if s > 140 else 'оранжевый'
    if h < 20:                      # оранжевый / коричневый
        if v < 140:
            return 'коричневый'
        return 'оранжевый'
    if h < 26:                      # жёлто-оранжевый, бежевый
        if v < 140:
            return 'коричневый'
        if s < 80 and v > 165:
            return 'бежевый'
        return 'жёлтый' if v > 165 else 'оранжевый'
    if h < 36:                      # жёлтый / Sahara-beige
        if s < 80 and v > 165:
            return 'бежевый'
        return 'жёлтый'
    if h < 45:                      # жёлто-зелёный, песочный
        if v < 140:
            return 'коричневый'
        return 'бежевый' if s < 90 else 'жёлтый'
    if h < 88:                      # зелёный
        return 'зелёный'
    if h < 102:
        return 'голубой'
    if h < 128:
        return 'синий'
    if h < 150:
        return 'фиолетовый'
    return 'розовый'


def classify(path):
    try:
        import cv2
        import numpy as np
    except Exception:
        return None

    img = cv2.imread(path, cv2.IMREAD_COLOR)
    if img is None:
        return None

    h, w = img.shape[:2]
    if max(h, w) > 1000:                     # 1440x1080 → 900 по длинной стороне
        k = 900.0 / max(h, w)
        img = cv2.resize(img, (int(w * k), int(h * k)), interpolation=cv2.INTER_AREA)
    h, w = img.shape[:2]

    # Рабочая область: машина почти всегда в центре, верх — небо/фон, низ — асфальт.
    y0, y1 = int(h * 0.16), int(h * 0.90)
    x0, x1 = int(w * 0.08), int(w * 0.92)
    crop = img[y0:y1, x0:x1]
    ch, cw = crop.shape[:2]
    if ch < 20 or cw < 20:
        return None

    # Цвет фона — медиана четырёх угловых патчей (машина их не занимает).
    ph, pw = max(6, int(ch * 0.10)), max(6, int(cw * 0.10))
    corners = np.concatenate([
        crop[0:ph, 0:pw].reshape(-1, 3),
        crop[0:ph, cw - pw:cw].reshape(-1, 3),
        crop[ch - ph:ch, 0:pw].reshape(-1, 3),
        crop[ch - ph:ch, cw - pw:cw].reshape(-1, 3),
    ]).astype(np.float32)
    bg = np.median(corners, axis=0)

    flat = crop.reshape(-1, 3).astype(np.float32)

    # Вес пикселя: центр важнее периферии.
    yy, xx = np.mgrid[0:ch, 0:cw]
    d = np.sqrt(((yy - ch / 2) / (ch / 2)) ** 2 + ((xx - cw / 2) / (cw / 2)) ** 2)
    weight = np.clip(1.25 - d, 0.08, 1.0).reshape(-1).astype(np.float32)

    # Отбрасываем фон по цвету и совсем тёмные пиксели (шины, тени, стёкла).
    dist_bg = np.linalg.norm(flat - bg, axis=1)
    v_all = flat.max(axis=1)
    keep = (dist_bg > 32) & (v_all > 38)
    if keep.sum() < 500:
        keep = dist_bg > 20
    px, wt = flat[keep], weight[keep]
    if len(px) < 300:
        return None

    # k-means по подвыборке (не более 40k точек) с последующей взвешенной долей.
    n = min(len(px), 40000)
    idx = np.linspace(0, len(px) - 1, n).astype(np.int32)
    samp = px[idx]
    k = 5
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 25, 1.0)
    try:
        _, _, centers = cv2.kmeans(samp, k, None, criteria, 3, cv2.KMEANS_PP_CENTERS)
    except Exception:
        return None

    d2 = ((px[:, None, :] - centers[None, :, :]) ** 2).sum(axis=2)   # N×k
    lab = d2.argmin(axis=1)
    total_w = float(wt.sum()) or 1.0

    hsv_centers = []
    for i in range(k):
        m = lab == i
        share = float(wt[m].sum()) / total_w
        c = np.clip(centers[i], 0, 255).astype(np.uint8).reshape(1, 1, 3)
        hh, ss, vv = cv2.cvtColor(c, cv2.COLOR_BGR2HSV)[0, 0]
        # небо/асфальт/трава из углов — не кузов
        dist_bgc = float(np.linalg.norm(centers[i] - bg))
        hsv_centers.append({
            'share': share, 'h': int(hh), 's': int(ss), 'v': int(vv),
            'bg_dist': dist_bgc, 'bgr': centers[i],
        })

    # 1) есть заметный цветной кластер → он и есть кузов
    colored = [c for c in hsv_centers if c['s'] >= 60 and c['share'] >= 0.16 and c['bg_dist'] > 35]
    if colored:
        best = max(colored, key=lambda c: c['share'] * (1.0 + c['s'] / 255.0))
        return hsv_name(best['h'], best['s'], best['v'])

    # 2) иначе — нейтральные: взвешиваем только кластеры, не похожие на фон
    neutrals = [c for c in hsv_centers if c['bg_dist'] > 30 and c['v'] > 45]
    if not neutrals:
        neutrals = hsv_centers
    tot = sum(c['share'] for c in neutrals) or 1.0
    v_mean = sum(c['v'] * c['share'] for c in neutrals) / tot
    s_mean = sum(c['s'] * c['share'] for c in neutrals) / tot
    # тёплый низконасыщенный оттенок — беж/золото
    warm = [c for c in neutrals if c['s'] >= 35 and 8 <= c['h'] <= 40]
    if warm and sum(c['share'] for c in warm) > 0.35:
        w = max(warm, key=lambda c: c['share'])
        return hsv_name(w['h'], w['s'], w['v'])
    return hsv_name(0, int(min(s_mean, 34)), int(v_mean))


def main():
    if len(sys.argv) < 2:
        print('неизвестно')
        return 2
    try:
        name = classify(sys.argv[1])
    except Exception:
        name = None
    if name in VALID:
        print(name)
        return 0
    print('неизвестно')
    return 2


if __name__ == '__main__':
    sys.exit(main())
