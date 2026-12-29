#!/usr/bin/env python3
"""Текстовые подсказки CLIP (zero-shot) для всех признаков машины.

Один раз считаем текстовые эмбеддинги названий классов (цвет, кузов, серия,
ракурс, тип фото) и храним в data/clip-text.npz. Потом косинус между
эмбеддингом фото и этими текстами служит дополнительным признаком для
моделей в relabel.py. Это помогает, когда размеченных фото мало.

Если библиотеки transformers нет или скачать модель нельзя, модуль вернёт
пустой словарь — остальные признаки продолжат работать без подсказок.
"""
import os
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(ROOT, 'data', 'clip-text.npz')
os.environ.setdefault('HF_HOME', '/tmp/hf')

PROMPTS = {
    'color': {
        'бежевый': ['a photo of a beige car', 'a beige car', 'a car painted beige', 'the body of a beige car'],
        'белый': ['a photo of a white car', 'a white car', 'a car painted white', 'the body of a white car'],
        'бирюзовый': ['a photo of a turquoise car', 'a turquoise car', 'a car painted turquoise', 'the body of a turquoise car'],
        'голубой': ['a photo of a light blue car', 'a light blue car', 'a car painted light blue', 'the body of a light blue car'],
        'жёлтый': ['a photo of a yellow car', 'a yellow car', 'a car painted yellow', 'the body of a yellow car'],
        'зелёный': ['a photo of a green car', 'a green car', 'a car painted green', 'the body of a green car'],
        'золотистый': ['a photo of a gold car', 'a gold car', 'a car painted gold', 'the body of a gold car'],
        'коричневый': ['a photo of a brown car', 'a brown car', 'a car painted brown', 'the body of a brown car'],
        'красный': ['a photo of a red car', 'a red car', 'a car painted red', 'the body of a red car'],
        'оранжевый': ['a photo of an orange car', 'an orange car', 'a car painted orange', 'the body of an orange car'],
        'розовый': ['a photo of a pink car', 'a pink car', 'a car painted pink', 'the body of a pink car'],
        'серебристый': ['a photo of a silver car', 'a silver car', 'a car painted silver', 'the body of a silver car'],
        'серый': ['a photo of a grey car', 'a grey car', 'a car painted grey', 'the body of a grey car'],
        'синий': ['a photo of a dark blue car', 'a dark blue car', 'a car painted dark blue', 'the body of a dark blue car'],
        'фиолетовый': ['a photo of a purple car', 'a purple car', 'a car painted purple', 'the body of a purple car'],
        'чёрный': ['a photo of a black car', 'a black car', 'a car painted black', 'the body of a black car'],
    },
    'body': {
        'sedan2': ['a photo of a two-door sedan car', 'a 2-door sedan', 'a two-door coupe saloon car'],
        'sedan4': ['a photo of a four-door sedan car', 'a 4-door sedan', 'a four-door saloon car'],
        'caravan5': ['a photo of a five-door station wagon car', 'a station wagon car', 'an estate car with five doors'],
        'caravan3': ['a photo of a three-door station wagon car', 'a 3-door station wagon', 'a three-door estate car'],
    },
    'series': {
        'E1': ['an Opel Rekord E1 from 1977 to 1982', 'old boxy 1970s Opel Rekord sedan with round headlights and chrome bumpers'],
        'E2': ['an Opel Rekord E2 from 1982 to 1986', '1980s Opel Rekord sedan with modern aerodynamic front and rectangular headlights'],
    },
    'angle': {
        'front': ['front view of a car', 'a car photographed directly from the front'],
        'front34': ['front three-quarter view of a car', 'a car photographed from front left corner'],
        'side': ['side view of a car', 'a car photographed from the side'],
        'rear34': ['rear three-quarter view of a car', 'a car photographed from rear left corner'],
        'rear': ['rear view of a car', 'a car photographed directly from behind'],
        'top': ['top view of a car'],
        'detail': ['close-up detail of a car part'],
        'interior': ['car interior, dashboard and seats'],
        'trunk': ['open car trunk or trunk interior'],
        'multi': ['several cars in one photo'],
        'engine': ['car engine bay under the hood'],
    },
    'type': {
        'exterior': ['exterior view of a car', 'a whole car outside'],
        'interior': ['car interior, dashboard and seats'],
        'engine': ['car engine bay under the hood'],
        'part': ['close-up detail of a car part, wheel or bumper'],
        'document': ['photo of a document or paper'],
        'repair': ['car being repaired in a garage'],
        'plate': ['close-up of a license plate'],
        'wheel': ['close-up of a car wheel'],
    },
}


def _norm(M):
    M = np.asarray(M, np.float32)
    return M / (np.linalg.norm(M, axis=-1, keepdims=True) + 1e-9)


def _embed_texts(texts):
    from transformers import CLIPModel, CLIPTokenizer
    import torch
    torch.set_num_threads(2)
    model = CLIPModel.from_pretrained('openai/clip-vit-base-patch32').eval()
    tok = CLIPTokenizer.from_pretrained('openai/clip-vit-base-patch32')
    inp = tok(texts, padding=True, return_tensors='pt')
    with torch.inference_mode():
        out = model.get_text_features(**inp)
        o = getattr(out, 'pooler_output', out)
        o = o / o.norm(dim=-1, keepdim=True)
    return o.numpy().astype(np.float32)


def compute():
    """Считает и сохраняет текстовые матрицы (по одной на признак)."""
    flat, index = [], []
    for group, classes in PROMPTS.items():
        for cls, prompts in classes.items():
            for p in prompts:
                flat.append(p)
                index.append((group, cls))
    vecs = _embed_texts(flat)
    out = {}
    for group, classes in PROMPTS.items():
        names = list(classes)
        rows = []
        for cls in names:
            idx = [i for i, (g, c) in enumerate(index) if g == group and c == cls]
            v = _norm(vecs[idx].mean(0))
            rows.append(v)
        out[f'{group}_classes'] = np.array(names)
        out[f'{group}_T'] = np.stack(rows).astype(np.float32)
    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    tmp = CACHE + '.tmp.npz'
    np.savez(tmp, **out)
    os.replace(tmp, CACHE)
    return out


def load(force=False):
    """Возвращает {'color_classes', 'color_T', ...}; пустой словарь при сбое."""
    if not force and os.path.exists(CACHE):
        try:
            d = np.load(CACHE, allow_pickle=True)
            return {k: d[k] for k in d.files}
        except Exception:
            pass
    try:
        return compute()
    except Exception as e:
        print('clip_text: текстовые подсказки недоступны:', e)
        return {}


if __name__ == '__main__':
    d = load(force=True)
    for g in PROMPTS:
        T = d.get(f'{g}_T')
        print(g, None if T is None else T.shape)
