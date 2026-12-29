#!/usr/bin/env python3
"""Извлечение CV-признаков фотографий для поиска дубликатов.

Вход: JSON-файл со списком объектов {id, path}.
Выход: JSON-массив {id, dhash, color_hash, orb_count}.
"""
import json
import sys
import os

import cv2
import numpy as np


def dhash(img, size=8):
    """Разностный хэш (dHash): 64 бита."""
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    resized = cv2.resize(gray, (size + 1, size), interpolation=cv2.INTER_AREA)
    diff = resized[:, 1:] > resized[:, :-1]
    bits = diff.flatten()
    # pack into hex
    val = 0
    for b in bits:
        val = (val << 1) | int(bool(b))
    return f"{val:016x}"


def color_hash(img, grid=4, levels=4):
    """Цветовой отпечаток: grid x grid ячеек, каждая -> квантованный RGB."""
    h, w = img.shape[:2]
    cell_h = max(1, h // grid)
    cell_w = max(1, w // grid)
    parts = []
    for gy in range(grid):
        for gx in range(grid):
            y0 = gy * cell_h
            x0 = gx * cell_w
            cell = img[y0:y0 + cell_h, x0:x0 + cell_w]
            if cell.size == 0:
                parts.append("000")
                continue
            mean = cell.reshape(-1, 3).mean(axis=0)
            # квантование 0..levels-1
            q = (mean / (256.0 / levels)).astype(int).clip(0, levels - 1)
            parts.append(f"{int(q[2]):x}{int(q[1]):x}{int(q[0]):x}")
    return "".join(parts)


def orb_count(img):
    orb = cv2.ORB_create(nfeatures=500)
    kp = orb.detect(img, None)
    return len(kp)


def process(path):
    img = cv2.imread(path, cv2.IMREAD_COLOR)
    if img is None:
        return None
    return {
        "dhash": dhash(img),
        "color_hash": color_hash(img),
        "orb_count": orb_count(img),
    }


def main():
    if len(sys.argv) < 2:
        print("usage: cv_features.py <input.json>", file=sys.stderr)
        sys.exit(1)
    with open(sys.argv[1]) as f:
        items = json.load(f)
    out = []
    for item in items:
        try:
            feats = process(item["path"])
            if feats is None:
                out.append({"id": item["id"], "error": "unreadable"})
                continue
            out.append({"id": item["id"], **feats})
        except Exception as e:
            out.append({"id": item["id"], "error": str(e)[:200]})
    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
