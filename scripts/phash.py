#!/usr/bin/env python3
"""Перцептивный хэш фотографий (pHash) для скрытой дедупликации.

Использование: phash.py <input.json>
input.json — JSON-массив объектов {"id": <id фото>, "path": "<файл>"}.
Печатает JSON-массив {"id", "hash", "width", "height"} для успешно прочитанных
файлов. Хэш — 16 шестнадцатеричных цифр (63 старших бита DCT-матрицы 8×8).

Похожие кадры (одна и та же машина из разных источников) дают расстояние
Хэмминга в несколько бит, разные машины — десятки бит.
"""
import json
import math
import sys

from PIL import Image, ImageOps

N = 32  # размер уменьшенной картинки перед DCT
LOW = 8  # сколько низких частот оставляем
COS = [[math.cos((2 * x + 1) * u * math.pi / (2 * N)) for x in range(N)] for u in range(N)]


def dct2(pixels):
    """Двумерное DCT-II 32×32 (разделимо: сначала строки, потом столбцы)."""
    rows = [[0.0] * N for _ in range(N)]
    for y in range(N):
        row = pixels[y]
        for u in range(N):
            cu = COS[u]
            rows[y][u] = sum(row[x] * cu[x] for x in range(N))
    out = [[0.0] * N for _ in range(N)]
    for v in range(N):
        cv = COS[v]
        for u in range(N):
            out[v][u] = sum(rows[y][u] * cv[y] for y in range(N))
    return out


def hash_image(path):
    im = Image.open(path)
    im = ImageOps.exif_transpose(im)
    width, height = im.size
    small = im.convert("L").resize((N, N), Image.LANCZOS)
    pixels = [[small.getpixel((x, y)) for x in range(N)] for y in range(N)]
    dct = dct2(pixels)
    low = [dct[v][u] for v in range(LOW) for u in range(LOW) if not (v == 0 and u == 0)]
    low_sorted = sorted(low)
    mid = len(low_sorted) // 2
    median = low_sorted[mid]
    bits = 0
    for value in low:
        bits = (bits << 1) | (1 if value > median else 0)
    bits <<= 1  # выравниваем до 64 бит
    return {
        "hash": format(bits, "016x"),
        "width": width,
        "height": height,
    }


def main():
    with open(sys.argv[1], "r", encoding="utf-8") as fh:
        items = json.load(fh)
    out = []
    for item in items:
        try:
            hashed = hash_image(item["path"])
        except Exception as err:  # битый или недоступный файл — просто пропускаем
            out.append({"id": item["id"], "error": str(err)})
            continue
        out.append({"id": item["id"], **hashed})
    print(json.dumps(out))


if __name__ == "__main__":
    main()
