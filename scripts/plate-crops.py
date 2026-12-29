#!/usr/bin/env python3
"""Готовит увеличенные кропы фотографий для OCR госномеров.

Использование: plate-crops.py <outdir> <input.json>
input.json — JSON-массив путей к фотографиям.
Печатает JSON-массив: [{src, crop, kind}].
"""
import json
import os
import sys

from PIL import Image, ImageFilter, ImageOps

MAX_SIDE = 2400


def save(img, path):
    w, h = img.size
    scale = min(MAX_SIDE / max(w, h), 1.0)
    if scale < 1.0:
        img = img.resize((int(w * scale), int(h * scale)))
    img.save(path, optimize=True)
    return path


def main():
    outdir, inp = sys.argv[1], sys.argv[2]
    os.makedirs(outdir, exist_ok=True)
    with open(inp, "r", encoding="utf-8") as fh:
        paths = json.load(fh)
    out = []
    for i, src in enumerate(paths):
        try:
            im = Image.open(src).convert("RGB")
        except Exception:
            continue
        w, h = im.size
        if w < 200 or h < 120:
            continue
        if w > 1600:
            im = im.resize((1600, int(h * 1600 / w)))
            w, h = im.size
        gray = ImageOps.autocontrast(im.convert("L"))
        full = gray.resize((int(w * 1.6), int(h * 1.6)))
        out.append({"src": src, "crop": save(full, os.path.join(outdir, f"c{i}_full.png")), "kind": "full"})
        # Номер почти всегда в нижней половине кадра — режем и увеличиваем сильнее.
        for kind, top, bottom, zoom in (("low", 0.52, 1.0, 2.4), ("band", 0.60, 0.94, 3.0), ("bumper", 0.70, 1.0, 3.2)):
            part = gray.crop((0, int(h * top), w, int(h * bottom)))
            pw, ph = part.size
            if pw < 50 or ph < 20:
                continue
            part = part.resize((int(pw * zoom), int(ph * zoom)))
            out.append({"src": src, "crop": save(part, os.path.join(outdir, f"c{i}_{kind}.png")), "kind": kind})
            if kind == "low":
                continue
            # Резкость помогает прочитать мелкие символы на плохих снимках.
            sharp = part.filter(ImageFilter.UnsharpMask(radius=2, percent=160, threshold=3))
            out.append({"src": src, "crop": save(sharp, os.path.join(outdir, f"c{i}_{kind}_sharp.png")), "kind": kind + "_sharp"})
            # Бинаризация: убирает блики и тени на белом номере.
            binimg = sharp.point(lambda v: 255 if v > 150 else 0)
            out.append({"src": src, "crop": save(binimg, os.path.join(outdir, f"c{i}_{kind}_bin.png")), "kind": kind + "_bin"})
    print(json.dumps(out))


if __name__ == "__main__":
    main()
