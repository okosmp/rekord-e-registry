#!/usr/bin/env python3
"""Модель распознавания «мусорных» фото для страницы «Спорные фото».

Учится на ответах пользователя из таблицы photo_labels:
  label='junk' — пользователь подтвердил, что это мусор (фото удалено);
  label='keep' — пользователь подтвердил, что фото нужное (возвращено в реестр).
Каждое фото кодируется эмбеддингом CLIP ViT-B/32 (224x224, усреднение с
горизонтальным отражением), поверх — логистическая регрессия. Эмбеддинги
кэшируются в data/junk-emb.npz, поэтому переобучение после новых ответов
занимает секунды. Качество считается по машинам (group k-fold), чтобы снимки
одной машины не попадали одновременно в обучение и проверку.

  python3 scratchpad/junklab.py train
  python3 scratchpad/junklab.py predict <id|файл> ...
"""
import os, sys, json, time, hashlib, random, urllib.request, sqlite3
os.environ.setdefault('HF_HOME', '/tmp/hf')
import numpy as np
import cv2
import torch
import torch.nn as nn
import torchvision.models as tvm

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def _resolve_dir(env_name, default_rel):
    v = os.environ.get(env_name)
    if v:
        return v if os.path.isabs(v) else os.path.join(ROOT, v)
    return os.path.join(ROOT, default_rel)
DATA = _resolve_dir('REKORD_DATA_DIR', 'data')
def _resolve_db():
    v = os.environ.get('REKORD_DB_PATH')
    if v:
        return v if os.path.isabs(v) else os.path.join(ROOT, v)
    return os.path.join(DATA, 'rekord-working.db')
DB = _resolve_db()
PRODUCTION_DB = os.path.join(ROOT, 'data', 'rekord.db')
if os.path.realpath(DB) == os.path.realpath(PRODUCTION_DB) and os.environ.get('REKORD_ALLOW_WRITES') != '1':
    raise SystemExit('ОТКАЗ: junklab.py не должен использовать production data/rekord.db. '
                    'Установите REKORD_DB_PATH=data/rekord-working.db (или REKORD_ALLOW_WRITES=1).')
BAK = os.path.join(ROOT, 'data/rekord.db.bak-clean18dec')
DET_CACHE = os.path.join(DATA, 'junk-det.npz')
DET_DIM = 4
OCR_CACHE = os.path.join(DATA, 'junk-ocr.npz')
DB_DIM = 5
OCR_DIM = 5
CACHE = os.path.join(DATA, 'junk-imgs')
EMB_CACHE = os.path.join(DATA, 'junk-emb.npz')
MODEL = os.path.join(DATA, 'junk-model.npz')
REPORT = os.path.join(DATA, 'junk-model.json')
STATUS = os.path.join(DATA, 'junk-job.json')
SCORES = os.path.join(DATA, 'junk-scores.jsonl')
AUTO_DISPUTE_PROB = 0.35  # модель сама ставит в очередь подозрительные кадры (>= 0.35)
CLIP_NAME = 'openai/clip-vit-base-patch32'
DIM = 512
ZS_PROMPTS = [
    'a photo of an Opel Rekord car',
    'a close-up photo of a license plate',
    'a photo of a car document or certificate',
    'a photo of a car part or engine',
    'a screenshot of a website or app',
    'a photo of a magazine or newspaper',
]
ZS_DIM = len(ZS_PROMPTS)

# Тексты для объяснения причины (не влияют на обучение).
EXPLAIN_PROMPTS = [
    'a photo of an Opel Rekord car',
    'a photo of a different car brand like Lada or Moskvich',
    'a photo of a modern foreign car',
    'a photo of a car interior or dashboard',
    'a photo of a car engine or spare part',
    'a photo of a car document certificate or screenshot',
    'a photo of an empty garage or wall',
    'a close-up photo of a license plate',
]
EXPLAIN_LABELS = [
    'не похоже на Rekord',
    'другая марка (ВАЗ/Москвич)',
    'современная иномарка',
    'салон/приборная панель',
    'двигатель/запчасть',
    'документ/скриншот',
    'пустой гараж/стена',
    'номер крупным планом',
]
WD = 0.0005
torch.set_num_threads(4)
JOB_STATE = {}


def write_status(**kw):
    """Записать ход работы (обучение + сканирование) в data/junk-job.json."""
    state = dict(JOB_STATE)
    state.update(kw)
    state['updatedAt'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    JOB_STATE.clear()
    JOB_STATE.update(state)
    tmp = STATUS + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(tmp, STATUS)


def cache_path(url):
    return os.path.join(CACHE, hashlib.sha1(url.encode('utf-8')).hexdigest() + '.img')


def image_for(url, photo_id=None):
    """Локальный путь к фото: кэш, локальный файл сайта или скачивание по URL."""
    if url.startswith('/images/'):
        p = os.path.join(ROOT, 'public', url.lstrip('/'))
        return p if os.path.exists(p) and os.path.getsize(p) > 0 else None
    dst = cache_path(url)
    if os.path.exists(dst) and os.path.getsize(dst) > 0:
        return dst
    if photo_id:
        sheet = os.path.join(ROOT, 'tmp/sheetimgs', f'{photo_id}.img')
        if os.path.exists(sheet) and os.path.getsize(sheet) > 0:
            return sheet
    os.makedirs(CACHE, exist_ok=True)
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=20) as r:
            data = r.read()
        if not data:
            return None
        with open(dst, 'wb') as f:
            f.write(data)
        return dst
    except Exception as e:
        print('download failed', url[:80], e, flush=True)
        return None


def latest_labels():
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    rows = con.execute('SELECT * FROM photo_labels ORDER BY id ASC').fetchall()
    con.close()
    latest = {}
    for r in rows:
        # Метка относится к конкретной записи фото, а не только к URL:
        # один и тот же файл может быть связан с разными карточками.
        key = ('photo', r['photo_id']) if r['photo_id'] is not None else ('url', r['url'])
        latest[key] = r
    return list(latest.values())


_clip = None
_text_emb = None


def clip_model():
    global _clip
    if _clip is None:
        from transformers import CLIPModel, CLIPProcessor
        m = CLIPModel.from_pretrained(CLIP_NAME).eval()
        p = CLIPProcessor.from_pretrained(CLIP_NAME)
        _clip = (m, p)
    return _clip


def text_features():
    """L2-нормированные эмбеддинги текстовых запросов (zero-shot признаки)."""
    global _text_emb
    if _text_emb is None:
        m, p = clip_model()
        inp = p(text=ZS_PROMPTS, return_tensors='pt', padding=True)
        with torch.no_grad():
            out = m.get_text_features(**inp)
            t = getattr(out, 'pooler_output', out)
            t = t / t.norm(dim=-1, keepdim=True)
            _text_emb = t.numpy().astype(np.float32)
    return _text_emb


def zeroshot(vec):
    """Косинусное сходство image-эмбеддинга с каждым текстовым запросом.

    vec: (512,) или (n, 512) L2-нормированный. Возвращает (N,) или (n, N).
    """
    te = text_features()  # (N, 512)
    if np.ndim(vec) == 1:
        return (vec @ te.T).astype(np.float32)
    return (np.asarray(vec, dtype=np.float32) @ te.T).astype(np.float32)


_explain_text_emb = None


def explain_text_features():
    global _explain_text_emb
    if _explain_text_emb is None:
        m, p = clip_model()
        inp = p(text=EXPLAIN_PROMPTS, return_tensors='pt', padding=True)
        with torch.no_grad():
            out = m.get_text_features(**inp)
            t = getattr(out, 'pooler_output', out)
            t = t / t.norm(dim=-1, keepdim=True)
            _explain_text_emb = t.numpy().astype(np.float32)
    return _explain_text_emb


def explain_category(vec):
    """Возвращает (индекс, метка) ближайшей категории мусора по zero-shot."""
    te = explain_text_features()
    v = np.asarray(vec, dtype=np.float32).ravel()
    v = v / (np.linalg.norm(v) + 1e-9)
    sims = v @ te.T
    idx = int(np.argmax(sims))
    return idx, EXPLAIN_LABELS[idx]


_det_model = None


def det_model():
    global _det_model
    if _det_model is None:
        from torchvision.models.detection import fasterrcnn_mobilenet_v3_large_fpn
        m = fasterrcnn_mobilenet_v3_large_fpn(weights='DEFAULT').eval()
        _det_model = m
    return _det_model


def _det_features_from_preds(preds, h, w):
    boxes = preds['boxes']; labels = preds['labels']; scores = preds['scores']
    mask = scores > 0.5
    boxes = boxes[mask]; labels = labels[mask]; scores = scores[mask]
    area_img = float(h * w) if h * w > 0 else 1.0
    car_classes = {3, 4, 6, 8}  # COCO: car, motorcycle, bus, truck (Faster R-CNN labels)
    # Note: torchvision Faster R-CNN uses COCO 91 classes: 1 person, 3 car, 4 motorcycle, 6 bus, 8 truck
    has_car = 0.0
    car_area = 0.0
    has_person = 0.0
    for box, lab in zip(boxes, labels):
        li = int(lab.item())
        if li in car_classes:
            has_car = 1.0
            x1, y1, x2, y2 = [float(v) for v in box.tolist()]
            car_area += max(0.0, (x2 - x1) * (y2 - y1))
        if li == 1:
            has_person = 1.0
    car_ratio = car_area / area_img
    num_obj = int(len(boxes))
    num_scaled = min(1.0, num_obj / 10.0)
    return np.array([has_car, car_ratio, num_scaled, has_person], dtype=np.float32)


def detect_paths(paths, batch=4):
    """Детекция Faster R-CNN (MobileNet) для списка путей."""
    from PIL import Image
    import torchvision.transforms as T
    m = det_model()
    tf = T.ToTensor()
    tensors = []
    idxs = []
    sizes = []
    for i, p in enumerate(paths):
        try:
            im = Image.open(p).convert('RGB')
            tensors.append(tf(im))
            idxs.append(i)
            sizes.append((im.size[1], im.size[0]))  # h, w
        except Exception:
            pass
    res = [None] * len(paths)
    for start in range(0, len(idxs), batch):
        part_idx = idxs[start:start + batch]
        part_ten = [tensors[start + j] for j in range(len(part_idx))]
        part_sizes = [sizes[start + j] for j in range(len(part_idx))]
        with torch.no_grad():
            preds_list = m(part_ten)
        for j, (pi, preds) in enumerate(zip(part_idx, preds_list)):
            h, w = part_sizes[j]
            res[pi] = _det_features_from_preds(preds, h, w)
    return res


def load_det_cache():
    if not os.path.exists(DET_CACHE):
        return {}, None
    d = np.load(DET_CACHE, allow_pickle=False)
    urls = [str(u) for u in d['urls'].tolist()]
    E = d['E']
    return {u: E[i] for i, u in enumerate(urls)}, E.shape[0]


def save_det_cache(cache):
    if not cache:
        return
    urls = list(cache.keys())
    E = np.stack([cache[u] for u in urls]).astype(np.float32)
    tmp = DET_CACHE + '.tmp.npz'
    np.savez(tmp, urls=np.array(urls), E=E)
    os.replace(tmp, DET_CACHE)


def det_with_cache(items):
    """items: список (key, image_path). Возвращает словарь key -> вектор."""
    cache, _ = load_det_cache()
    missing = [(k, p) for k, p in items if k not in cache and p]
    if missing:
        t0 = time.time()
        vecs = detect_paths([p for _, p in missing], batch=2)
        for (k, _), v in zip(missing, vecs):
            if v is not None:
                cache[k] = v
        save_det_cache(cache)
        print(f'det new: {sum(1 for v in vecs if v is not None)} in {time.time() - t0:.1f}s', flush=True)
    return cache


_ocr_reader = None


def ocr_reader():
    global _ocr_reader
    if _ocr_reader is None:
        import easyocr
        _ocr_reader = easyocr.Reader(['en', 'ru', 'uk'], gpu=False, verbose=False)
    return _ocr_reader


def _ocr_features_from_results(res):
    import re
    texts = [r[1] for r in res] if res else []
    total_chars = sum(len(t) for t in texts)
    has_text = 1.0 if texts else 0.0
    num_regions = min(1.0, len(texts) / 5.0)
    joined = ' '.join(texts).lower()
    has_url = 1.0 if ('http' in joined or 'www.' in joined or '.com' in joined or '.ua' in joined or '.ru' in joined) else 0.0
    # номерной знак: 5-9 символов, буквы+цифры
    plate_like = 0.0
    for t in texts:
        s = t.replace(' ', '').replace('-', '')
        if 5 <= len(s) <= 9 and any(c.isdigit() for c in s) and any(c.isalpha() for c in s):
            plate_like = 1.0
            break
    text_len_norm = min(1.0, total_chars / 100.0)
    return np.array([has_text, num_regions, has_url, plate_like, text_len_norm], dtype=np.float32)


def ocr_one(path):
    if not path:
        return np.zeros(OCR_DIM, dtype=np.float32)
    try:
        import cv2
        img = cv2.imread(path)
        if img is None:
            return np.zeros(OCR_DIM, dtype=np.float32)
        h, w = img.shape[:2]
        if max(h, w) > 1024:
            scale = 1024.0 / max(h, w)
            img = cv2.resize(img, (int(w * scale), int(h * scale)))
        res = ocr_reader().readtext(img)
        return _ocr_features_from_results(res)
    except Exception:
        return np.zeros(OCR_DIM, dtype=np.float32)


def load_ocr_cache():
    if not os.path.exists(OCR_CACHE):
        return {}, None
    d = np.load(OCR_CACHE, allow_pickle=False)
    urls = [str(u) for u in d['urls'].tolist()]
    E = d['E']
    return {u: E[i] for i, u in enumerate(urls)}, E.shape[0]


def save_ocr_cache(cache):
    if not cache:
        return
    urls = list(cache.keys())
    E = np.stack([cache[u] for u in urls]).astype(np.float32)
    tmp = OCR_CACHE + '.tmp.npz'
    np.savez(tmp, urls=np.array(urls), E=E)
    os.replace(tmp, OCR_CACHE)


def ocr_with_cache(items):
    """items: список (key, image_path). Возвращает словарь key -> вектор."""
    cache, _ = load_ocr_cache()
    missing = [(k, p) for k, p in items if k not in cache and p]
    if missing:
        t0 = time.time()
        for i, (k, p) in enumerate(missing, 1):
            cache[k] = ocr_one(p)
            if i % 50 == 0 or i == len(missing):
                print(f'ocr {i}/{len(missing)}', flush=True)
        save_ocr_cache(cache)
        print(f'ocr new: {len(missing)} in {time.time() - t0:.1f}s', flush=True)
    return cache


@torch.no_grad()
def embed_paths(paths, batch=16):
    """L2-нормированные эмбеддинги CLIP (среднее оригинала и отражения)."""
    m, p = clip_model()
    res = [None] * len(paths)
    buf, pos = [], []

    def flush():
        if not buf:
            return
        inp = p(images=buf, return_tensors='pt')
        out = m.get_image_features(**inp)
        o = getattr(out, 'pooler_output', out)
        o = o / o.norm(dim=-1, keepdim=True)
        o = o.numpy()
        for k, i in enumerate(pos):
            v = (o[2 * k] + o[2 * k + 1]) / 2
            v = v / (np.linalg.norm(v) + 1e-9)
            res[i] = v.astype(np.float32)
        buf.clear()
        pos.clear()

    for i, path in enumerate(paths):
        im = cv2.imread(path) if path else None
        if im is None:
            continue
        im = cv2.cvtColor(im, cv2.COLOR_BGR2RGB)
        im = cv2.resize(im, (224, 224), interpolation=cv2.INTER_AREA)
        buf.append(im)
        buf.append(cv2.flip(im, 1))
        pos.append(i)
        if len(pos) >= batch:
            flush()
    flush()
    return res


def load_emb_cache():
    if not os.path.exists(EMB_CACHE):
        return {}, None
    d = np.load(EMB_CACHE, allow_pickle=False)
    urls = [str(u) for u in d['urls'].tolist()]
    E = d['E']
    return {u: E[i] for i, u in enumerate(urls)}, E.shape[0]


def save_emb_cache(cache):
    if not cache:
        return
    urls = list(cache.keys())
    E = np.stack([cache[u] for u in urls]).astype(np.float32)
    tmp = EMB_CACHE + '.tmp.npz'
    np.savez(tmp, urls=np.array(urls), E=E)
    os.replace(tmp, EMB_CACHE)


def embed_with_cache(items):
    """items: список (key, image_path). Возвращает словарь key -> вектор."""
    cache, _ = load_emb_cache()
    missing = [(k, p) for k, p in items if k not in cache and p]
    if missing:
        t0 = time.time()
        vecs = embed_paths([p for _, p in missing])
        for (k, _), v in zip(missing, vecs):
            if v is not None:
                cache[k] = v
        save_emb_cache(cache)
        print(f'embedded new: {sum(1 for _, v in zip(missing, vecs) if v is not None)} in {time.time() - t0:.1f}s', flush=True)
    return cache


def auc_score(y, p):
    a = p[y == 1]
    b = p[y == 0]
    if len(a) == 0 or len(b) == 0:
        return None
    return float((a[:, None] > b[None, :]).mean() + 0.5 * (a[:, None] == b[None, :]).mean())


def metrics(y, p, thr=0.5):
    auc = auc_score(y, p)
    pred = (p >= thr).astype(np.int64)
    acc = float((pred == y).mean()) if len(y) else 0.0
    tp = int(((pred == 1) & (y == 1)).sum())
    fp = int(((pred == 1) & (y == 0)).sum())
    fn = int(((pred == 0) & (y == 1)).sum())
    prec = tp / (tp + fp) if (tp + fp) else 0.0
    rec = tp / (tp + fn) if (tp + fn) else 0.0
    return auc, acc, prec, rec


def best_threshold(y, p):
    best_t, best_f1 = 0.5, -1.0
    for t in np.linspace(0.05, 0.95, 91):
        pred = (p >= t).astype(np.int64)
        tp = int(((pred == 1) & (y == 1)).sum())
        fp = int(((pred == 1) & (y == 0)).sum())
        fn = int(((pred == 0) & (y == 1)).sum())
        if tp == 0:
            continue
        f1 = 2 * tp / (2 * tp + fp + fn)
        if f1 > best_f1:
            best_f1, best_t = f1, float(t)
    return round(best_t, 2)


def fit_logreg(X, y, steps=1000, lr=0.05, wd=WD, seed=0):
    torch.manual_seed(seed)
    x = torch.from_numpy(X.astype(np.float32))
    t = torch.from_numpy(y.astype(np.float32))
    w = torch.zeros(x.shape[1], requires_grad=True)
    b = torch.zeros(1, requires_grad=True)
    opt = torch.optim.Adam([w, b], lr=lr)
    for _ in range(steps):
        opt.zero_grad()
        z = x @ w + b
        loss = torch.nn.functional.binary_cross_entropy_with_logits(z, t) + wd * (w * w).sum()
        loss.backward()
        opt.step()
    return w.detach().numpy().astype(np.float32), float(b.detach().numpy()[0])


def prob_of(X, w, b):
    z = X.astype(np.float32) @ w + b
    return (1.0 / (1.0 + np.exp(-z))).astype(np.float32)


def train():
    t0 = time.time()
    labels = latest_labels()
    if not labels:
        raise SystemExit('Нет меток в photo_labels: сначала ответьте на странице «Спорные фото».')
    paths = [image_for(r['url'], r['photo_id']) for r in labels]
    cache = embed_with_cache([(r['url'], p) for r, p in zip(labels, paths)])
    X, y, g = [], [], []
    for r, p in zip(labels, paths):
        v = cache.get(r['url'])
        if v is None or not p:
            continue
        zs = zeroshot(np.asarray(v, dtype=np.float32)[None, :])[0]
        dbf = car_db_features(r['car_id'])
        x = np.concatenate([np.asarray(v, dtype=np.float32), zs, dbf]).astype(np.float32)
        X.append(x)
        y.append(1 if r['label'] == 'junk' else 0)
        g.append(r['car_id'] or ('url:' + r['url']))
    X = np.stack(X).astype(np.float32) if X else np.zeros((0, DIM + ZS_DIM + DB_DIM), np.float32)
    y = np.array(y, np.int64)
    n = len(y)
    njunk = int((y == 1).sum())
    nkeep = int((y == 0).sum())
    print(f'labels={len(labels)} used={n} junk={njunk} keep={nkeep}', flush=True)
    if njunk < 2 or nkeep < 2:
        raise SystemExit('Слишком мало меток: нужно минимум 2 «мусор» и 2 «нужные».')

    # Групповая кросс-валидация по машинам.
    uniq = sorted(set(g))
    random.Random(0).shuffle(uniq)
    k = min(5, max(2, len(uniq)))
    folds = [set(uniq[i::k]) for i in range(k)]
    oof = np.full(n, np.nan, np.float32)
    fold_rows = []
    for f, val_groups in enumerate(folds):
        vm = np.array([gg in val_groups for gg in g])
        tm = ~vm
        if not vm.any() or not tm.any():
            continue
        if y[tm].min() == y[tm].max() or y[vm].min() == y[vm].max():
            continue
        wf, bf = fit_logreg(X[tm], y[tm], seed=f)
        p = prob_of(X[vm], wf, bf)
        oof[vm] = p
        auc = auc_score(y[vm], p)
        fold_rows.append({
            'fold': f, 'n': int(vm.sum()), 'junk': int(y[vm].sum()),
            'auc': round(auc, 3) if auc is not None else None,
        })
        print(f'fold {f}: n={int(vm.sum())} junk={int(y[vm].sum())} auc={auc}', flush=True)
    valid = ~np.isnan(oof)
    if valid.any():
        thr = best_threshold(y[valid], oof[valid])
        oof_auc, oof_acc, oof_prec, oof_rec = metrics(y[valid], oof[valid], thr)
    else:
        thr = 0.5
        oof_auc, oof_acc, oof_prec, oof_rec = None, 0.0, 0.0, 0.0

    def mean(key):
        vals = [r[key] for r in fold_rows if r.get(key) is not None]
        return round(float(np.mean(vals)), 3) if vals else None

    # Финальная модель — на всех ответах пользователя.
    w, b = fit_logreg(X, y, steps=1200, seed=42)
    np.savez(MODEL, w=w, b=np.array([b], np.float32), thr=np.array([thr], np.float32))
    report = {
        'trainedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'labels': len(labels),
        'used': n,
        'junk': njunk,
        'keep': nkeep,
        'embedModel': CLIP_NAME,
        'features': f'clip{DIM}+zeroshot{ZS_DIM}+db{DB_DIM}',
        'zeroShotPrompts': ZS_PROMPTS,
        'folds': len(fold_rows),
        'foldAuc': mean('auc'),
        'threshold': thr,
        'oofAuc': round(oof_auc, 3) if oof_auc is not None else None,
        'oofAccuracy': round(oof_acc, 3),
        'oofPrecisionJunk': round(oof_prec, 3),
        'oofRecallJunk': round(oof_rec, 3),
        'byFold': fold_rows,
    }
    with open(REPORT, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print('report', json.dumps({k2: report[k2] for k2 in ('foldAuc', 'threshold', 'oofAuc', 'oofAccuracy', 'oofPrecisionJunk', 'oofRecallJunk')}, ensure_ascii=False), flush=True)
    print('saved model', MODEL, 'in', round(time.time() - t0, 1), 's', flush=True)


def resolve_car_id(photo_id):
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    row = con.execute('SELECT car_id FROM photos WHERE id = ?', (photo_id,)).fetchone()
    con.close()
    if row is not None:
        return row['car_id']
    if os.path.exists(BAK):
        bak = sqlite3.connect(BAK)
        rr = bak.execute('SELECT car_id FROM photos WHERE id = ?', (photo_id,)).fetchone()
        bak.close()
        if rr is not None:
            return rr[0]
    return None


def car_db_features(car_id):
    """Признаки из БД на уровне машины: цвет, кузов, серия, номер, OCR-номер."""
    if not car_id:
        return np.zeros(DB_DIM, dtype=np.float32)
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    row = con.execute('SELECT color_simple, color_name, body, series, plate, plate_source FROM cars WHERE id = ?', (car_id,)).fetchone()
    con.close()
    if row is None:
        return np.zeros(DB_DIM, dtype=np.float32)
    color = row['color_simple'] or row['color_name']
    body = row['body']
    series = row['series']
    plate = row['plate']
    plate_source = row['plate_source']
    has_color = 1.0 if (color and str(color).lower() not in ('unknown', 'неизвестно', 'none', '')) else 0.0
    has_body = 1.0 if (body and str(body).lower() not in ('unknown', 'none', '')) else 0.0
    has_series = 1.0 if (series and str(series).lower() not in ('unknown', 'none', '')) else 0.0
    has_plate = 1.0 if plate else 0.0
    plate_ocr = 1.0 if plate_source == 'ocr' else 0.0
    return np.array([has_color, has_body, has_series, has_plate, plate_ocr], dtype=np.float32)


def resolve_url(photo_id):
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    row = con.execute('SELECT id, url FROM photos WHERE id = ?', (photo_id,)).fetchone()
    con.close()
    if row is not None:
        return row['url']
    if os.path.exists(BAK):
        bak = sqlite3.connect(BAK)
        rr = bak.execute('SELECT id, url FROM photos WHERE id = ?', (photo_id,)).fetchone()
        bak.close()
        if rr is not None:
            return rr[1]
    return None


def scan(scope=None):
    """Заново посчитать мусорность всех фото текущей моделью и обновить очередь.

    Модель-кандидат с высокой уверенностью (>= AUTO_DISPUTE_PROB) убирается в
    очередь, если пользователь не подтверждал это фото как нужное. Кадры,
    которые раньше поставила сама модель, но теперь она считает нормой,
    возвращаются в реестр. Ручные причины не трогаем.
    """
    t0 = time.time()
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    sql = (
        "SELECT p.id, p.url, p.car_id, p.disputed, p.disputed_reason, "
        "       c.registry_no, c.source, c.country "
        "FROM photos p LEFT JOIN cars c ON c.id = p.car_id"
    )
    params = []
    if scope == 'drive2':
        sql += " WHERE c.source = 'drive2'"
    rows = con.execute(sql, params).fetchall()
    latest_rows = latest_labels()
    latest = {r['url']: r for r in latest_rows}
    keep_urls = {r['url'] for r in latest_rows if r['label'] == 'keep' and r['photo_id'] is None}
    keep_photo_ids = {r['photo_id'] for r in latest_rows if r['label'] == 'keep' and r['photo_id'] is not None}
    cache, _ = load_emb_cache()
    missing = []
    for r in rows:
        if r['url'] in cache:
            continue
        # В ограниченном режиме (scope) не тянем удалённые фото: антибот
        # Номерограма отдаёт 403 и каждая попытка ждёт таймаут.
        if scope and not str(r['url']).startswith('/'):
            continue
        p = image_for(r['url'], r['id'])
        if p:
            missing.append((r['url'], p))
    total_m = len(missing)
    write_status(running=True, phase='embed', label=f'Расчёт признаков новых фото: 0 из {total_m}',
                 done=0, total=max(total_m, 1), percent=0)
    print(f'scan: photos={len(rows)} missing_emb={total_m}', flush=True)
    chunk = 16
    for i in range(0, total_m, chunk):
        part = missing[i:i + chunk]
        vecs = embed_paths([p for _, p in part])
        for (u, _), v in zip(part, vecs):
            if v is not None:
                cache[u] = v
        save_emb_cache(cache)
        done = min(i + len(part), total_m)
        pct = round(100 * done / max(1, total_m))
        write_status(phase='embed', label=f'Расчёт признаков новых фото: {done} из {total_m}',
                     done=done, total=max(total_m, 1), percent=pct)
        print(f'embed {done}/{total_m}', flush=True)

    if not os.path.exists(MODEL):
        raise RuntimeError('Модель ещё не обучена')
    md = np.load(MODEL)
    w, b = md['w'], float(md['b'][0])
    thr = float(md['thr'][0]) if 'thr' in md else 0.5
    total = len(rows)
    scored = []
    missing_emb = 0
    write_status(phase='score', label=f'Сканирование фото: 0 из {total}', done=0, total=total, percent=0)
    for i, r in enumerate(rows):
        v = cache.get(r['url'])
        if v is not None:
            vv = np.asarray(v, dtype=np.float32)
            zs = zeroshot(vv[None, :])[0]
            dbf = car_db_features(r['car_id'])
            x = np.concatenate([vv, zs, dbf]).astype(np.float32)[None, :]
            z = float((x @ w + b).ravel()[0])
            prob = float(1.0 / (1.0 + np.exp(-z)))
            scored.append({
                'id': r['id'], 'car_id': r['car_id'], 'registry_no': r['registry_no'],
                'source': r['source'], 'country': r['country'], 'url': r['url'],
                'prob': round(prob, 4),
            })
        else:
            missing_emb += 1
        if (i + 1) % 500 == 0 or i + 1 == total:
            pct = round(100 * (i + 1) / total)
            write_status(phase='score', label=f'Сканирование фото: {i + 1} из {total}',
                         done=i + 1, total=total, percent=pct)
    tmp = SCORES + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        for j in scored:
            f.write(json.dumps(j, ensure_ascii=False) + '\n')
    os.replace(tmp, SCORES)

    now = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    by_id = {r['id']: r for r in rows}
    added = restored = skipped_keep = candidates = 0
    for j in scored:
        r = by_id.get(j['id'])
        if r is None:
            continue
        prob = j['prob']
        if r['disputed']:
            if (r['disputed_reason'] or '').startswith('Модель') and prob < thr:
                con.execute('UPDATE photos SET disputed = 0, disputed_reason = NULL, disputed_at = NULL WHERE id = ?', (j['id'],))
                restored += 1
            elif (r['disputed_reason'] or '').startswith('Модель'):
                v = cache.get(r['url'])
                if v is not None:
                    _, cat = explain_category(np.asarray(v, dtype=np.float32))
                else:
                    cat = 'не похоже на Rekord'
                new_reason = f'Модель: похоже на мусор — {cat} (уверенность {round(prob * 100)}%)'
                if new_reason != (r['disputed_reason'] or ''):
                    con.execute('UPDATE photos SET disputed_reason = ? WHERE id = ?', (new_reason, j['id']))
        elif prob >= AUTO_DISPUTE_PROB:
            candidates += 1
            if r['id'] in keep_photo_ids or r['url'] in keep_urls:
                skipped_keep += 1
                continue
            v = cache.get(r['url'])
            if v is not None:
                _, cat = explain_category(np.asarray(v, dtype=np.float32))
            else:
                cat = 'не похоже на Rekord'
            reason = f'Модель: похоже на мусор — {cat} (уверенность {round(prob * 100)}%)'
            con.execute(
                'UPDATE photos SET disputed = 1, disputed_reason = ?, disputed_at = ? WHERE id = ?',
                (reason, now, j['id']),
            )
            added += 1
    con.commit()
    con.close()
    res = {
        'total': total,
        'scored': len(scored),
        'missing': missing_emb,
        'newEmbed': total_m,
        'threshold': round(thr, 3),
        'autoThreshold': AUTO_DISPUTE_PROB,
        'candidates': candidates,
        'added': added,
        'restored': restored,
        'skippedKeep': skipped_keep,
        'seconds': round(time.time() - t0, 1),
    }
    print('scan result', json.dumps(res, ensure_ascii=False), flush=True)
    return res


def job():
    """Обучение модели на всех ответах, затем полное сканирование фото."""
    scope = os.environ.get('JUNK_SCOPE') or None
    started = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    write_status(running=True, phase='train', label='Обучение модели на ваших ответах…',
                 done=0, total=1, percent=5, startedAt=started, scan=None, error=None)
    try:
        train()
        res = scan(scope)
        write_status(running=False, phase='done', label='Готово: модель обучена, фото просканированы',
                     done=1, total=1, percent=100, scan=res, error=None,
                     finishedAt=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
        return res
    except SystemExit as e:
        msg = str(e) or 'Обучение остановлено'
        write_status(running=False, phase='error', label='Ошибка', error=msg,
                     finishedAt=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
        print('job error:', msg, flush=True)
        raise
    except Exception as e:
        msg = f'{type(e).__name__}: {e}'
        write_status(running=False, phase='error', label='Ошибка', error=msg,
                     finishedAt=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
        print('job error:', msg, flush=True)
        raise


def predict(args):
    if not os.path.exists(MODEL):
        raise SystemExit('Модель ещё не обучена: python3 scratchpad/junklab.py train')
    d = np.load(MODEL)
    w, b = d['w'], float(d['b'][0])
    thr = float(d['thr'][0]) if 'thr' in d else 0.5
    items = []
    for a in args:
        if a.isdigit():
            url = resolve_url(int(a))
            if not url:
                print(a, 'не найдено', flush=True)
                continue
            car_id = resolve_car_id(int(a))
            items.append((a, url, image_for(url, int(a)), car_id))
        else:
            items.append((a, 'file:' + a, a, None))
    cache = embed_with_cache([(key, p) for _, key, p, _ in items])
    rows = []
    for a, key, p, car_id in items:
        v = cache.get(key)
        if v is None or not p:
            print(a, 'нет изображения', flush=True)
            continue
        vv = np.asarray(v, dtype=np.float32)
        zs = zeroshot(vv[None, :])[0]
        dbf = car_db_features(car_id)
        x = np.concatenate([vv, zs, dbf]).astype(np.float32)[None, :]
        prob = float(prob_of(x, w, b)[0])
        rows.append((a, prob))
    for a, prob in rows:
        print(f'{a}\t{prob:.3f}\t{"мусор?" if prob >= thr else "рекорд/нужное?"}\t(порог {thr:.2f})', flush=True)


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'train'
    if cmd == 'train':
        train()
    elif cmd == 'scan':
        scan(sys.argv[2] if len(sys.argv) > 2 else None)
    elif cmd == 'job':
        job()
    elif cmd == 'predict':
        predict(sys.argv[2:])
    else:
        raise SystemExit('Команды: job | train | scan | predict <id|файл> ...')
