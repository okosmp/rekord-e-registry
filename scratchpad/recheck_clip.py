#!/usr/bin/env python3
"""Быстрый расчёт CLIP-эмбеддингов для новых фото (batch=64, без отражения).

Дописывает data/junk-emb.npz. Прогресс: data/recheck-clip.log.
"""
import os, sys, sqlite3, time, hashlib, urllib.request, json
os.environ.setdefault('HF_HOME', '/tmp/hf')
import numpy as np, cv2, torch
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.environ.get('REKORD_DATA_DIR') or os.path.join(ROOT, 'data')
if not os.path.isabs(DATA_DIR):
    DATA_DIR = os.path.join(ROOT, DATA_DIR)
DB = os.environ.get('REKORD_DB_PATH') or os.path.join(DATA_DIR, 'rekord-working.db')
if not os.path.isabs(DB):
    DB = os.path.join(ROOT, DB)
EMB = os.path.join(DATA_DIR, 'junk-emb.npz')
CACHE = os.environ.get('REKORD_IMG_CACHE') or os.path.join(DATA_DIR, 'img-cache')
LOG = os.path.join(DATA_DIR, 'recheck-clip.log')
PRODUCTION_DB = os.path.join(ROOT, 'data', 'rekord.db')
if os.path.realpath(DB) == os.path.realpath(PRODUCTION_DB) and os.environ.get('REKORD_ALLOW_WRITES') != '1':
    raise SystemExit('ОТКАЗ: recheck_clip.py не должен работать с production data/rekord.db.')
torch.set_num_threads(4)



def _msk_clock():
    return time.strftime('%H:%M:%S', time.gmtime(time.time() + 3 * 3600))

def log(m):
    line = f'[{_msk_clock()}] {m}'
    print(line, flush=True)
    try:
        with open(LOG, 'a', encoding='utf-8') as f: f.write(line + '\n')
    except Exception: pass


def image_path(url, download=True):
    if url.startswith('/images/'):
        p = os.path.join(ROOT, 'public', url.lstrip('/'))
        return p if os.path.exists(p) and os.path.getsize(p) > 0 else None
    p = os.path.join(CACHE, hashlib.md5(url.encode()).hexdigest() + '.jpg')
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return p
    if not download:
        return None
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=20) as r: data = r.read()
        if data:
            os.makedirs(CACHE, exist_ok=True)
            with open(p, 'wb') as f: f.write(data)
            return p
    except Exception:
        return None
    return None


def main():
    limit = next((int(a.split('=')[1]) for a in sys.argv[1:] if a.startswith('--limit=')), 0)
    con = sqlite3.connect(DB)
    urls = [r[0] for r in con.execute('SELECT DISTINCT url FROM photos')]
    label_urls = [r[0] for r in con.execute('SELECT DISTINCT url FROM photo_labels')]
    con.close()
    d = np.load(EMB, allow_pickle=False) if os.path.exists(EMB) else None
    cache = {}
    if d is not None:
        for u, v in zip([str(x) for x in d['urls'].tolist()], d['E']):
            cache[u] = v
    all_urls = list(dict.fromkeys(urls + [u for u in label_urls if u not in set(urls)]))
    # Повторяем и пустые (нулевые) эмбеддинги: фото могли не скачаться в прошлый раз.
    todo = [u for u in all_urls if (u not in cache) or not np.any(cache[u])]
    if limit: todo = todo[:limit]
    log(f'urls={len(all_urls)} cached={len(cache)} todo={len(todo)}')
    if not todo:
        log('DONE nothing to do')
        return
    from transformers import CLIPModel, CLIPProcessor
    m = CLIPModel.from_pretrained('openai/clip-vit-base-patch32').eval()
    p = CLIPProcessor.from_pretrained('openai/clip-vit-base-patch32')
    t0 = time.time()
    B = 64
    done = missing = 0
    buf = []
    def flush():
        nonlocal done
        if not buf: return
        inp = p(images=[im for _, im in buf], return_tensors='pt')
        with torch.inference_mode():
            out = m.get_image_features(**inp)
            o = getattr(out, 'pooler_output', out)
            o = o / o.norm(dim=-1, keepdim=True)
            o = o.numpy().astype(np.float32)
        for (u, _), v in zip(buf, o):
            cache[u] = v
        done += len(buf)
        buf.clear()
        save()
    def save():
        urls_ = list(cache.keys())
        E = np.stack([cache[u] for u in urls_]).astype(np.float32)
        tmp = EMB + '.tmp.npz'; np.savez(tmp, urls=np.array(urls_), E=E); os.replace(tmp, EMB)
    for u in todo:
        fp = image_path(u)
        if not fp:
            missing += 1
            cache[u] = np.zeros(512, np.float32)
            continue
        try:
            im = Image.open(fp).convert('RGB')
        except Exception:
            missing += 1
            cache[u] = np.zeros(512, np.float32)
            continue
        buf.append((u, im))
        if len(buf) >= B:
            flush()
            if done % 512 == 0:
                log(f'{done}/{len(todo)} {time.time()-t0:.0f}s missing={missing}')
    flush()
    # финальное сохранение
    if cache:
        save()
    log(f'DONE embedded={done} missing={missing} total_cached={len(cache)} in {time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
