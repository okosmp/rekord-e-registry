#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Предсказание цвета кузова обученной моделью (scratchpad/color_model.npz).

Признаки те же, что при обучении: 212 признаков цвета (22 старых + 190 новых:
маска кузова, LAB/HSV-гистограммы, баланс белого) + CLIP ViT-B/32 + текстовые
подсказки CLIP. Печатает одно слово на русском или «неизвестно».
"""
import os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scratchpad'))
import numpy as np
import colorlab as C
import clip_embed

MODEL = os.path.join(ROOT, 'scratchpad', 'color_model.npz')


def main():
    if len(sys.argv) < 2:
        print('неизвестно')
        return
    path = sys.argv[1]
    if not os.path.exists(path):
        print('неизвестно')
        return
    try:
        m = np.load(MODEL, allow_pickle=True)
        model = {'W': m['W'], 'b': m['b'], 'mu': m['mu'], 'sd': m['sd'], 'classes': m['classes']}
        if 'Xtr' in m.files:
            model['Xtr'] = m['Xtr']; model['ytr'] = m['ytr']
        need = int(m['has_text'][0]) if 'has_text' in m.files else 0
        text_T = m['text_T'] if 'text_T' in m.files else np.zeros((0, 512), np.float32)
    except Exception:
        print('неизвестно')
        return
    f = C.featurize(path)
    if f is None:
        print('неизвестно')
        return
    parts = [np.asarray(f, np.float32)]
    if model['W'].shape[0] > len(f):
        emb = clip_embed.embed_image(path)
        if emb is None:
            print('неизвестно')
            return
        parts.append(emb.astype(np.float32))
        if need and text_T.shape[1]:
            parts.append((emb @ text_T.T).astype(np.float32))
    x = np.concatenate(parts)
    if x.shape[0] != model['W'].shape[0]:
        print('неизвестно')
        return
    try:
        prob, cl = C.predict_proba(model, x[None, :])
        order = np.argsort(-prob[0])
        k = int(order[0])
        conf = float(prob[0][k])
        name = str(cl[k])
        top2 = float(prob[0][order[1]]) if len(order) > 1 else 0.0
        margin = conf - top2
    except Exception:
        print('неизвестно')
        return
    if conf < 0.25 or margin < 0.06:
        print('неизвестно')
        return
    print(name)


if __name__ == '__main__':
    main()
