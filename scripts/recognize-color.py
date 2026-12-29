#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Локальное распознавание цвета кузова по фото (без AI).

Читает изображение по пути (аргумент), определяет доминирующий цвет
центральной области методом k-means с исключением зелёной листвы и
синего неба. Печатает одно слово на русском.
"""
import sys
import os

PALETTE = {
    "красный": (192, 57, 43),
    "оранжевый": (230, 126, 34),
    "жёлтый": (241, 196, 15),
    "зелёный": (39, 174, 96),
    "голубой": (52, 152, 219),
    "синий": (44, 62, 80),
    "фиолетовый": (142, 68, 173),
    "розовый": (233, 30, 99),
    "коричневый": (121, 85, 72),
    "белый": (236, 240, 241),
    "серый": (149, 165, 166),
    "чёрный": (44, 44, 44),
    "бежевый": (215, 204, 200),
    "золотой": (212, 175, 55),
    "серебристый": (189, 195, 199),
}

def nearest_color(rgb):
    best, best_d = None, 10**9
    for name, (r, g, b) in PALETTE.items():
        d = (rgb[0]-r)**2 + (rgb[1]-g)**2 + (rgb[2]-b)**2
        if d < best_d:
            best_d = d
            best = name
    return best

def main():
    if len(sys.argv) < 2:
        print("неизвестно")
        return
    path = sys.argv[1]
    if not os.path.exists(path):
        print("неизвестно")
        return
    try:
        import cv2
        import numpy as np
    except Exception:
        print("неизвестно")
        return

    img = cv2.imread(path, cv2.IMREAD_COLOR)
    if img is None:
        print("неизвестно")
        return

    h, w = img.shape[:2]
    scale = 300.0 / max(h, w) if max(h, w) > 300 else 1.0
    if scale < 1.0:
        img = cv2.resize(img, (int(w*scale), int(h*scale)))
        h, w = img.shape[:2]

    crop = img[int(h*0.1):int(h*0.9), int(w*0.1):int(w*0.9)]
    if crop.size == 0:
        crop = img
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    H, S, V = hsv[:,:,0], hsv[:,:,1], hsv[:,:,2]
    green = (H >= 35) & (H <= 85)
    blue_sky = (H >= 90) & (H <= 130) & (V > 120)
    dark = V < 50
    bright = V > 230
    mask = ~green & ~blue_sky & ~dark & ~bright & (V > 80)
    rgb_img = cv2.cvtColor(crop, cv2.COLOR_BGR2RGB)
    pixels = rgb_img[mask]
    if pixels.size == 0 or len(pixels) < 100:
        print("неизвестно")
        return

    pxf = pixels.reshape(-1, 3).astype(np.float32)
    k = 4
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0)
    try:
        _, labels, centers = cv2.kmeans(pxf, k, None, criteria, 3, cv2.KMEANS_PP_CENTERS)
    except Exception:
        print("неизвестно")
        return
    labels = labels.flatten()
    counts = np.bincount(labels, minlength=k)
    sats = [float(max(c) - min(c)) for c in centers]
    total = len(pixels)

    # цветные кластеры (насыщенность > 30)
    colored = [i for i in range(k) if sats[i] > 30]
    if colored and max(counts[i] for i in colored) > 0.15 * total:
        idx = max(colored, key=lambda i: counts[i])
    else:
        # нейтральные: самый большой кластер
        idx = int(np.argmax(counts))

    rgb = (int(centers[idx][0]), int(centers[idx][1]), int(centers[idx][2]))
    print(nearest_color(rgb))

if __name__ == "__main__":
    main()
