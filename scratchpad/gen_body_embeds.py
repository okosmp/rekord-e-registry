#!/usr/bin/env python3
"""Генерация ResNet18-эмбеддингов для кузова (embed_v5.npz).

Зеркалит выбор фото из relabel.py cmd_body: до 4 внешних фото на машину,
не спорных, со спорным флагом hidden=0, имеющих CLIP-эмбеддинг.
ResNet18 (fc=Identity), L2-нормировка, 512-dim.
"""
import os, sys, sqlite3, time, hashlib, urllib.request
import numpy as np
import cv2
import torch
import torchvision.models as tvm

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
DB = os.path.join(DATA, 'rekord.db')
JEMB = os.path.join(DATA, 'junk-emb.npz')
OUT = os.path.join(ROOT, 'scratchpad', 'body_dataset', 'embed_v5.npz')
IMGCACHE = '/tmp/rekord-imgs'
BODY_CLASSES = ['sedan2', 'sedan4', 'caravan5', 'caravan3']
EXTERIOR_ANGLES = ('front', 'front34', 'side', 'rear34', 'rear', 'top', 'multi', 'trunk')

os.makedirs(os.path.dirname(OUT), exist_ok=True)
os.makedirs(IMGCACHE, exist_ok=True)

def image_path(url, allow_download=True):
    if url.startswith('/images/'):
        p = os.path.join(ROOT, 'public', url.lstrip('/'))
        if os.path.exists(p) and os.path.getsize(p) > 0:
            return p
        return None
    p = os.path.join(IMGCACHE, hashlib.md5(url.encode()).hexdigest() + '.jpg')
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return p
    if not allow_download:
        return None
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=20) as r:
            data = r.read()
        if data and len(data) > 500:
            with open(p, 'wb') as f:
                f.write(data)
            return p
    except Exception:
        return None
    return None

def main():
    limit = None
    for a in sys.argv[1:]:
        if a.startswith('--limit='):
            limit = int(a.split('=')[1])
    t0 = time.time()
    torch.set_num_threads(2)
    model = tvm.resnet18(weights=tvm.ResNet18_Weights.IMAGENET1K_V1)
    model.fc = torch.nn.Identity()
    model.eval()

    # CLIP index
    J = np.load(JEMB, allow_pickle=True)
    jidx = {str(u): i for i, u in enumerate(J['urls'])}
    JE = J['E']

    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    rows = con.execute(
        "SELECT p.id, p.car_id, p.url, p.angle, p.position, p.disputed, "
        "c.registry_no, c.body, c.body_source, c.series, c.year, c.source "
        "FROM photos p JOIN cars c ON c.id = p.car_id "
        "WHERE COALESCE(p.hidden,0)=0 ORDER BY p.car_id, p.position, p.id"
    ).fetchall()

    from collections import defaultdict
    by_car = defaultdict(list)
    for r in rows:
        if r['disputed']:
            continue
        by_car[r['car_id']].append(dict(r))

    # pick up to 4 exterior photos per car with CLIP emb
    jobs = []  # list of (car_dict, photo_dict)
    cars_meta = {}
    for cid, ps in by_car.items():
        ps.sort(key=lambda p: (0 if p['angle'] in EXTERIOR_ANGLES else 1, p['position'] or 0, p['id']))
        picked = [p for p in ps[:4] if p['url'] in jidx and np.any(JE[jidx[p['url']]])]
        if not picked:
            continue
        if picked[0]['body'] not in BODY_CLASSES:
            continue
        cars_meta[cid] = picked[0]
        for ph in picked:
            jobs.append((cid, ph))

    if limit:
        # limit by unique cars: take first N cars
        seen = set()
        filtered = []
        for cid, ph in jobs:
            if cid in seen:
                filtered.append((cid, ph))
                continue
            if len(seen) < limit:
                seen.add(cid)
                filtered.append((cid, ph))
            else:
                break
        jobs = filtered

    print(f'cars with picked photos: {len(cars_meta)}, photo rows: {len(jobs)}, limit={limit}', flush=True)

    # prepare
    E_out = []
    G_out = []
    Y_out = []
    S_out = []
    B_out = []
    U_out = []

    batch_size = 16
    # process in batches
    i = 0
    n = len(jobs)
    while i < n:
        batch = jobs[i:i+batch_size]
        tensors = []
        meta_batch = []
        for cid, ph in batch:
            p = image_path(ph['url'], allow_download=True)
            if not p:
                continue
            im = cv2.imread(p)
            if im is None:
                continue
            im = cv2.cvtColor(im, cv2.COLOR_BGR2RGB)
            im = cv2.resize(im, (224, 224), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
            im = (im - np.array([0.485, 0.456, 0.406], np.float32)) / np.array([0.229, 0.224, 0.225], np.float32)
            t = torch.from_numpy(im.transpose(2, 0, 1))  # (3,224,224)
            tensors.append(t)
            meta_batch.append((cid, ph))
        if not tensors:
            i += batch_size
            continue
        with torch.no_grad():
            x = torch.stack(tensors)
            e = model(x).numpy()
        # normalize
        norms = np.linalg.norm(e, axis=1, keepdims=True) + 1e-9
        e = (e / norms).astype(np.float32)
        for k, (cid, ph) in enumerate(meta_batch):
            cm = cars_meta[cid]
            E_out.append(e[k])
            G_out.append(cid)
            Y_out.append(cm['body'])
            S_out.append(cm['source'])
            B_out.append(cm['body_source'])
            U_out.append(ph['url'])
        i += batch_size
        done = min(i, n)
        if done % 200 == 0 or done == n:
            print(f'  {done}/{n}  elapsed {time.time()-t0:.0f}s', flush=True)

    con.close()

    E = np.stack(E_out).astype(np.float32)
    G = np.array(G_out)
    Y = np.array(Y_out)
    S = np.array(S_out)
    B = np.array(B_out)
    U = np.array(U_out)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    np.savez(OUT, E=E, G=G, Y=Y, S=S, B=B, U=U)
    print(f'SAVED {OUT}: E={E.shape} G={G.shape} Y={Y.shape} unique cars={len(set(G.tolist()))} elapsed {time.time()-t0:.0f}s', flush=True)

if __name__ == '__main__':
    main()
