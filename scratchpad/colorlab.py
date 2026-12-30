#!/usr/bin/env python3
"""Обучаемый классификатор цвета кузова (numpy + OpenCV, без torch).

Идея: цвет кузова — это доминирующий цвет средних пикселей кадра.
Признаки: 212-мерный дескриптор — 22 старых признака (k-means/HSV/LAB)
+ 190 новых (grabCut-маска кузова, взвешенная статистика LAB/HSV, 2D-гистограммы
цвета, нормализация белого баланса).
Модель: мультиномиальная логистическая регрессия (softmax) + kNN по косинусу.
Переобучение на правках человека — единственный способ, которым ответы
в scratchpad/reviews.json влияют на предсказания.

  python3 scratchpad/colorlab.py build            # собрать датасет из локальных фото БД
  python3 scratchpad/colorlab.py train            # обучить, сохранить модель + метрики
  python3 scratchpad/colorlab.py eval             # групповая кросс-валидация по машинам
  python3 scratchpad/colorlab.py predict <img>... # предсказать цвет файлов
"""
import os, sys, json, glob, sqlite3, random, math
import numpy as np, cv2

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, 'data/rekord.db')
DS = os.path.join(ROOT, 'scratchpad/dataset')
MODEL = os.path.join(ROOT, 'scratchpad/color_model.npz')
META = os.path.join(ROOT, 'scratchpad/color_model.json')
ALIAS = {'желтый': 'жёлтый', 'вишневый': 'красный', 'вишнёвый': 'красный', 'антрацит': 'чёрный',
         'темно-синий': 'синий', 'тёмно-синий': 'синий', 'серебро': 'серебристый', 'золотой': 'жёлтый',
         'черный': 'чёрный', 'зеленый': 'зелёный', 'тёмно-зелёный': 'зелёный', 'темно-зеленый': 'зелёный',
         'тёмно-серый': 'серый', 'темно-серый': 'серый', 'светло-серый': 'серый', 'серо-зелёный': 'серый',
         'стальной': 'серебристый', 'тёмно-красный': 'красный', 'темно-красный': 'красный',
         'бежевый металлик': 'бежевый', 'серебристый металлик': 'серебристый'}

def norm(c):
    c = (c or '').strip().lower()
    return ALIAS.get(c, c)

# ---------- признаки ----------
def trim_letterbox(img):
    """Убирает однотонные поля вокруг картинки (скриншот браузера, белые рамки)."""
    h, w = img.shape[:2]
    if h < 20 or w < 20:
        return img
    bg = np.median(np.concatenate([img[0, :, :], img[-1, :, :], img[:, 0, :], img[:, -1, :]]), axis=0)
    diff = np.abs(img.astype(np.int16) - bg.astype(np.int16)).sum(2)
    rows = np.where((diff > 24).mean(1) > 0.25)[0]
    cols = np.where((diff > 24).mean(0) > 0.25)[0]
    if len(rows) < 10 or len(cols) < 10:
        return img
    y0, y1, x0, x1 = rows[0], rows[-1] + 1, cols[0], cols[-1] + 1
    if (y1 - y0) < 0.25 * h or (x1 - x0) < 0.25 * w:
        return img
    return img[y0:y1, x0:x1]

BODY = os.environ.get('COLOR_BODY', '1') != '0'

def body_mask(img):
    """Грубая маска кузова: grabCut от центрального прямоугольника.

    Возвращает bool-маску (True = пиксели машины). Если объект не выделился
    или занял почти весь кадр, маска не отсекает ничего.
    """
    h, w = img.shape[:2]
    if h < 20 or w < 20:
        return np.ones((h, w), bool)
    sc = 160.0 / max(w, 1)                   # grabCut гоняем на мелкой копии — в 4 раза быстрее
    small = cv2.resize(img, (int(w * sc), int(h * sc)), interpolation=cv2.INTER_AREA) if sc < 1 else img
    sh, sw = small.shape[:2]
    rect = (max(1, int(0.08 * sw)), max(1, int(0.12 * sh)),
            int(0.84 * sw), int(0.72 * sh))
    m = np.zeros((sh, sw), np.uint8)
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    try:
        cv2.grabCut(small, m, rect, bgd, fgd, 2, cv2.GC_INIT_WITH_RECT)
        mask = np.isin(m, [cv2.GC_FGD, cv2.GC_PR_FGD])
    except cv2.error:
        return np.ones((h, w), bool)
    if mask.mean() < 0.04 or mask.mean() > 0.85:
        return np.ones((h, w), bool)
    if small.shape[:2] != (h, w):
        mask = cv2.resize(mask.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST).astype(bool)
    return mask

def featurize_legacy_img(img):
    """22-мерный вектор: 3 главных k-means кластера цвета + доли и насыщенность.

    Представление то же, на котором работает правило scripts/recognize-color.py,
    но отображение «цвет → название» не зашито в палитру, а выучивается на разметке.
    """
    img = trim_letterbox(img)
    h, w = img.shape[:2]
    sc = 240.0 / max(w, 1)
    if sc < 1:
        img = cv2.resize(img, (int(w * sc), int(h * sc)), interpolation=cv2.INTER_AREA)
    h, w = img.shape[:2]
    y0, y1, x0, x1 = int(0.10 * h), int(0.90 * h), int(0.06 * w), int(0.94 * w)
    reg = img[y0:y1, x0:x1]
    if reg.size == 0:
        reg = img
        y0, y1, x0, x1 = 0, h, 0, w
    bm = body_mask(img)[y0:y1, x0:x1] if BODY else np.ones(reg.shape[:2], bool)
    hsv = cv2.cvtColor(reg, cv2.COLOR_BGR2HSV)
    H, S, V = hsv[:, :, 0].astype(np.int32), hsv[:, :, 1].astype(np.int32), hsv[:, :, 2].astype(np.int32)
    veg = (H >= 35) & (H <= 88) & (S > 105)            # трава и листва
    sky = (H >= 88) & (H <= 132) & (V > 140)          # небо
    mask = bm & ~veg & ~sky & (V > 40) & ~((V > 248) & (S < 25))
    if mask.sum() < 200:                     # маска съела кадр — вернёмся к простым условиям
        mask = ~veg & ~sky & (V > 40) & ~((V > 248) & (S < 25))
    if mask.sum() < 200:
        mask = np.ones_like(mask, bool)
    pix = reg[mask].reshape(-1, 3).astype(np.float32)
    total = max(len(pix), 1)
    k = 4
    try:
        crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 12, 1.0)
        _, lab, centers = cv2.kmeans(pix, k, None, crit, 2, cv2.KMEANS_PP_CENTERS)
        lab = lab.flatten()
    except Exception:
        return None
    cnt = np.bincount(lab, minlength=k).astype(float)
    order = np.argsort(-cnt)
    hsv_pix = cv2.cvtColor(centers.reshape(-1, 1, 3).astype(np.uint8), cv2.COLOR_BGR2HSV).reshape(-1, 3)
    feats = []
    for i in order[:3]:
        feats += list(centers[i] / 255.0) + [cnt[i] / total]
    top = order[0]
    top_h = hsv_pix[top][0] * 2.0 * math.pi / 180.0
    feats += [cnt[top] / total,
              float(hsv_pix[order[0]][1]) / 255.0,
              float(hsv_pix[order[0]][2]) / 255.0,
              math.sin(top_h), math.cos(top_h),
              float((hsv_pix[:, 1] < 45).mean())]
    # LAB means of all body pixels
    lab_pix = cv2.cvtColor(pix.reshape(-1,1,3).astype(np.uint8), cv2.COLOR_BGR2LAB).reshape(-1,3)
    feats += [float(lab_pix[:,1].mean())/255.0, float(lab_pix[:,2].mean())/255.0,
              float(lab_pix[:,1].std())/255.0, float(lab_pix[:,2].std())/255.0]
    return np.array(feats, np.float32)

def featurize_legacy(path):
    img = cv2.imread(path)
    if img is None:
        return None
    return featurize_legacy_img(img)


# ---------- новые признаки цвета кузова ----------
FEATURE_LEGACY_DIM = 22
FEATURE_PROTO_DIM = 190
FEATURE_DIM = FEATURE_LEGACY_DIM + FEATURE_PROTO_DIM


def featurize_v2_img(img):
    """190-мерный дескриптор кузова: маска grabCut + LAB/HSV-статистика и
    гистограммы цвета, в исходном и в нормализованном по белому балансу виде.
    Кузов выделяется маской, зелень/небо/тёмные пиксели отбрасываются; центр
    кадра получает больший вес, чем периферия.
    """
    img = trim_letterbox(img)
    h, w = img.shape[:2]
    if h < 20 or w < 20:
        return None
    sc = min(1.0, 180.0 / max(h, w))
    small = cv2.resize(img, (int(w * sc), int(h * sc)), interpolation=cv2.INTER_AREA) if sc < 1 else img
    sh, sw = small.shape[:2]
    rect = (max(1, int(0.10 * sw)), max(1, int(0.16 * sh)),
            int(0.80 * sw), int(0.68 * sh))
    m = np.zeros((sh, sw), np.uint8)
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    try:
        cv2.grabCut(small, m, rect, bgd, fgd, 2, cv2.GC_INIT_WITH_RECT)
        gm = np.isin(m, [cv2.GC_FGD, cv2.GC_PR_FGD])
    except Exception:
        gm = np.ones((sh, sw), bool)
    yy, xx = np.mgrid[0:sh, 0:sw]
    cy, cx = sh * 0.52, sw * 0.5
    ell = (((xx - cx) / (sw * 0.42)) ** 2 + ((yy - cy) / (sh * 0.40)) ** 2) <= 1.0
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    H = hsv[:, :, 0].astype(np.int32)
    S = hsv[:, :, 1].astype(np.int32)
    V = hsv[:, :, 2].astype(np.int32)
    veg = (H >= 35) & (H <= 88) & (S > 80)
    sky = (H >= 85) & (H <= 135) & (V > 130) & (S > 25)
    dark = V < 35
    mask = gm & ~veg & ~sky & ~dark
    if mask.sum() < 100 or mask.mean() > 0.9:
        mask = ~veg & ~sky & ~dark
    if mask.sum() < 100:
        mask = ell
    wts = np.where(ell, 1.0, 0.55).astype(np.float32)
    if wts[mask].sum() < 1.0:
        wts = np.ones_like(wts)
    lab = cv2.cvtColor(small, cv2.COLOR_BGR2LAB).astype(np.float32)
    f1 = _color_stats_v2_weighted(hsv, lab, mask, wts)
    if f1 is None:
        return None
    sel = (S < 40) & (V > 60)
    if sel.sum() > 50:
        means = small[sel].reshape(-1, 3).astype(np.float32).mean(0)
        g = means.mean()
        wb = small.astype(np.float32) * np.clip(g / np.maximum(means, 1), 0.75, 1.35)
        wb = np.clip(wb, 0, 255).astype(np.uint8)
        hsv2 = cv2.cvtColor(wb, cv2.COLOR_BGR2HSV)
        lab2 = cv2.cvtColor(wb, cv2.COLOR_BGR2LAB).astype(np.float32)
        f2 = _color_stats_v2_weighted(hsv2, lab2, mask, wts)
    else:
        f2 = f1
    if f2 is None:
        f2 = f1
    return np.concatenate([f1, f2]).astype(np.float32)


def _color_stats_v2_weighted(hsv, lab, mask, wts):
    """Взвешенная версия статистики цвета (вес пикселя — близость к центру)."""
    if mask.sum() < 80:
        return None
    L = lab[:, :, 0] / 255.0
    A = (lab[:, :, 1] - 128.0) / 128.0
    B = (lab[:, :, 2] - 128.0) / 128.0
    H = hsv[:, :, 0].astype(np.float32)
    S = hsv[:, :, 1].astype(np.float32) / 255.0
    V = hsv[:, :, 2].astype(np.float32) / 255.0
    w = wts[mask].astype(np.float64) + 1e-6
    out = []
    for arr in (L, A, B, S, V):
        v = arr[mask].astype(np.float64)
        mu = float(np.average(v, weights=w))
        sd = float(np.sqrt(np.average((v - mu) ** 2, weights=w) + 1e-6))
        out += [mu, sd]
        for q in (10, 25, 50, 75, 90):
            out.append(float(np.percentile(v, q)))
    ab = np.stack([A[mask], B[mask]], 1).astype(np.float64)
    hh, _, _ = np.histogram2d(ab[:, 0], ab[:, 1], bins=6,
                              range=[[-0.5, 0.5], [-0.5, 0.5]], weights=w)
    out += list((hh / max(hh.sum(), 1e-9)).ravel())
    sat = S[mask] > 0.18
    if sat.sum() > 20:
        hh = np.histogram(H[mask][sat], bins=12, range=(0, 180),
                          weights=(w[sat] * S[mask][sat] * V[mask][sat]))[0]
        out += list(hh / (hh.sum() + 1e-9))
    else:
        out += [0.0] * 12
    low = ~sat
    if low.sum() > 20:
        hh = np.histogram(V[mask][low], bins=8, range=(0, 1), weights=w[low])[0]
        out += list(hh / (hh.sum() + 1e-9))
    else:
        out += [0.0] * 8
    sw = float(w.sum())
    out += [float((w[sat]).sum() / sw), float((w[S[mask] > 0.35]).sum() / sw),
            float((w[V[mask] < 0.25]).sum() / sw), float((w[V[mask] > 0.8]).sum() / sw)]
    return np.array(out, np.float32)


def featurize_img(img):
    """212 признаков цвета: 22 старых + 190 новых (маска кузова, гистограммы, баланс белого)."""
    a = featurize_legacy_img(img)
    b = featurize_v2_img(img)
    if a is None or b is None:
        return None
    return np.concatenate([np.asarray(a, np.float32), np.asarray(b, np.float32)]).astype(np.float32)


def featurize(path):
    img = cv2.imread(path)
    if img is None:
        return None
    return featurize_img(img)

# ---------- датасет ----------
def build():
    """Собирает X,y,groups из локальных фото (public/images) и dataset/*/ (скачанные браузером)."""
    os.makedirs(os.path.join(DS, 'gold'), exist_ok=True)
    conn = sqlite3.connect(DB)
    X, y, g, src = [], [], [], []
    seen = set()
    for cid, color, source, url in conn.execute(
            "SELECT c.id, c.color_simple, c.color_source, p.url FROM cars c JOIN photos p ON p.car_id=c.id "
            "WHERE p.url LIKE '/images/%' AND COALESCE(c.color_simple,'')<>'' "
            "AND (c.color_source IS NULL OR c.color_source IN ('manual','human')) "
            "ORDER BY c.id, p.position"):
        path = os.path.join(ROOT, 'public' + url)
        col = norm(color)
        if not os.path.exists(path) or not col:
            continue
        key = (cid, path)
        if key in seen:
            continue
        seen.add(key)
        f = featurize(path)
        if f is None:
            continue
        X.append(f); y.append(col); g.append(cid); src.append('local:' + (source or '?'))
    # gold: фото, скачанные для машин, проверенных человеком
    lab_path = os.path.join(DS, 'gold_labels.json')
    gold = json.load(open(lab_path)) if os.path.exists(lab_path) else {}
    for cid, col in gold.items():
        for p in sorted(glob.glob(os.path.join(DS, 'gold', cid + '_*'))):
            f = featurize(p)
            if f is None:
                continue
            X.append(f); y.append(norm(col)); g.append(cid); src.append('gold')
    if not X:
        print('датасет пуст'); return
    np.savez_compressed(os.path.join(DS, 'data.npz'),
                        X=np.array(X, np.float32), y=np.array(y),
                        g=np.array(g), src=np.array(src))
    from collections import Counter
    print(f'примеров: {len(X)}, машин: {len(set(g))}, классов: {len(set(y))}')
    print('  по источникам:', dict(Counter(src)))

# ---------- модель ----------
def standardize(X, mu=None, sd=None):
    if mu is None:
        mu, sd = X.mean(0), X.std(0) + 1e-6
    return (X - mu) / sd, mu, sd

def fit_softmax(X, y, classes, epochs=400, lr=0.35, l2=1e-3, seed=0):
    rng = np.random.default_rng(seed)
    n, d = X.shape
    k = len(classes)
    Y = np.zeros((n, k))
    idx = {c: i for i, c in enumerate(classes)}
    for i, t in enumerate(y):
        Y[i, idx[t]] = 1
    W = np.zeros((d, k)); b = np.zeros(k)
    for _ in range(epochs):
        z = X @ W + b
        z -= z.max(1, keepdims=True)
        p = np.exp(z); p /= p.sum(1, keepdims=True)
        gW = X.T @ (p - Y) / n + l2 * W
        gb = (p - Y).mean(0)
        W -= lr * gW; b -= lr * gb
    return W, b

def knn_predict(Xtr, ytr, Xte, k=7):
    Xn = Xtr / (np.linalg.norm(Xtr, axis=1, keepdims=True) + 1e-9)
    Q = Xte / (np.linalg.norm(Xte, axis=1, keepdims=True) + 1e-9)
    sim = Q @ Xn.T
    out = []
    for row in sim:
        top = np.argsort(-row)[:k]
        w = {}
        for j in top:
            w[ytr[j]] = w.get(ytr[j], 0) + row[j]
        out.append(max(w, key=w.get))
    return np.array(out)

def knn_proba(Xtr, ytr, Xte, classes, k=7):
    Xn = Xtr / (np.linalg.norm(Xtr, axis=1, keepdims=True) + 1e-9)
    Q = Xte / (np.linalg.norm(Xte, axis=1, keepdims=True) + 1e-9)
    sim = Q @ Xn.T
    idxc = {c: i for i, c in enumerate(classes)}
    out = np.zeros((Xte.shape[0], len(classes)))
    for qi in range(Xte.shape[0]):
        row = sim[qi]
        top = np.argsort(-row)[:k]
        w = np.zeros(len(classes))
        for j in top:
            lbl = ytr[j]
            if lbl in idxc:
                w[idxc[lbl]] += float(row[j])
        s = w.sum()
        out[qi] = w / s if s > 0 else 1.0 / len(classes)
    return out

def predict_proba(model, X):
    Z, mu, sd = standardize(X.astype(np.float32), model['mu'], model['sd'])
    z = Z @ model['W'] + model['b']
    z -= z.max(1, keepdims=True)
    p = np.exp(z); p /= p.sum(1, keepdims=True)
    classes = list(model['classes'])
    if 'Xtr' in model:
        try:
            Xtr = model['Xtr']; ytr = list(model['ytr'])
            kpr = knn_proba(Xtr, ytr, Z, classes, k=7)
            p = 0.7 * p + 0.3 * kpr
            p = p / p.sum(1, keepdims=True)
        except Exception:
            pass
    return p, np.array(classes)

def train():
    d = np.load(os.path.join(DS, 'data.npz'), allow_pickle=True)
    X, y, g, src = d['X'], d['y'], d['g'], d['src']
    keep = np.array([norm(c) for c in y]) != ''
    X, y, g, src = X[keep], np.array([norm(c) for c in y])[keep], g[keep], src[keep]
    from collections import Counter
    cnt = Counter(y)
    classes = sorted([c for c, n in cnt.items() if n >= 3])
    mask = np.array([c in classes for c in y])
    X, y, g, src = X[mask], y[mask], g[mask], src[mask]
    Z, mu, sd = standardize(X)
    W, b = fit_softmax(Z, list(y), classes)
    model = {'W': W, 'b': b, 'mu': mu, 'sd': sd, 'classes': np.array(classes),
             'Xtr': Z.astype(np.float32), 'ytr': np.array(y)}
    np.savez(MODEL, **model)
    # обучение на всех данных — метрика только для контроля, не для отчёта
    p, cl = predict_proba({'W': W, 'b': b, 'mu': mu, 'sd': sd, 'classes': np.array(classes)}, X)
    acc = (cl[p.argmax(1)] == y).mean()
    meta = {'examples': int(len(y)), 'cars': int(len(set(g))), 'classes': classes,
            'train_acc_in_sample': round(float(acc), 3), 'features': int(X.shape[1]),
            'model': 'softmax + kNN(cosine,7) + LAB features', 'trained_at': __import__('time').strftime('%Y-%m-%dT%H:%M:%SZ', __import__('time').gmtime())}
    json.dump(meta, open(META, 'w'), ensure_ascii=False, indent=1)
    print(f'обучено: {len(y)} фото, {len(set(g))} машин, классов {len(classes)}')
    print('  in-sample acc (не показатель):', round(float(acc), 3))
    print('  модель:', MODEL)

def eval_cv(folds=5):
    d = np.load(os.path.join(DS, 'data.npz'), allow_pickle=True)
    X, y, g = d['X'], np.array([norm(c) for c in d['y']]), d['g']
    cars = sorted(set(g))
    rng = random.Random(42); rng.shuffle(cars)
    fold_of = {c: i % folds for i, c in enumerate(cars)}
    fid = np.array([fold_of[c] for c in g])
    res = {'models': {}, 'gold': None}
    for name in ('softmax', 'knn'):
        correct = total = 0
        conf = {}
        for f in range(folds):
            tr, te = fid != f, fid == f
            if te.sum() == 0:
                continue
            if name == 'softmax':
                classes = sorted(set(y[tr]))
                Ztr, mu, sd = standardize(X[tr])
                W, b = fit_softmax(Ztr, list(y[tr]), classes)
                Zte, _, _ = standardize(X[te], mu, sd)
                z = Zte @ W + b
                pred = np.array(classes)[z.argmax(1)]
            else:
                pred = knn_predict(X[tr], list(y[tr]), X[te])
            for t, p_ in zip(y[te], pred):
                total += 1; correct += int(t == p_)
                conf[(t, p_)] = conf.get((t, p_), 0) + 1
        res['models'][name] = {'acc': round(correct / max(total, 1), 3), 'n': total}
        if name == 'softmax':
            errs = sorted(((v, k) for k, v in conf.items() if k[0] != k[1]), reverse=True)[:8]
            res['models']['softmax']['top_errors'] = [{'true': a, 'pred': b, 'n': n} for n, (a, b) in errs]
    # отдельно: золотые (человеческие) примеры, если есть
    gold_mask = d['src'] == 'gold'
    if gold_mask.sum():
        tr = ~gold_mask
        classes = sorted(set(y[tr]))
        Ztr, mu, sd = standardize(X[tr])
        W, b = fit_softmax(Ztr, list(y[tr]), classes)
        Zg, _, _ = standardize(X[gold_mask], mu, sd)
        z = Zg @ W + b
        pred = np.array(classes)[z.argmax(1)]
        truth = y[gold_mask]
        res['gold'] = {'n': int(gold_mask.sum()), 'acc': round(float((pred == truth).mean()), 3),
                       'detail': [{'true': t, 'pred': p_} for t, p_ in zip(truth, pred)]}
    json.dump(res, open(os.path.join(DS, 'eval.json'), 'w'), ensure_ascii=False, indent=1)
    print(json.dumps(res, ensure_ascii=False, indent=1))

def predict(paths):
    m = np.load(MODEL, allow_pickle=True)
    model = {'W': m['W'], 'b': m['b'], 'mu': m['mu'], 'sd': m['sd'], 'classes': m['classes']}
    if 'Xtr' in m.files:
        model['Xtr'] = m['Xtr']; model['ytr'] = m['ytr']
    for p in paths:
        f = featurize(p)
        if f is None:
            print(p, 'не читается'); continue
        prob, cl = predict_proba(model, f[None, :])
        order = np.argsort(-prob[0])[:3]
        conf = float(prob[0][order[0]]); top2 = float(prob[0][order[1]]) if len(order)>1 else 0.0
        margin = conf - top2
        name = str(cl[order[0]])
        if conf < 0.25 or margin < 0.06:
            name = 'неизвестно'
        print(os.path.basename(p), '→', name, f'(conf {conf:.2f}, margin {margin:.2f})')

if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'train'
    {'build': build, 'train': train, 'eval': lambda: eval_cv(5),
     'predict': lambda: predict(sys.argv[2:])}[cmd]()
