#!/usr/bin/env python3
"""Эмбеддинг одной фотографии через CLIP ViT-B/32 (L2-нормированный, 512).

Используется локальными скриптами predict-color.py и predict-series.py.
Модель берётся из кэша HuggingFace (HF_HOME, по умолчанию /tmp/hf).
"""
import os
os.environ.setdefault('HF_HOME', '/tmp/hf')

_CACHE = {}


def embed_image(path):
    """Возвращает np.float32[512] или None, если фото/модель недоступны."""
    try:
        import numpy as np
        import torch
        from PIL import Image
        from transformers import CLIPModel, CLIPProcessor
    except Exception:
        return None
    img = None
    try:
        img = Image.open(path).convert('RGB')
    except Exception:
        return None
    try:
        if 'model' not in _CACHE:
            torch.set_num_threads(2)
            _CACHE['model'] = CLIPModel.from_pretrained('openai/clip-vit-base-patch32').eval()
            _CACHE['proc'] = CLIPProcessor.from_pretrained('openai/clip-vit-base-patch32')
        model, proc = _CACHE['model'], _CACHE['proc']
        inp = proc(images=[img], return_tensors='pt')
        with torch.inference_mode():
            out = model.get_image_features(**inp)
            o = getattr(out, 'pooler_output', out)
            o = o / o.norm(dim=-1, keepdim=True)
        return o.numpy()[0].astype(np.float32)
    except Exception:
        return None
