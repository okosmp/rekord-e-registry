#!/usr/bin/env python3
"""Пакетное чтение кропов номерных табличек через EasyOCR.

Использование: plate-easyocr.py <input.json>
input.json — JSON-массив путей к изображениям.
Печатает JSON-объект {"<path>": ["текст", ...]}.

Загрузка модели EasyOCR занимает несколько секунд, поэтому читаем сразу
много кропов за один запуск Python (раньше на каждый кроп запускался свой
процесс — это было очень медленно).
"""
import json
import os
import sys
import warnings

warnings.filterwarnings('ignore')
os.environ.setdefault('OMP_NUM_THREADS', '1')

ALLOW = 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЭЮЯІЇЄABEKMHOPCTYX0123456789RUS'


def main():
    if len(sys.argv) < 2:
        print('{}')
        return
    with open(sys.argv[1], 'r', encoding='utf-8') as fh:
        paths = json.load(fh)
    out = {}
    paths = [p for p in paths if p and os.path.exists(p)]
    if not paths:
        print('{}')
        return
    try:
        import torch
        torch.set_num_threads(2)
        import easyocr
        reader = easyocr.Reader(['ru', 'en'], gpu=False, verbose=False)
    except Exception:
        print('{}')
        return
    from PIL import Image
    for path in paths:
        try:
            # Кроп уже вырезан детектором таблички, поэтому поиск текста
            # (CRAFT) не нужен: читаем весь кроп как одну строку. Это в сотни
            # раз быстрее полного readtext.
            with Image.open(path) as im:
                w, h = im.size
            res = reader.recognize(
                path, horizontal_list=[[0, int(w), 0, int(h)]], free_list=[],
                allowlist=ALLOW, detail=0,
            )
            out[path] = [str(t) for t in res if str(t).strip()]
        except Exception:
            try:
                res = reader.readtext(path, allowlist=ALLOW, detail=0, paragraph=False)
                out[path] = [str(t) for t in res if str(t).strip()]
            except Exception:
                out[path] = []
    print(json.dumps(out, ensure_ascii=False))


if __name__ == '__main__':
    main()
