#!/usr/bin/env python3
"""Собирает контактные листы (нижние половины фото) для визуального чтения номеров.

Использование: plate-sheets.py <outdir> <input.json>
input.json — [{id, label, photos: [path,...]}].
Печатает JSON: [{id, label, sheet}].
"""
import json
import os
import sys

from PIL import Image, ImageDraw, ImageOps

WIDTH = 640


def strip(path, label):
    im = Image.open(path).convert("RGB")
    w, h = im.size
    # Нижняя половина кадра: там находятся номерные знаки.
    part = im.crop((0, int(h * 0.60), w, h))
    pw, ph = part.size
    scale = WIDTH / pw
    part = part.resize((WIDTH, max(40, int(ph * scale))), Image.LANCZOS)
    bar = Image.new("RGB", (WIDTH, 18), (0, 0, 0))
    d = ImageDraw.Draw(bar)
    d.text((4, 3), label, fill=(255, 255, 0))
    out = Image.new("RGB", (WIDTH, bar.height + part.height))
    out.paste(bar, (0, 0))
    out.paste(part, (0, bar.height))
    return out


def main():
    outdir, inp = sys.argv[1], sys.argv[2]
    os.makedirs(outdir, exist_ok=True)
    with open(inp, "r", encoding="utf-8") as fh:
        cars = json.load(fh)
    result = []
    for car in cars:
        parts = []
        for i, path in enumerate(car.get("photos", [])[:3]):
            try:
                parts.append(strip(path, f"{car['label']} - фото {i + 1}"))
            except Exception:
                continue
        if not parts:
            continue
        sheet = Image.new("RGB", (WIDTH, sum(p.height for p in parts)), (30, 30, 30))
        y = 0
        for p in parts:
            sheet.paste(p, (0, y))
            y += p.height
        name = car["id"] + ".jpg"
        sheet.save(os.path.join(outdir, name), quality=82)
        result.append({"id": car["id"], "label": car["label"], "sheet": name})
    print(json.dumps(result))


if __name__ == "__main__":
    main()
