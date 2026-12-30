#!/usr/bin/env python3
"""ResNet18-эмбеддинги для всех фото реестра (быстрый общий признак).

Кэш: /tmp/rekord-resnet.npz (urls, E). Локальные файлы — public/images,
удалённые — /tmp/rekord-imgs/<md5>.jpg (см. recheck_download.py).
"""
import os, sys, sqlite3, time, hashlib, urllib.request, json
import numpy as np, cv2, torch, torchvision.models as tvm

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, 'data', 'rekord.db')
CACHE = '/tmp/rekord-imgs'
OUT = '/tmp/rekord-resnet.npz'
LOG = os.path.join(ROOT, 'data', 'recheck-embed.log')
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)
torch.set_num_threads(4)

_net = None
def net():
    global _net
    if _net is None:
        m = tvm.resnet18(weights=tvm.ResNet18_Weights.IMAGENET1K_V1)
        m.fc = torch.nn.Identity(); m.eval(); _net = m
    return _net


def _msk_clock():
    return time.strftime('%H:%M:%S', time.gmtime(time.time() + 3 * 3600))

def log(msg):
    line = f'[{_msk_clock()}] {msg}'
    print(line, flush=True)
    try:
        with open(LOG, 'a', encoding='utf-8') as f: f.write(line + '\n')
    except Exception: pass

def img_path(url):
    if url.startswith('/images/'):
        p = os.path.join(ROOT, 'public', url.lstrip('/'))
        return p if os.path.exists(p) and os.path.getsize(p) > 0 else None
    p = os.path.join(CACHE, hashlib.md5(url.encode()).hexdigest() + '.jpg')
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return p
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

def prep(im):
    im = cv2.cvtColor(im, cv2.COLOR_BGR2RGB)
    im = cv2.resize(im, (224, 224), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    return (im - MEAN) / STD

def load_cache():
    if not os.path.exists(OUT): return {}, []
    d = np.load(OUT, allow_pickle=False)
    urls = [str(u) for u in d['urls'].tolist()]
    E = d['E']
    return {u: E[i] for i, u in enumerate(urls)}, urls

def save_cache(cache):
    if not cache: return
    urls = list(cache.keys())
    E = np.stack([cache[u] for u in urls]).astype(np.float32)
    tmp = OUT + '.tmp.npz'
    np.savez(tmp, urls=np.array(urls), E=E)
    os.replace(tmp, OUT)

@torch.no_grad()
def run_batch(buf):
    """buf: [(url, img_array)] -> {url: emb}"""
    if not buf: return {}
    arr = np.stack([prep(im) for _, im in buf])
    t = torch.from_numpy(arr.transpose(0, 3, 1, 2))
    out = net()(t).numpy()
    res = {}
    for (u, _), e in zip(buf, out):
        e = e / (np.linalg.norm(e) + 1e-9)
        res[u] = e.astype(np.float32)
    return res

def main():
    limit = next((int(a.split('=')[1]) for a in sys.argv[1:] if a.startswith('--limit=')), 0)
    con = sqlite3.connect(DB)
    urls = [r[0] for r in con.execute('SELECT DISTINCT url FROM photos ORDER BY url')]
    con.close()
    cache, _ = load_cache()
    todo = [u for u in urls if u not in cache]
    if limit: todo = todo[:limit]
    log(f'urls={len(urls)} cached={len(cache)} todo={len(todo)}')
    t0 = time.time()
    buf = []
    done = 0
    missing = 0
    for u in todo:
        p = img_path(u)
        im = cv2.imread(p) if p else None
        if im is None or im.shape[0] < 20 or im.shape[1] < 20:
            missing += 1
            cache[u] = np.zeros(512, np.float32)  # помечаем как обработанный
            continue
        buf.append((u, im))
        if len(buf) >= 32:
            cache.update(run_batch(buf)); buf = []
            done += 32
            if done % 640 == 0:
                save_cache(cache)
                log(f'{done}/{len(todo)} {time.time()-t0:.0f}s missing={missing}')
    if buf:
        cache.update(run_batch(buf)); done += len(buf)
    save_cache(cache)
    log(f'DONE processed={done} missing={missing} cached={len(cache)} in {time.time()-t0:.0f}s')

if __name__ == '__main__':
    main()
