#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Предсказание поколения (E1/E2) по фото моделью data/relearn-series-model.npz.

Признаки: CLIP ViT-B/32 + текстовые подсказки CLIP. Год и кузов машины при
локальном распознавании одного фото неизвестны, поэтому нейтральные значения.
Печатает E1, E2 или «неизвестно».
"""
import os, sys
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scratchpad'))
import clip_embed

MODEL = os.path.join(ROOT, 'data', 'relearn-series-model.npz')


def softmax(z):
    z = z - np.max(z)
    e = np.exp(z)
    return e / e.sum()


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
        W, b, mu, sd = m['W'], m['b'], m['mu'], m['sd']
        classes = [str(c) for c in m['classes']]
        has_text = int(m['has_text'][0]) if 'has_text' in m.files else 0
        text_T = m['text_T'] if 'text_T' in m.files else np.zeros((0, 512), np.float32)
    except Exception:
        print('неизвестно')
        return
    emb = clip_embed.embed_image(path)
    if emb is None:
        print('неизвестно')
        return
    parts = [emb.astype(np.float32)]
    if has_text and text_T.shape[1]:
        parts.append((emb @ text_T.T).astype(np.float32))
    # aux: год неизвестен (нейтрально), уверенность низкая, кузов неизвестен
    parts.append(np.array([0.0, 1.0, 0.0, 0.0, 0.0], np.float32))
    x = np.concatenate(parts)
    if x.shape[0] != W.shape[0]:
        print('неизвестно')
        return
    try:
        pr = softmax(((x - mu) / sd) @ W + b)
        order = np.argsort(-pr)
        k = int(order[0])
        conf = float(pr[k])
        name = classes[k]
        top2 = float(pr[order[1]]) if len(order) > 1 else 0.0
        margin = conf - top2
    except Exception:
        print('неизвестно')
        return
    if conf < 0.65 or margin < 0.12:
        print('неизвестно')
        return
    print(name)


if __name__ == '__main__':
    main()
