#!/usr/bin/env python3
"""Пакетное чтение кропов номерных табличек через PaddleOCR.

Использование: plate-paddleocr.py <input.json>
input.json — JSON-массив путей к изображениям.
Печатает JSON-объект {"<path>": ["текст", ...]}.

PaddleOCR лучше читает номера на реальных фото (в т.ч. грязные/под углом),
поэтому его используем как запасной вариант, когда Tesseract не справился.
"""
import json
import os
import sys
import warnings

warnings.filterwarnings("ignore")
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("FLAGS_call_stack_level", "2")
os.environ.setdefault("PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK", "True")


def run_ocr(ocr, paths):
    out = {p: [] for p in paths}
    for path in paths:
        texts = []
        try:
            try:
                from PIL import Image
                im = Image.open(path)
                w, h = im.size
                max_side = 1600
                use_path = path
                if max(w, h) > max_side:
                    scale = max_side / max(w, h)
                    tmp = path + '._scaled.jpg'
                    im.resize((max(1, int(w * scale)), max(1, int(h * scale)))).save(tmp, quality=88)
                    use_path = tmp
                res = ocr.predict(use_path)
                if use_path != path:
                    try: os.remove(use_path)
                    except Exception: pass
            except Exception:
                res = ocr.predict(path)
            for item in res:
                rec = None
                try:
                    rec = item.get("rec_texts")
                except Exception:
                    rec = None
                if rec is None and hasattr(item, "json"):
                    try:
                        rec = (item.json.get("res") or {}).get("rec_texts")
                    except Exception:
                        rec = None
                if rec:
                    for t in rec:
                        t = str(t).strip()
                        if t:
                            texts.append(t)
        except Exception:
            texts = []
        if len(texts) > 1:
            joined = "".join(texts)
            if joined not in texts:
                texts.append(joined)
        out[path] = texts
    return out


def make_ocr():
    from paddleocr import PaddleOCR
    return PaddleOCR(
        lang="ru",
        text_detection_model_name="PP-OCRv5_mobile_det",
        text_recognition_model_name="eslav_PP-OCRv5_mobile_rec",
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        cpu_threads=2,
        enable_mkldnn=False,
    )


def main():
    # Режим демона: читаем JSON-массивы путей из stdin построчно, пишем результат.
    if "--daemon" in sys.argv:
        try:
            ocr = make_ocr()
        except Exception:
            ocr = None
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                paths = json.loads(line)
            except Exception:
                paths = []
            paths = [p for p in (paths or []) if p and os.path.exists(p)]
            if ocr is None:
                try:
                    ocr = make_ocr()
                except Exception:
                    ocr = None
            if ocr is None or not paths:
                print(json.dumps({p: [] for p in paths}, ensure_ascii=False), flush=True)
                continue
            out = run_ocr(ocr, paths)
            print(json.dumps(out, ensure_ascii=False), flush=True)
        return

    if len(sys.argv) < 2:
        print("{}")
        return
    with open(sys.argv[1], "r", encoding="utf-8") as fh:
        paths = json.load(fh)
    paths = [p for p in paths if p and os.path.exists(p)]
    out = {p: [] for p in paths}
    if not paths:
        print(json.dumps(out, ensure_ascii=False))
        return
    try:
        ocr = make_ocr()
    except Exception:
        print(json.dumps(out, ensure_ascii=False))
        return

    out = run_ocr(ocr, paths)
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
