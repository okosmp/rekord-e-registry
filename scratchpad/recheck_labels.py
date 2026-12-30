#!/usr/bin/env python3
"""Досчитывает CLIP-эмбеддинги для фото из photo_labels, которых нет в кэше
(или у которых там нулевой вектор). Нужно для обучения модели «мусорных» фото:
после пересборки data/junk-emb.npz часть старых меток осталась без признаков.

Скачивание идёт в 12 потоков; для nomerogram.ru используется зеркало wsrv.nl.
Пишет прогресс в data/recheck-labels.log и дописывает data/junk-emb.npz.
"""
import os, sys, sqlite3, time, hashlib, urllib.request, urllib.parse, json
os.environ.setdefault('HF_HOME', '/tmp/hf')
for _k in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
    os.environ.setdefault(_k, '2')
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scratchpad'))

DB = os.path.join(ROOT, 'data', 'rekord.db')
EMB = os.path.join(ROOT, 'data', 'junk-emb.npz')
CACHE = '/tmp/rekord-imgs'
LOG = os.path.join(ROOT, 'data', 'recheck-labels.log')



def _msk_clock():
    return time.strftime('%H:%M:%S', time.gmtime(time.time() + 3 * 3600))

def log(m):
    line = f'[{_msk_clock()}] {m}'
    print(line, flush=True)
    try:
        with open(LOG, 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except Exception:
        pass


def cache_path(url):
    return os.path.join(CACHE, hashlib.md5(url.encode()).hexdigest() + '.jpg')


def fetch(url, timeout=10):
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
        'Referer': 'https://nomerogram.ru/' if 'nomerogram' in url else url,
    })
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read(15 * 1024 * 1024 + 1)
    if not data or len(data) < 500 or len(data) > 15 * 1024 * 1024:
        raise ValueError('bad size')
    return data


def ensure_image(url):
    if url.startswith('/images/'):
        p = os.path.join(ROOT, 'public', url.lstrip('/'))
        return p if os.path.exists(p) and os.path.getsize(p) > 0 else None
    p = cache_path(url)
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return p
    os.makedirs(CACHE, exist_ok=True)
    data = None
    try:
        data = fetch(url)
    except Exception:
        try:
            data = fetch('https://wsrv.nl/?url=' + urllib.parse.quote(url, safe=''), 18)
        except Exception:
            return None
    try:
        with open(p, 'wb') as f:
            f.write(data)
        return p
    except Exception:
        return None


def main():
    limit = next((int(a.split('=')[1]) for a in sys.argv[1:] if a.startswith('--limit=')), 0)
    con = sqlite3.connect(DB)
    urls = [r[0] for r in con.execute('SELECT DISTINCT url FROM photo_labels')]
    con.close()
    d = np.load(EMB, allow_pickle=False)
    cache = {str(u): v for u, v in zip(d['urls'].tolist(), d['E'])}
    todo = [u for u in urls if (u not in cache) or not np.any(cache[u])]
    if limit:
        todo = todo[:limit]
    log(f'label urls={len(urls)} need={len(todo)} cached={len(cache)}')

    from concurrent.futures import ThreadPoolExecutor
    from PIL import Image
    import torch
    torch.set_num_threads(2)
    from transformers import CLIPModel, CLIPProcessor

    t0 = time.time()
    # 1) скачиваем фото в параллель
    paths = {}
    with ThreadPoolExecutor(max_workers=12) as ex:
        futs = {ex.submit(ensure_image, u): u for u in todo}
        for i, (f, u) in enumerate(((f, u) for f, u in futs.items()), 1):
            pass
        from concurrent.futures import as_completed
        done_dl = 0
        for f in as_completed(futs):
            u = futs[f]
            try:
                p = f.result()
            except Exception:
                p = None
            if p:
                paths[u] = p
            done_dl += 1
            if done_dl % 200 == 0 or done_dl == len(todo):
                log(f'скачано {len(paths)}/{done_dl} ({len(todo)} нужно) {time.time()-t0:.0f}s')
    if not paths:
        log('DONE фото не найдены')
        return

    # 2) считаем CLIP-эмбеддинги батчами и сохраняем по ходу
    model = CLIPModel.from_pretrained('openai/clip-vit-base-patch32').eval()
    proc = CLIPProcessor.from_pretrained('openai/clip-vit-base-patch32')

    def save():
        urls_ = list(cache.keys())
        E = np.stack([cache[u] for u in urls_]).astype(np.float32)
        tmp = EMB + '.tmp.npz'
        np.savez(tmp, urls=np.array(urls_), E=E)
        os.replace(tmp, EMB)

    B = 32
    buf = []
    done = 0
    missing = 0

    def flush():
        nonlocal done
        if not buf:
            return
        inp = proc(images=[im for _, im in buf], return_tensors='pt')
        with torch.inference_mode():
            out = model.get_image_features(**inp)
            o = getattr(out, 'pooler_output', out)
            o = o / o.norm(dim=-1, keepdim=True)
            o = o.numpy().astype(np.float32)
        for (u, _), v in zip(buf, o):
            cache[u] = v
        done += len(buf)
        buf.clear()
        save()

    for u, fp in paths.items():
        try:
            im = Image.open(fp).convert('RGB')
        except Exception:
            missing += 1
            continue
        buf.append((u, im))
        if len(buf) >= B:
            flush()
            if done % 256 == 0:
                log(f'эмбеддинги {done}/{len(paths)} {time.time()-t0:.0f}s')
    flush()
    log(f'DONE embedded={done} missing={missing} total_cached={len(cache)} in {time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
