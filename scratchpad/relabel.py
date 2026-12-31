#!/usr/bin/env python3
"""Переобучение и распознавание свойств машин по всей базе.

Правила:
  * ручные метки (color_source/body_source/series_source/plate_source =
    manual|human, photos.attr_source='human', photo_labels keep/junk) —
    НИКОГДА не перезаписываются;
  * ручные метки — эталон при обучении (вес 5-10), остальные источники — с
    меньшим весом;
  * пишем в БД только уверенные предсказания; неуверенные попадают в отчёты
    для страниц проверки (recolor-report.json, body-report.json,
    series-report.json, photo-attr-report.json, junk-scores.jsonl).

Команды:
  python3 scratchpad/relabel.py photoattr [--recognize-only]
  python3 scratchpad/relabel.py color     [--recognize-only]
  python3 scratchpad/relabel.py body      [--recognize-only]
  python3 scratchpad/relabel.py series    [--recognize-only]
  python3 scratchpad/relabel.py junk      [--recognize-only]
  python3 scratchpad/relabel.py all
Каждая команда пишет ход работы в data/relabel-<cmd>.log.
"""
import os, sys, json, time, sqlite3, hashlib, urllib.request, random, math, re
# Ограничиваем потоки, чтобы тяжёлые прогоны не съедали память облака.
for _k in ('OMP_NUM_THREADS', 'MKL_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'NUMEXPR_NUM_THREADS'):
    os.environ.setdefault(_k, '2')
from collections import defaultdict, Counter
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scratchpad'))
def _resolve_dir(env_name, default_rel):
    v = os.environ.get(env_name)
    if v:
        return v if os.path.isabs(v) else os.path.join(ROOT, v)
    return os.path.join(ROOT, default_rel)
DATA_DIR = _resolve_dir('REKORD_DATA_DIR', 'data')
os.makedirs(DATA_DIR, exist_ok=True)
def _resolve_db():
    v = os.environ.get('REKORD_DB_PATH')
    if v:
        return v if os.path.isabs(v) else os.path.join(ROOT, v)
    return os.path.join(DATA_DIR, 'rekord-working.db')
DB = _resolve_db()
PRODUCTION_DB = os.path.join(ROOT, 'data', 'rekord.db')
# Защита от случайной записи в production-БД.
if os.path.realpath(DB) == os.path.realpath(PRODUCTION_DB) and os.environ.get('REKORD_ALLOW_WRITES') != '1':
    raise SystemExit('ОТКАЗ: relabel.py не должен писать в production data/rekord.db. '
                    'Установите REKORD_DB_PATH=data/rekord-working.db (или REKORD_ALLOW_WRITES=1).')
RES = os.environ.get('REKORD_RESNET_CACHE') or os.path.join(DATA_DIR, 'rekord-resnet.npz')
IMGCACHE = os.environ.get('REKORD_IMG_CACHE') or os.path.join(DATA_DIR, 'img-cache')
COLOR_CACHE = os.environ.get('REKORD_COLOR_CACHE') or os.path.join(DATA_DIR, 'color-feats.npz')
# Совместимость: старый код использует DATA.
DATA = DATA_DIR
CACHE_DIR = os.environ.get('REKORD_CACHE_DIR') or os.path.join(DATA_DIR, 'cache')
os.makedirs(IMGCACHE, exist_ok=True)
os.makedirs(CACHE_DIR, exist_ok=True)
HUMAN_SRC = ('manual', 'human')
TRUSTED_PLATE = ('manual', 'human', 'platesmania')

ANGLE_LABELS = ['front', 'front34', 'side', 'rear34', 'rear', 'top', 'detail', 'interior', 'trunk', 'multi', 'engine']
TYPE_LABELS = ['exterior', 'interior', 'engine', 'part', 'document', 'repair', 'plate', 'wheel']
EXTERIOR_ANGLES = ('front', 'front34', 'side', 'rear34', 'rear', 'top', 'multi', 'trunk')



def _msk_clock():
    return time.strftime('%H:%M:%S', time.gmtime(time.time() + 3 * 3600))

def log(cmd, msg):
    line = f'[{_msk_clock()}] {msg}'
    print(line, flush=True)
    try:
        with open(os.path.join(DATA, f'relabel-{cmd}.log'), 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except Exception:
        pass
    try:
        with open(os.path.join(DATA, f'relabel-{cmd}.status.json'), 'w', encoding='utf-8') as f:
            json.dump({'cmd': cmd, 'message': msg, 'at': time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(time.time() + 3 * 3600)) + '+03:00'}, f, ensure_ascii=False)
    except Exception:
        pass


def ts():
    return time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(time.time() + 3 * 3600)) + '+03:00'

def write_diagnostics(cmd=None):
    """Диагностический отчёт с абсолютными путями используемых файлов/БД."""
    try:
        import json as _j
        paths = {
            'cmd': cmd,
            'ROOT': os.path.abspath(ROOT),
            'DATA_DIR': os.path.abspath(DATA_DIR),
            'DB': os.path.abspath(DB),
            'PRODUCTION_DB': os.path.abspath(PRODUCTION_DB),
            'IMGCACHE': os.path.abspath(IMGCACHE) if os.path.isabs(IMGCACHE) else IMGCACHE,
            'COLOR_CACHE': os.path.abspath(COLOR_CACHE) if os.path.isabs(COLOR_CACHE) else COLOR_CACHE,
            'RES': os.path.abspath(RES) if os.path.isabs(RES) else RES,
            'junk_model': os.path.abspath(os.path.join(DATA_DIR, 'junk-model-clip.npz')),
            'junk_model_meta': os.path.abspath(os.path.join(DATA_DIR, 'junk-model.json')),
            'clip_emb': os.path.abspath(os.path.join(DATA_DIR, 'junk-emb.npz')),
            'photo_labels_table': 'photo_labels (в выбранной БД)',
        }
        out = os.path.join(DATA_DIR, 'path-diagnostics.json')
        with open(out, 'w', encoding='utf-8') as f:
            _j.dump({'generatedAt': ts(), 'paths': paths}, f, ensure_ascii=False, indent=1)
        print('PATHS:', _j.dumps(paths, ensure_ascii=False))
    except Exception as e:
        print('diag error:', e)


def norm_color(c):
    c = (c or '').strip().lower()
    alias = {'желтый': 'жёлтый', 'вишневый': 'красный', 'вишнёвый': 'красный', 'антрацит': 'чёрный',
             'темно-синий': 'синий', 'тёмно-синий': 'синий', 'серебро': 'серебристый', 'золотой': 'золотой',
             'черный': 'чёрный', 'зеленый': 'зелёный', 'тёмно-зелёный': 'зелёный', 'темно-зеленый': 'зелёный',
             'тёмно-серый': 'серый', 'темно-серый': 'серый', 'светло-серый': 'серый', 'серо-зелёный': 'серый',
             'стальной': 'серебристый', 'тёмно-красный': 'красный', 'темно-красный': 'красный',
             'бежевый металлик': 'бежевый', 'серебристый металлик': 'серебристый'}
    return alias.get(c, c)


def cache_path(url):
    return os.path.join(IMGCACHE, hashlib.md5(url.encode()).hexdigest() + '.jpg')


def image_path(url, allow_download=True):
    if url.startswith('/images/'):
        p = os.path.join(ROOT, 'public', url.lstrip('/'))
        if os.path.exists(p) and os.path.getsize(p) > 0:
            return p
        return None
    p = cache_path(url)
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return p
    if not allow_download:
        return None
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=20) as r:
            data = r.read()
        if data and len(data) > 500:
            os.makedirs(IMGCACHE, exist_ok=True)
            with open(p, 'wb') as f:
                f.write(data)
            return p
    except Exception:
        return None
    return None


def load_npz_dict(path, key_url='urls', key_emb='E'):
    if not os.path.exists(path):
        return {}
    d = np.load(path, allow_pickle=False)
    urls = [str(u) for u in d[key_url].tolist()]
    E = d[key_emb]
    return {u: E[i] for i, u in enumerate(urls)}


def load_resnet():
    return load_npz_dict(RES)


def load_clip():
    return load_npz_dict(os.path.join(DATA, 'junk-emb.npz'))


def norm_rows(M):
    M = np.asarray(M, dtype=np.float32)
    return M / (np.linalg.norm(M, axis=-1, keepdims=True) + 1e-9)


def photo_rows(con, where=''):
    return [dict(r) for r in con.execute(
        'SELECT p.id, p.car_id, p.url, p.kind, p.caption, p.angle, p.angle_conf, p.photo_type, p.photo_type_conf, '
        'p.attr_source, p.disputed, p.disputed_reason, p.disputed_at, p.position, c.registry_no, c.body, c.body_source, c.series, '
        'c.series_source, c.year, c.year_confidence, c.color_simple, c.color_source, c.plate, '
        'c.plate_source, c.source, c.country, c.notes, c.doors '
        'FROM photos p JOIN cars c ON c.id = p.car_id ' + (where or '') + ' AND COALESCE(p.hidden,0)=0 ORDER BY p.car_id, p.position, p.id')]


def clip_unit(v):
    """L2-нормированный CLIP-эмбеддинг (float32)."""
    v = np.asarray(v, np.float32)
    n = float(np.linalg.norm(v))
    return v / n if n > 1e-9 else v


def load_text():
    """Текстовые подсказки CLIP из data/clip-text.npz (см. clip_text.py)."""
    try:
        sys.path.insert(0, os.path.join(ROOT, 'scratchpad'))
        import clip_text
        return clip_text.load()
    except Exception:
        return {}


def zs_for(vn, T, tcls, order):
    """Вектор сходства фото с текстами классов в порядке order."""
    idx = [tcls.index(c) for c in order if c in tcls]
    return (vn @ T[idx].T).astype(np.float32)


def aux_body(r):
    """Помощь серии и года для кузова: E2, год, низкая уверенность года."""
    yr = float(r.get('year') or 1980)
    return np.array([1.0 if r.get('series') == 'E2' else 0.0,
                     (yr - 1980.0) / 5.0,
                     1.0 if (r.get('year_confidence') or 'high') == 'low' else 0.0], np.float32)


def series_from_notes(notes):
    """Явное указание серии (E1/E2) в заметках (сегмент 'Авто по профилю')."""
    n = notes or ''
    m = re.search(r'Авто по профилю:[^.]{0,120}', n, re.I)
    seg = m.group(0) if m else ''
    toks = re.findall(r'[eе]\s*([12])', seg, re.I)
    return {'E' + x for x in toks}


def aux_series(r):
    """Помощь года и кузова для серии: год, уверенность, тип кузова, заметки."""
    yr = float(r.get('year') or 1980)
    body = str(r.get('body') or '')
    ns = series_from_notes(r.get('notes'))
    note_e2 = 1.0 if ns == {'E2'} else (0.0 if ns == {'E1'} else 0.5)
    note_known = 1.0 if len(ns) == 1 else 0.0
    return np.array([(yr - 1980.0) / 5.0,
                     1.0 if (r.get('year_confidence') or 'high') == 'low' else 0.0,
                     1.0 if body == 'sedan2' else 0.0,
                     1.0 if body == 'caravan3' else 0.0,
                     1.0 if body.startswith('caravan') else 0.0,
                     1.0 if (r.get('body_source') in HUMAN_SRC) else 0.0,
                     note_e2,
                     note_known], np.float32)


def knn_proba_labels(Xtr, ytr_labels, Xte, classes, k=7):
    """kNN по косинусу: вероятности классов по k ближайшим примерам."""
    if len(ytr_labels) == 0:
        return np.full((Xte.shape[0], len(classes)), 1.0 / len(classes), np.float32)
    Xn = Xtr / (np.linalg.norm(Xtr, axis=1, keepdims=True) + 1e-9)
    Q = Xte / (np.linalg.norm(Xte, axis=1, keepdims=True) + 1e-9)
    sim = Q @ Xn.T
    idxc = {c: i for i, c in enumerate(classes)}
    out = np.zeros((Xte.shape[0], len(classes)), np.float32)
    for qi in range(Xte.shape[0]):
        row = sim[qi]
        top = np.argsort(-row)[:k]
        w = np.zeros(len(classes), np.float32)
        for j in top:
            lbl = ytr_labels[j]
            if lbl in idxc:
                w[idxc[lbl]] += max(float(row[j]), 0.0)
        s = w.sum()
        out[qi] = w / s if s > 0 else 1.0 / len(classes)
    return out


def _fit_calibration(pairs):
    """Изотоническая калибровка уверенности по парам (raw_conf, correct)."""
    if len(pairs) < 20:
        return [0.0, 0.5, 1.0], [0.0, 0.5, 1.0]
    pairs = sorted(pairs, key=lambda p: p[0])
    nb = max(3, min(12, len(pairs) // 30))
    xs, ys, ws = [], [], []
    for bi in range(nb):
        chunk = pairs[bi * len(pairs) // nb:(bi + 1) * len(pairs) // nb]
        if not chunk:
            continue
        xs.append(float(np.mean([p[0] for p in chunk])))
        ys.append(float(np.mean([1.0 if p[1] else 0.0 for p in chunk])))
        ws.append(float(len(chunk)))
    # PAVA — монотонная неубывающая калибровка
    i = 0
    while i < len(ys) - 1:
        if ys[i] > ys[i + 1]:
            tw = ws[i] + ws[i + 1]
            ny = (ys[i] * ws[i] + ys[i + 1] * ws[i + 1]) / tw
            nx = (xs[i] * ws[i] + xs[i + 1] * ws[i + 1]) / tw
            ys[i:i + 2] = [ny]; xs[i:i + 2] = [nx]; ws[i:i + 2] = [tw]
            if i > 0:
                i -= 1
        else:
            i += 1
    gx = [0.0] + xs + [1.0]
    gy = [0.0] + [min(max(y, 0.0), 1.0) for y in ys] + [1.0]
    # убираем неубывающие дубли по x и обеспечиваем монотонность по y
    ox, oy = [], []
    last_y = 0.0
    for x, y in zip(gx, gy):
        y = max(y, last_y)
        if ox and x <= ox[-1] + 1e-6:
            oy[-1] = max(oy[-1], y)
        else:
            ox.append(float(x)); oy.append(float(y))
        last_y = oy[-1]
    return [round(x, 4) for x in ox], [round(y, 4) for y in oy]


def calibrate_conf(value, calib_x, calib_y):
    if not calib_x or not calib_y:
        return float(value)
    return float(np.interp(float(value), np.array(calib_x), np.array(calib_y)))


def car_level_eval(blocks, y, g, w, classes, folds=5, balance=0.2, l2=0.05, epochs=400,
                   block_weights=None, blend=0.0, calib=False):
    """Проверка по машинам: усредняем вероятности фото одной машины."""
    ids = sorted(set(g.tolist()))
    random.Random(42).shuffle(ids)
    fold = {c: i % folds for i, c in enumerate(ids)}
    fid = np.array([fold[c] for c in g])
    agg = defaultdict(list)
    for f in range(folds):
        tr = fid != f; te = ~tr
        if te.sum() == 0 or tr.sum() == 0:
            continue
        Z, mu, sd = prep_blocks(blocks, tr, block_weights)
        W, b = softmax_fit(Z[tr], y[tr], classes, w=w[tr], balance=balance, l2=l2, epochs=epochs)
        p = proba(W, b, 0.0, 1.0, Z[te])
        if blend > 0:
            kp = knn_proba_labels(Z[tr], y[tr], Z[te], classes, k=7)
            p = (1.0 - blend) * p + blend * kp
        for gi, pr in zip(g[te], p):
            agg[gi].append(pr)
    car_y = {}
    car_h = set()
    for yy, gg, ww in zip(y, g, w):
        car_y.setdefault(gg, yy)
        if ww >= 3.0:
            car_h.add(gg)
    ok = n = hok = hn = 0
    pairs = []
    for gi, ps in agg.items():
        pr = np.mean(ps, axis=0)
        pred = classes[int(pr.argmax())]
        conf = float(pr.max())
        ok += int(pred == car_y[gi]); n += 1
        if gi in car_h:
            hok += int(pred == car_y[gi]); hn += 1
            pairs.append((conf, pred == car_y[gi]))
    res = {'cars': n, 'acc': round(ok / max(n, 1), 4),
           'human_cars': hn, 'human_acc': round(hok / max(hn, 1), 4)}
    if calib:
        cx, cy = _fit_calibration(pairs)
        return {'metrics': res, 'calib': {'x': cx, 'y': cy}}
    return res


def weight_sources(src, table):
    """Вес метки: ручная — 5, доверенный источник — 0.8, остальное — 0.3."""
    return table.get(src, 0.3)


def softmax_fit(X, y, classes, w=None, epochs=400, lr=0.5, l2=0.05, balance=0.5, seed=0):
    """Softmax-регрессия (numpy) с весами примеров и балансом классов."""
    rng = np.random.default_rng(seed)
    y = np.asarray(y)
    n, d = X.shape
    k = len(classes)
    idx = {c: i for i, c in enumerate(classes)}
    Y = np.zeros((n, k), np.float32)
    for i, t in enumerate(y):
        Y[i, idx[t]] = 1
    w = np.ones(n, np.float32) if w is None else np.asarray(w, np.float32).copy()
    w = w / w.sum() * n
    cnt = np.array([(y == c).sum() for c in classes], np.float32)
    cw = (1.0 / np.maximum(cnt, 1)) ** balance
    cw /= cw.mean()
    for i, t in enumerate(y):
        w[i] *= cw[idx[t]]
    W = np.zeros((d, k), np.float32)
    b = np.zeros(k, np.float32)
    for _ in range(epochs):
        z = X @ W + b
        z -= z.max(1, keepdims=True)
        p = np.exp(z); p /= p.sum(1, keepdims=True)
        W -= lr * (X.T @ ((p - Y) * w[:, None]) / n + l2 * W)
        b -= lr * ((p - Y) * w[:, None]).mean(0)
    return W, b


def proba(W, b, mu, sd, X):
    Z = (np.asarray(X, np.float32) - mu) / sd
    z = Z @ W + b
    z -= z.max(1, keepdims=True)
    p = np.exp(z); p /= p.sum(1, keepdims=True)
    return p


def prep_blocks(blocks, tr=None, weights=None):
    """Стандартизует каждый блок признаков отдельно. tr — маска обучения,
    weights — множители блоков после стандартизации (mu/sd сохраняются так,
    чтобы predict-код применял ту же стандартизацию к сырым признакам)."""
    Zs, mus, sds = [], [], []
    for bi, Xb in enumerate(blocks):
        part = Xb if tr is None else Xb[tr]
        mu = part.mean(0); sd = part.std(0) + 1e-6
        wt = float(weights[bi]) if weights is not None and bi < len(weights) else 1.0
        Zs.append(((Xb - mu) / sd) * wt)
        mus.append(mu)
        sds.append(sd / wt if wt != 0 else sd)
    return np.concatenate(Zs, 1), np.concatenate(mus), np.concatenate(sds)


def fit_blocks(blocks, y, classes, w, balance=0.5, l2=0.05, epochs=250, block_weights=None):
    Z, mu, sd = prep_blocks(blocks, None, block_weights)
    W, b = softmax_fit(Z, y, classes, w=w, balance=balance, epochs=epochs, l2=l2)
    return W, b, mu, sd, Z


def eval_group(X, y, g, w, classes, folds=5, balance=0.5, l2=0.05, epochs=250,
               block_weights=None, blend=0.0):
    """Проверка по машинам (5 фолдов). X — матрица или список блоков признаков."""
    blocks = X if isinstance(X, (list, tuple)) else [X]
    ids = sorted(set(g.tolist()))
    random.Random(42).shuffle(ids)
    fold = {c: i % folds for i, c in enumerate(ids)}
    fid = np.array([fold[c] for c in g])
    ok = n = 0
    hok = hn = 0
    for f in range(folds):
        tr = fid != f
        te = ~tr
        if te.sum() == 0 or tr.sum() == 0:
            continue
        Z, mu, sd = prep_blocks(blocks, tr, block_weights)
        W, b = softmax_fit(Z[tr], y[tr], classes, w=w[tr], balance=balance, epochs=epochs, l2=l2)
        p = proba(W, b, 0.0, 1.0, Z[te])
        if blend > 0:
            kp = knn_proba_labels(Z[tr], y[tr], Z[te], classes, k=7)
            p = (1.0 - blend) * p + blend * kp
        for t, pred, wk, row in zip(y[te], [classes[i] for i in p.argmax(1)], w[te], p):
            ok += int(t == pred); n += 1
            if wk >= 3.0:
                hok += int(t == pred); hn += 1
    return {'n': n, 'acc': round(ok / max(n, 1), 4), 'human_n': hn, 'human_acc': round(hok / max(hn, 1), 4)}


# ============================================================================
# 1. РАКУРС И ТИП ФОТО
# ============================================================================
def cmd_photoattr(recognize_only=False):
    cmd = 'photoattr'
    log(cmd, 'Старт: ракурс и тип фото (CLIP + текстовые подсказки, numpy)')
    con = sqlite3.connect(DB); con.row_factory = sqlite3.Row
    rows = photo_rows(con)
    clip = load_clip()
    zt = load_text()
    ang_T = zt.get('angle_T'); ang_cls = [str(x) for x in zt.get('angle_classes', [])] if ang_T is not None else None
    typ_T = zt.get('type_T'); typ_cls = [str(x) for x in zt.get('type_classes', [])] if typ_T is not None else None
    log(cmd, f'фото={len(rows)}, CLIP-эмбеддингов={sum(1 for v in clip.values() if np.any(v))}, '
             f'текстовые подсказки={"да" if zt else "нет"}')

    # выборка: ручные метки — золото (вес 10), ответы zero-shot — псевдо-метки (вес 1)
    # признаки: CLIP (512) + подсказка своей головы + подсказка соседней головы
    data = {'angle': [], 'type': []}
    hum_meta = []
    for r in rows:
        v = clip.get(r['url'])
        if v is None or not np.any(v):
            continue
        vn = clip_unit(v)
        human = r['attr_source'] == 'human'
        if not human and (r['attr_source'] or '') != 'clip-zeroshot':
            continue
        if human:
            hum_meta.append(r)
        wt = 10.0 if human else 1.0
        sa = (vn @ ang_T.T) if ang_T is not None else None
        st = (vn @ typ_T.T) if typ_T is not None else None
        if r['angle'] in ANGLE_LABELS:
            data['angle'].append((vn, sa, st, r['angle'], r['car_id'], wt))
        if r['photo_type'] in TYPE_LABELS:
            data['type'].append((vn, st, sa, r['photo_type'], r['car_id'], wt))

    model_path = os.path.join(DATA, 'photo-attr-model.npz')
    eval_res = {}
    models = {}
    if not recognize_only:
        for name, d, classes in (('angle', data['angle'], ANGLE_LABELS), ('type', data['type'], TYPE_LABELS)):
            V = np.stack([x[0] for x in d])
            blocks = [V] + [np.stack([x[1] for x in d])] + [np.stack([x[2] for x in d])]
            y_ = np.array([x[3] for x in d], dtype=object)
            g_ = np.array([x[4] for x in d])
            w_ = np.array([x[5] for x in d], np.float32)
            ev = eval_group(blocks, y_, g_, w_, classes, folds=5, balance=0.3, l2=0.02, epochs=300)
            eval_res[name] = ev
            log(cmd, f'{name}: {ev}')
            W, b, mu, sd, _ = fit_blocks(blocks, y_, classes, w_, balance=0.3, l2=0.02, epochs=300)
            models[name] = {'W': W, 'b': b, 'mu': mu, 'sd': sd, 'classes': np.array(classes, dtype=object)}
        np.savez(model_path,
                 angle_W=models['angle']['W'], angle_b=models['angle']['b'],
                 angle_mu=models['angle']['mu'], angle_sd=models['angle']['sd'],
                 angle_classes=models['angle']['classes'],
                 type_W=models['type']['W'], type_b=models['type']['b'],
                 type_mu=models['type']['mu'], type_sd=models['type']['sd'],
                 type_classes=models['type']['classes'])
    else:
        if not os.path.exists(model_path):
            log(cmd, 'Нет обученной модели — сначала запустите без --recognize-only')
            return
        d = np.load(model_path, allow_pickle=True)
        for name in ('angle', 'type'):
            models[name] = {'W': d[f'{name}_W'], 'b': d[f'{name}_b'], 'mu': d[f'{name}_mu'],
                            'sd': d[f'{name}_sd'], 'classes': d[f'{name}_classes']}

    # kNN по ручным меткам (косинус CLIP)
    hum = []
    for r in hum_meta:
        v = clip.get(r['url'])
        if v is not None and np.any(v):
            hum.append((r, clip_unit(v)))
    hum_mat = np.stack([v for _, v in hum]) if hum else np.zeros((0, 512), np.float32)
    best_thr = 0.90
    knn_eval = None
    if len(hum) >= 5:
        cands = [0.85, 0.90, 0.92, 0.94, 0.96]
        best = (-1, best_thr, None)
        for thr in cands:
            oka = na = okt = nt = 0
            for i, (r, v) in enumerate(hum):
                sims = hum_mat @ v; sims[i] = -1
                top = [j for j in np.argsort(-sims)[:5] if sims[j] >= thr]
                if len(top) < 2:
                    continue
                if r['angle'] in ANGLE_LABELS:
                    pred = Counter(hum[j][0]['angle'] for j in top if hum[j][0]['angle'] in ANGLE_LABELS).most_common(1)
                    if pred:
                        na += 1; oka += int(pred[0][0] == r['angle'])
                if r['photo_type'] in TYPE_LABELS:
                    pred = Counter(hum[j][0]['photo_type'] for j in top if hum[j][0]['photo_type'] in TYPE_LABELS).most_common(1)
                    if pred:
                        nt += 1; okt += int(pred[0][0] == r['photo_type'])
            acc = (oka + okt) / max(na + nt, 1)
            if acc > best[0]:
                best = (acc, thr, {'angle': {'n': na, 'acc': round(oka / max(na, 1), 3)},
                                   'type': {'n': nt, 'acc': round(okt / max(nt, 1), 3)}})
        best_thr = best[1]; knn_eval = {'threshold': best_thr, **best[2]}

    updated = 0
    angle_counts = Counter(); type_counts = Counter(); weak = []
    for r in rows:
        if r['attr_source'] == 'human':
            continue
        v = clip.get(r['url'])
        if v is None or not np.any(v):
            continue
        vn = clip_unit(v)
        sa = (vn @ ang_T.T) if ang_T is not None else None
        st = (vn @ typ_T.T) if typ_T is not None else None
        qa = [vn[None, :]] + ([sa[None, :]] if sa is not None else []) + ([st[None, :]] if st is not None else [])
        qt = [vn[None, :]] + ([st[None, :]] if st is not None else []) + ([sa[None, :]] if sa is not None else [])
        ma, mt = models['angle'], models['type']
        pa_ = proba(ma['W'], ma['b'], ma['mu'], ma['sd'], np.concatenate(qa, 1))[0]
        pt_ = proba(mt['W'], mt['b'], mt['mu'], mt['sd'], np.concatenate(qt, 1))[0]
        ka = int(pa_.argmax()); kt = int(pt_.argmax())
        a = str(ma['classes'][ka]); ac = float(pa_[ka])
        t = str(mt['classes'][kt]); tc = float(pt_[kt])
        if len(hum_mat):
            sims = hum_mat @ vn
            top = [j for j in np.argsort(-sims)[:5] if sims[j] >= best_thr]
            if len(top) >= 2:
                ca = Counter(hum[j][0]['angle'] for j in top if hum[j][0]['angle'] in ANGLE_LABELS).most_common(1)
                ct = Counter(hum[j][0]['photo_type'] for j in top if hum[j][0]['photo_type'] in TYPE_LABELS).most_common(1)
                if ca and ca[0][0] != a:
                    a = ca[0][0]; ac = max(ac, float(np.mean([sims[j] for j in top])))
                if ct and ct[0][0] != t:
                    t = ct[0][0]; tc = max(tc, float(np.mean([sims[j] for j in top])))
        con.execute("UPDATE photos SET angle=?, angle_conf=?, photo_type=?, photo_type_conf=?, attr_source='clip-zeroshot' "
                    "WHERE id=? AND COALESCE(attr_source,'') != 'human'",
                    (a, round(ac, 4), t, round(tc, 4), r['id']))
        updated += 1
        angle_counts[a] += 1; type_counts[t] += 1
        if min(ac, tc) < 0.5:
            weak.append({'photoId': r['id'], 'registryNo': r['registry_no'], 'url': r['url'],
                         'angle': a, 'angleConf': round(ac, 3), 'photoType': t, 'photoTypeConf': round(tc, 3)})
    con.commit(); con.close()
    weak.sort(key=lambda x: min(x['angleConf'], x['photoTypeConf']))
    report = {
        'generatedAt': ts(), 'model': 'CLIP ViT-B/32 + текстовые подсказки CLIP + softmax (numpy) на ручных метках (вес 10) и zero-shot (вес 1)',
        'total': len(rows), 'updated': updated,
        'humanSkipped': sum(1 for r in rows if r['attr_source'] == 'human'),
        'evalGrouped': eval_res, 'knnEval': knn_eval,
        'angle_counts': dict(angle_counts.most_common()), 'type_counts': dict(type_counts.most_common()),
        'weakCount': len(weak), 'weak': weak[:1000],
    }
    with open(os.path.join(DATA, 'photo-attr-report.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    log(cmd, f'Готово: обновлено {updated}, слабых {len(weak)}, проверка {eval_res}, kNN {knn_eval}')

# ============================================================================
# 2. ЦВЕТ
# ============================================================================
def _color_feat_one(path):
    import cv2
    sys.path.insert(0, os.path.join(ROOT, 'scratchpad'))
    import colorlab as C
    cv2.setNumThreads(1)
    try:
        return C.featurize(path)
    except Exception:
        return None


def cmd_color(recognize_only=False):
    cmd = 'color'
    log(cmd, 'Старт: цвет')
    _old_report = None
    try:
        with open(os.path.join(DATA, 'recolor-report.json'), encoding='utf-8') as _f:
            _old_report = json.load(_f)
    except Exception:
        _old_report = None
    _old_meta = None
    try:
        with open(os.path.join(ROOT, 'scratchpad/color_model.json'), encoding='utf-8') as _f:
            _old_meta = json.load(_f)
    except Exception:
        _old_meta = None
    import colorlab as C
    from concurrent.futures import ProcessPoolExecutor, as_completed
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    rows = photo_rows(con)
    log(cmd, f'фото={len(rows)}')
    # кэш признаков (старый 22-мерный кэш пересчитывается под новый 212-мерный дескриптор)
    cache = load_npz_dict(COLOR_CACHE)
    if cache and any(int(np.asarray(v).size) != C.FEATURE_DIM for v in cache.values()):
        log(cmd, f'кэш признаков цвета устарел (было {next(iter(cache.values())).size} против {C.FEATURE_DIM}) — пересчитываю')
        cache = {}
    clip_res = load_clip()
    zt = load_text()
    ct = zt.get('color_T')
    ct_cls = [str(x) for x in zt.get('color_classes', [])] if ct is not None else []
    if ct is None:
        log(cmd, 'ВНИМАНИЕ: текстовые подсказки CLIP недоступны — работаем без них')
    # отбираем фото: не спорные, внешние ракурсы, до 3 на машину
    by_car = defaultdict(list)
    for r in rows:
        if r['disputed']:
            continue
        if r['angle'] in ('interior', 'detail', 'engine', 'plate'):
            continue
        if (r.get('photo_type') or '') in ('interior', 'engine', 'part', 'repair'):
            continue
        by_car[r['car_id']].append(r)
    picked = []
    for cid, ps in by_car.items():
        ps.sort(key=lambda p: (0 if p['angle'] in EXTERIOR_ANGLES else 1, p['position'] or 0, p['id']))
        # Золотые примеры (ручной/пользовательский цвет) участвуют в обучении
        # всеми доступными кадрами, а не только первыми тремя.
        if (ps and (ps[0].get('color_source') or '') in HUMAN_SRC):
            picked.extend(ps)
        else:
            picked.extend(ps[:3])
    todo = []
    for r in picked:
        if r['url'] in cache:
            continue
        p = image_path(r['url'], allow_download=True)
        if p:
            todo.append((r['url'], p))
    log(cmd, f'нужно признаков: {len(todo)} (в кэше {len(cache)})')
    if todo:
        t0 = time.time()
        done = 0
        workers = min(4, os.cpu_count() or 1)
        with ProcessPoolExecutor(max_workers=workers) as ex:
            futs = {ex.submit(_color_feat_one, p): u for u, p in todo}
            for f in as_completed(futs):
                u = futs[f]
                try:
                    v = f.result()
                except Exception:
                    v = None
                if v is not None:
                    cache[u] = np.asarray(v, np.float32)
                done += 1
                if done % 300 == 0:
                    urls = list(cache.keys()); E = np.stack([cache[k] for k in urls]).astype(np.float32)
                    tmp = COLOR_CACHE + '.tmp.npz'; np.savez(tmp, urls=np.array(urls), E=E); os.replace(tmp, COLOR_CACHE)
                    log(cmd, f'признаки {done}/{len(todo)} {time.time()-t0:.0f}s')
        urls = list(cache.keys()); E = np.stack([cache[k] for k in urls]).astype(np.float32)
        tmp = COLOR_CACHE + '.tmp.npz'; np.savez(tmp, urls=np.array(urls), E=E); os.replace(tmp, COLOR_CACHE)

    # датасет: метка машины на каждое фото (до 3)
    # Золотые примеры (manual/human) получают вес 20; авто-метки — 0.25–0.5,
    # чтобы старые ошибочные цвета не перебивали ручную разметку.
    class_weight = {'local': 0.5, 'platesmania': 0.5, 'car-color': 0.35,
                    'carplates': 0.35, 'ai': 0.25, 'import': 0.25}
    class_weight_old = {'manual': 6.0, 'human': 6.0, 'local': 1.0, 'platesmania': 1.0,
                        'car-color': 0.7, 'carplates': 0.7, 'ai': 0.5, 'import': 0.5}
    Xc, Xp, Xe, Z, y, g, w, w_old = [], [], [], [], [], [], [], []
    for r in picked:
        col = norm_color(r['color_simple'])
        if not col or col in ('неизвестно', 'unknown'):
            continue
        v = cache.get(r['url'])
        ve = clip_res.get(r['url'])
        if v is None or ve is None or not np.any(ve):
            continue
        v = np.asarray(v, np.float32)
        if v.size != C.FEATURE_DIM:
            continue
        ve = np.asarray(ve, np.float32)
        Xc.append(v[:C.FEATURE_LEGACY_DIM]); Xp.append(v[C.FEATURE_LEGACY_DIM:])
        Xe.append(ve)
        if ct is not None:
            Z.append(clip_unit(ve) @ ct.T)
        y.append(col); g.append(r['car_id'])
        src = r['color_source'] or ''
        if src in HUMAN_SRC:
            w.append(20.0); w_old.append(10.0)
        else:
            w.append(class_weight.get(src, 0.25))
            w_old.append(class_weight_old.get(src, 0.5))
    Xc = np.stack(Xc).astype(np.float32) if Xc else np.zeros((0, C.FEATURE_LEGACY_DIM), np.float32)
    Xp = np.stack(Xp).astype(np.float32) if Xp else np.zeros((0, C.FEATURE_PROTO_DIM), np.float32)
    Xe = np.stack(Xe).astype(np.float32) if Xe else np.zeros((0, 512), np.float32)
    Z = np.stack(Z).astype(np.float32) if Z else np.zeros((len(y), 0), np.float32)
    y = np.array(y); g = np.array(g); w = np.array(w, np.float32); w_old = np.array(w_old, np.float32)
    cnt = Counter(y.tolist())
    classes = sorted([c for c, k in cnt.items() if k >= 3])
    mask = np.array([c in classes for c in y]) if len(y) else np.array([], bool)
    Xc, Xp, Xe, Z, y, g, w, w_old = Xc[mask], Xp[mask], Xe[mask], Z[mask], y[mask], g[mask], w[mask], w_old[mask]
    # Золотые примеры: все кадры ручной машины участвуют в обучении, но суммарный
    # вес одной золотой машины ограничен 20 (не менее 3 на кадр), чтобы карточки
    # с большим числом фото не перебивали остальные золотые примеры.
    gold_mask = w >= 3.0
    if gold_mask.any():
        gold_cnt = Counter(g[gold_mask].tolist())
        for i in np.where(gold_mask)[0]:
            w[i] = max(20.0 / gold_cnt.get(g[i], 1), 3.0)
    log(cmd, f'датасет: {len(y)} фото, {len(set(g.tolist()))} машин, классов {len(classes)}')

    blocks = [Xc, Xp, Xe] + ([Z] if Z.shape[1] else [])
    block_weights = [0.5, 0.25, 1.0] + ([1.0] if Z.shape[1] else [])
    blocks_old = [Xc, Xe] + ([Z] if Z.shape[1] else [])
    model_path = os.path.join(ROOT, 'scratchpad/color_model.npz')
    meta_path = os.path.join(ROOT, 'scratchpad/color_model.json')
    eval_res = None
    eval_car = None
    old_eval_res = None
    old_eval_car = None
    cal_x, cal_y = [0.0, 0.5, 1.0], [0.0, 0.5, 1.0]
    if not recognize_only:
        # Оценка старого поведения на том же датасете (те же фолды) — чтобы
        # в итоговом логе честно показать, насколько лучше стало распознавание.
        old_eval_res = eval_group(blocks_old, y, g, w_old, classes, folds=5, balance=0.2, l2=0.05, epochs=400, blend=0.3)
        old_eval_car = car_level_eval(blocks_old, y, g, w_old, classes, folds=5, balance=0.2, l2=0.05, epochs=400, blend=0.3)
        eval_res = eval_group(blocks, y, g, w, classes, folds=5, balance=0.2, l2=0.05, epochs=400, block_weights=block_weights, blend=0.3)
        evcal = car_level_eval(blocks, y, g, w, classes, folds=5, balance=0.2, l2=0.05, epochs=400, block_weights=block_weights, blend=0.3, calib=True)
        eval_car = evcal['metrics']; cal_x, cal_y = evcal['calib']['x'], evcal['calib']['y']
        log(cmd, f'проверка до: фото {old_eval_res}; машины {old_eval_car}')
        log(cmd, f'проверка после: фото {eval_res}; машины {eval_car}; калибровка {cal_x} -> {cal_y}')
        W, b, mu, sd, Zcat = fit_blocks(blocks, y, classes, w, balance=0.2, l2=0.05, epochs=400, block_weights=block_weights)
        np.savez(model_path, W=W, b=b, mu=mu, sd=sd, classes=np.array(classes),
                 Xtr=Zcat.astype(np.float32), ytr=y,
                 text_T=(ct.astype(np.float32) if ct is not None else np.zeros((0, 512), np.float32)),
                 text_classes=np.array(ct_cls, dtype=object), has_text=np.array([1 if ct is not None else 0]),
                 legacy_dim=np.array([C.FEATURE_LEGACY_DIM]), proto_dim=np.array([C.FEATURE_PROTO_DIM]),
                 block_weights=np.array(block_weights, np.float32),
                 calib_x=np.array(cal_x, np.float32), calib_y=np.array(cal_y, np.float32))
        json.dump({'examples': int(len(y)), 'cars': int(len(set(g.tolist()))),
                   'human_cars': int(len(set(g[w >= 3].tolist()))),
                   'classes': classes, 'features': int(Xc.shape[1] + Xp.shape[1] + Xe.shape[1] + Z.shape[1]),
                   'eval_grouped': eval_res, 'eval_car_level': eval_car,
                   'prev_eval_grouped': old_eval_res, 'prev_eval_car_level': old_eval_car,
                   'calibration': {'x': cal_x, 'y': cal_y}, 'trained_at': ts(),
                   'model': 'цвет: 22 старых + 190 новых признаков (маска кузова, LAB/HSV-гистограммы, баланс белого) + CLIP ViT-B/32 + текстовые подсказки CLIP + softmax + kNN(cosine,7); ручные метки вес 20, авто-метки 0.25–0.5'},
                  open(meta_path, 'w'), ensure_ascii=False, indent=1)
    # предсказание по всем машинам (не ручным)
    cars = [dict(r) for r in con.execute('SELECT id, registry_no, source, color_simple, color_source FROM cars ORDER BY registry_no')]
    photos_by_car = defaultdict(list)
    for r in picked:
        photos_by_car[r['car_id']].append(r)
    m = np.load(model_path, allow_pickle=True)
    mdl = {'W': m['W'], 'b': m['b'], 'mu': m['mu'], 'sd': m['sd'], 'classes': m['classes']}
    if 'Xtr' in m.files:
        mdl['Xtr'] = m['Xtr']; mdl['ytr'] = m['ytr']
    m_text = m['text_T'] if 'text_T' in m.files else np.zeros((0, 512), np.float32)
    use_text = int(m['has_text'][0]) if 'has_text' in m.files else 0
    if 'calib_x' in m.files and 'calib_y' in m.files:
        cal_x, cal_y = [float(x) for x in m['calib_x']], [float(yy) for yy in m['calib_y']]
    entries = []
    written = weak_n = no_photo = 0
    for c in cars:
        if c['color_source'] in HUMAN_SRC:
            continue  # ручной цвет не трогаем и не показываем как неуверенный
        ps = photos_by_car.get(c['id'], [])
        feats = []
        for p in ps:
            vc = cache.get(p['url']); ve = clip_res.get(p['url'])
            if vc is None or ve is None:
                continue
            vc = np.asarray(vc, np.float32)
            if vc.size != C.FEATURE_DIM:
                continue
            ve = np.asarray(ve, np.float32)
            parts = [vc[:C.FEATURE_LEGACY_DIM], vc[C.FEATURE_LEGACY_DIM:], ve]
            if use_text and m_text.shape[1]:
                parts.append(clip_unit(ve) @ m_text.T)
            feats.append(np.concatenate(parts))
        before = c['color_simple']
        if not feats:
            entries.append({'registryNo': c['registry_no'], 'before': before, 'pred': None,
                            'conf': 0, 'photos': 0, 'status': 'no-photo'})
            no_photo += 1
            continue
        probs = [C.predict_proba(mdl, f[None, :])[0][0] for f in feats]
        # Первое (главное) фото весит больше остальных: у старых карточек
        # дополнительные кадры иногда относятся к другой машине.
        pw = np.array([1.0] + [0.6] * (len(probs) - 1), np.float32)
        prob = (np.stack(probs) * pw[:, None]).sum(0) / pw.sum()
        order = np.argsort(-prob)
        k = int(order[0])
        pred = str(mdl['classes'][k]); raw_conf = float(prob[k])
        top2 = float(prob[order[1]]) if len(order) > 1 else 0.0
        margin = raw_conf - top2
        conf = calibrate_conf(raw_conf, cal_x, cal_y)
        agree = int(sum(1 for p in probs if str(mdl['classes'][int(p.argmax())]) == pred))
        agree_ratio = agree / max(len(probs), 1)
        entry = {'registryNo': c['registry_no'], 'before': before, 'pred': pred,
                 'conf': round(conf, 3), 'confRaw': round(raw_conf, 3),
                 'margin': round(margin, 3), 'photos': len(probs),
                 'agree': agree, 'agreeRatio': round(agree_ratio, 2)}
        # Порог 0.55 калиброванной уверенности: визуальная проверка ~80
        # расхождений с БД (включая 0.55–0.65) показала ~90–95% верных предсказаний.
        confident = (conf >= 0.55 and margin >= 0.15
                     and (len(probs) == 1 or agree_ratio >= 0.6))
        if confident:
            if pred != before:
                cur = con.execute(
                    "UPDATE cars SET color_simple=?, color_source='local', updated_at=? WHERE id=? "
                    "AND COALESCE(color_source,'') NOT IN ('manual','human')", (pred, ts(), c['id']))
                written += int(cur.rowcount or 0)
                if cur.rowcount:
                    con.execute("INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note) "
                                "VALUES (?,?,?,?,?,?,?,?)",
                                (ts(), c['id'], c['registry_no'], 'update', 'color_simple', before, pred,
                                 f'Цвет распознан моделью (уверенность {round(conf*100)}%, фото {len(probs)}, согласны {agree})'))
            entry['status'] = 'changed' if pred != before else 'same'
        else:
            entry['status'] = 'weak'
            weak_n += 1
        entries.append(entry)
    con.commit()
    con.close()
    report = {'generatedAt': ts(), 'model': json.load(open(meta_path)),
              'source': 'all', 'confMin': 0.55, 'dryRun': False,
              'total': len(entries), 'changed': written,
              'same': sum(1 for e in entries if e['status'] == 'same'),
              'weak': weak_n, 'noPhoto': no_photo, 'entries': entries}
    with open(os.path.join(DATA, 'recolor-report.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    _improve = ''
    if _old_report is not None:
        _old_weak = _old_report.get('weak')
        if _old_weak is not None:
            _improve = f', было слабых {_old_weak}, стало {weak_n} (улучшение {_old_weak - weak_n})'
    _acc_imp = ''
    if eval_res is not None and eval_car is not None and old_eval_res is not None and old_eval_car is not None:
        def _d(a, b):
            return f'{a:.3f} -> {b:.3f} ({b - a:+.3f})'
        _acc_imp = (f'; проверка (было -> стало): фото {_d(old_eval_res["acc"], eval_res["acc"])}, '
                    f'ручные фото {_d(old_eval_res["human_acc"], eval_res["human_acc"])}, '
                    f'машины {_d(old_eval_car["acc"], eval_car["acc"])}, '
                    f'ручные машины {_d(old_eval_car["human_acc"], eval_car["human_acc"])}')
    log(cmd, f'Готово: машин={len(entries)}, изменено={written}, слабо={weak_n}, без фото={no_photo}{_improve}{_acc_imp}; '
             f'проверка grouped={eval_res}, на уровне машины={eval_car}')

# ============================================================================
# 3. КУЗОВ
# ============================================================================
BODY_CLASSES = ['sedan2', 'sedan4', 'caravan5', 'caravan3']
BODY_DOORS = {'sedan2': 2, 'sedan4': 4, 'caravan3': 3, 'caravan5': 5}


def cmd_body(recognize_only=False):
    cmd = 'body'
    log(cmd, 'Старт: кузов')
    _old_report = None
    try:
        with open(os.path.join(DATA, 'body-report.json'), encoding='utf-8') as _f:
            _old_report = json.load(_f)
    except Exception:
        _old_report = None
    con = sqlite3.connect(DB); con.row_factory = sqlite3.Row
    rows = photo_rows(con)
    res = load_clip()
    # ResNet18-эмбеддинги (embed_v5.npz) — возвращаем связку CLIP+ResNet18,
    # которая даёт car_acc ~0.92 (CLIP-only давал ~0.74).
    resnet = {}
    resnet_path = os.path.join(ROOT, 'scratchpad', 'body_dataset', 'embed_v5.npz')
    if os.path.exists(resnet_path):
        try:
            _v = np.load(resnet_path, allow_pickle=True)
            for _u, _e in zip([str(x) for x in _v['U']], _v['E']):
                resnet[_u] = np.asarray(_e, np.float32)
        except Exception as e:
            log(cmd, f'Не удалось загрузить ResNet18-эмбеддинги: {e}')
    zt = load_text()
    bt = zt.get('body_T')
    bcls = [str(x) for x in zt.get('body_classes', [])] if bt is not None else None
    by_car = defaultdict(list)
    for r in rows:
        if r['disputed']:
            continue
        by_car[r['car_id']].append(r)
    picked = {}
    for cid, ps in by_car.items():
        ps.sort(key=lambda p: (0 if p['angle'] in EXTERIOR_ANGLES else 1, p['position'] or 0, p['id']))
        src = (ps[0].get('body_source') or 'import') if ps else 'import'
        limit = None if src in HUMAN_SRC else 4
        selected = ps if limit is None else ps[:limit]
        picked[cid] = [p for p in selected if p['url'] in res and np.any(res[p['url']]) and (not resnet or (p['url'] in resnet and np.any(resnet[p['url']]))) ]
    X, Zb, Xr, Xaux, y, g, w = [], [], [], [], [], [], []
    for cid, ps in picked.items():
        if not ps:
            continue
        p = ps[0]
        if p['body'] not in BODY_CLASSES:
            continue
        src = p['body_source'] or 'import'
        wt = 10.0 if src in HUMAN_SRC else (0.8 if p['source'] == 'platesmania' or src == 'platesmania' else 0.3)
        for ph in ps:
            v = np.asarray(res[ph['url']], np.float32)
            X.append(v)
            if bt is not None:
                Zb.append(zs_for(clip_unit(v), bt, bcls, BODY_CLASSES))
            if resnet:
                Xr.append(np.asarray(resnet[ph['url']], np.float32))
            Xaux.append(aux_body(ph))
            y.append(p['body']); g.append(cid); w.append(wt)
    X = np.stack(X).astype(np.float32) if X else np.zeros((0, 512), np.float32)
    Zb = np.stack(Zb).astype(np.float32) if Zb else np.zeros((len(y), 0), np.float32)
    Xr = np.stack(Xr).astype(np.float32) if Xr else np.zeros((len(y), 0), np.float32)
    Xaux = np.stack(Xaux).astype(np.float32) if Xaux else np.zeros((len(y), 3), np.float32)
    y = np.array(y, dtype=object); g = np.array(g); w = np.array(w, np.float32)
    log(cmd, f'датасет: {len(y)} фото, {len(set(g.tolist()))} машин, подсказки={"да" if bt is not None else "нет"}')
    blocks = [X] + ([Zb] if Zb.shape[1] else []) + ([Xr] if (resnet and Xr.shape[1]) else []) + [Xaux]
    model_path = os.path.join(DATA, 'relearn-body-model.npz')
    eval_res = None
    if not recognize_only:
        eval_res = eval_group(blocks, y, g, w, BODY_CLASSES, folds=5, balance=0.4, l2=0.02, epochs=350)
        log(cmd, f'проверка по машинам: {eval_res}')
        W, b, mu, sd, _ = fit_blocks(blocks, y, BODY_CLASSES, w, balance=0.4, l2=0.02, epochs=350)
        np.savez(model_path, W=W, b=b, mu=mu, sd=sd, classes=np.array(BODY_CLASSES),
                 text_T=(bt.astype(np.float32) if bt is not None else np.zeros((0, 512), np.float32)),
                 text_classes=np.array(bcls if bcls else [], dtype=object),
                 has_text=np.array([1 if bt is not None else 0]),
                 has_resnet=np.array([1 if resnet else 0]))
        json.dump({'generatedAt': ts(), 'model': 'CLIP ViT-B/32 + ResNet18 + текстовые подсказки CLIP + серия/год машины + softmax; ручные метки вес 6',
                   'examples': int(len(y)), 'cars': int(len(set(g.tolist()))),
                   'eval_grouped': eval_res},
                  open(os.path.join(DATA, 'body-model-relearn.json'), 'w'), ensure_ascii=False, indent=1)
    m = np.load(model_path, allow_pickle=True)
    W, b, mu, sd = m['W'], m['b'], m['mu'], m['sd']
    classes = [str(c) for c in m['classes']]
    use_text = int(m['has_text'][0]) if 'has_text' in m.files else 0
    m_text = m['text_T'] if 'text_T' in m.files else np.zeros((0, 512), np.float32)
    m_tcls = [str(c) for c in m['text_classes']] if 'text_classes' in m.files else []
    use_resnet = int(m['has_resnet'][0]) if 'has_resnet' in m.files else 0
    cars = [dict(r) for r in con.execute('SELECT * FROM cars ORDER BY registry_no')]
    entries = []
    written = weak_n = no_photo = 0
    for c in cars:
        if c['body_source'] in HUMAN_SRC:
            continue
        ps = picked.get(c['id'], [])
        if not ps:
            entries.append({'registryNo': c['registry_no'], 'before': c['body'],
                            'pred': None, 'conf': None, 'status': 'no-photo', 'source': c['source'],
                            'bodySource': c['body_source'], 'photos': 0})
            no_photo += 1
            continue
        feats = []
        for p in ps:
            v = np.asarray(res[p['url']], np.float32)
            parts = [v]
            if use_text and m_text.shape[1]:
                parts.append(zs_for(clip_unit(v), m_text, m_tcls, BODY_CLASSES))
            if use_resnet and resnet and p['url'] in resnet:
                parts.append(np.asarray(resnet[p['url']], np.float32))
            parts.append(aux_body(c))
            feats.append(np.concatenate(parts))
        pr = proba(W, b, mu, sd, np.stack(feats))
        mean_pr = pr.mean(0)
        # ограничение поколения E2: нет 2-дверного седана и 3-дверного универсала
        is_e2 = (c['series'] == 'E2') or (c['series'] != 'E1' and c['year'] and int(c['year']) >= 1982)
        allowed = [i for i, cl in enumerate(classes) if (cl in ('sedan4', 'caravan5') if is_e2 else True)]
        sub = sorted([(float(mean_pr[i]), i) for i in allowed], reverse=True)
        conf, k = sub[0]
        pred = classes[k]
        agree = int(sum(1 for row in pr if classes[int(row.argmax())] == pred))
        pred_per_photo = [classes[int(row.argmax())] for row in pr]
        e = {'registryNo': c['registry_no'], 'before': c['body'], 'pred': pred,
             'conf': round(conf, 3), 'source': c['source'], 'bodySource': c['body_source'],
             'photos': len(ps), 'agree': agree, 'agreeRatio': round(agree / len(ps), 2), 'written': False}
        # правило текста источника (как в bodylab)
        rule = None
        try:
            import bodylab as BL
            nb = BL.body_from_notes(c.get('notes'))
            if len(nb) == 1 and c['body_source'] not in HUMAN_SRC:
                note_body = next(iter(nb))
                if note_body != c['body']:
                    pred, conf, rule = note_body, 0.95, 'notes'
                    agree = max(agree, 1)
        except Exception:
            pass
        can_apply = rule == 'notes' or (conf >= 0.80 and len(ps) >= 3 and agree / len(ps) >= 0.80)
        e['canApply'] = can_apply
        if rule:
            e['rule'] = rule
        if pred == c['body']:
            e['status'] = 'same'
        elif can_apply:
            e['status'] = 'changed'
            cur = con.execute("UPDATE cars SET body=?, doors=?, body_source='ai', updated_at=? WHERE id=? "
                              "AND COALESCE(body_source,'') NOT IN ('manual','human')",
                              (pred, BODY_DOORS[pred], ts(), c['id']))
            if cur.rowcount:
                written += 1; e['written'] = True
                con.execute("INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note) "
                            "VALUES (?,?,?,?,?,?,?,?)",
                            (ts(), c['id'], c['registry_no'], 'update', 'body', c['body'], pred,
                             f"Кузов распознан моделью (уверенность {round(conf*100)}%, фото {len(ps)}, согласны {agree})"))
        else:
            e['status'] = 'weak'
            weak_n += 1
        entries.append(e)
    con.commit(); con.close()
    report = {'generatedAt': ts(), 'model': {'model': 'CLIP ViT-B/32 + ResNet18 + текстовые подсказки CLIP + серия/год машины + softmax; ручные метки вес 6',
                                              'eval_grouped': eval_res,
                                              'trained_at': ts()},
              'confMin': 0.75, 'applied': True, 'written': written,
              'stats': {'total': len(entries), 'same': sum(1 for e in entries if e['status'] == 'same'),
                        'changed': sum(1 for e in entries if e['status'] == 'changed'),
                        'weak': weak_n, 'noPhoto': no_photo},
              'entries': entries}
    with open(os.path.join(DATA, 'body-report.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    with open(os.path.join(DATA, 'body-predictions.json'), 'w', encoding='utf-8') as f:
        json.dump({'stats': report['stats'], 'entries': entries}, f, ensure_ascii=False)
    _improve = ''
    if _old_report is not None:
        _old_weak = (_old_report.get('stats') or {}).get('weak')
        if _old_weak is not None:
            _improve = f', было слабых {_old_weak}, стало {weak_n} (улучшение {_old_weak - weak_n})'
    log(cmd, f'Готово: {report["stats"]}, записано {written}{_improve}; проверка grouped={eval_res}')

# ============================================================================
# 4. СЕРИЯ (E1/E2)
# ============================================================================
def cmd_series(recognize_only=False):
    cmd = 'series'
    log(cmd, 'Старт: серия')
    _old_report = None
    try:
        with open(os.path.join(DATA, 'series-report.json'), encoding='utf-8') as _f:
            _old_report = json.load(_f)
    except Exception:
        _old_report = None
    con = sqlite3.connect(DB); con.row_factory = sqlite3.Row
    clip_res = load_clip()
    zt = load_text()
    st = zt.get('series_T')
    scls = [str(x) for x in zt.get('series_classes', [])] if st is not None else None

    # снимок исходных меток до очистки — для честного сравнения до/после
    old_photo_rows = photo_rows(con)

    # --- очистка псевдо-меток: серии, противоречащие году/кузову/заметкам ---
    cars_before = [dict(r) for r in con.execute(
        'SELECT id, registry_no, series, series_source, year, year_confidence, body, body_source, notes FROM cars ORDER BY registry_no')]
    cleaned = 0
    for c in cars_before:
        if c['series_source'] in HUMAN_SRC:
            continue
        target = None
        yr = c.get('year')
        if yr is not None:
            if int(yr) >= 1984 and c['series'] == 'E1':
                target = 'E2'
            elif int(yr) <= 1980 and c['series'] == 'E2':
                target = 'E1'
        if c.get('body') in ('sedan2', 'caravan3') and c['series'] == 'E2':
            target = 'E1'
        ns = series_from_notes(c.get('notes'))
        if len(ns) == 1:
            nser = next(iter(ns))
            if nser != c['series']:
                target = nser
        if target and target != c['series']:
            cur = con.execute("UPDATE cars SET series=?, series_source='ai', updated_at=? WHERE id=? "
                              "AND COALESCE(series_source,'') NOT IN ('manual','human')",
                              (target, ts(), c['id']))
            if cur.rowcount:
                cleaned += 1
                con.execute("INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note) "
                            "VALUES (?,?,?,?,?,?,?,?)",
                            (ts(), c['id'], c['registry_no'], 'update', 'series', c['series'], target,
                             'Серия исправлена очисткой псевдо-метки (год/кузов/заметки)'))
    con.commit()
    log(cmd, f'очищено противоречивых псевдо-меток: {cleaned}')

    def build_dataset(rows):
        by_car = defaultdict(list)
        for r in rows:
            if r['disputed']:
                continue
            by_car[r['car_id']].append(r)
        picked = {}
        for cid, ps in by_car.items():
            ps.sort(key=lambda p: (0 if p['angle'] in ('front', 'front34') else
                                   (1 if p['angle'] in ('rear34', 'rear', 'side') else 2),
                                   p['position'] or 0, p['id']))
            src = (ps[0].get('series_source') or 'import') if ps else 'import'
            selected = ps if src in HUMAN_SRC else ps[:4]
            picked[cid] = [p for p in selected if p['url'] in clip_res and np.any(clip_res[p['url']])]
        Xc, Zs, Xaux, y, g, w = [], [], [], [], [], []
        for cid, ps in picked.items():
            if not ps:
                continue
            p = ps[0]
            if p['series'] not in ('E1', 'E2'):
                continue
            src = p['series_source'] or 'import'
            if src in HUMAN_SRC:
                wt = 10.0
            else:
                wt = 0.1 if (p['year_confidence'] or 'high') == 'low' else 0.5
            for ph in ps:
                v = np.asarray(clip_res[ph['url']], np.float32)
                Xc.append(v)
                if st is not None:
                    Zs.append(zs_for(clip_unit(v), st, scls, ['E1', 'E2']))
                Xaux.append(aux_series(ph))
                y.append(p['series']); g.append(cid); w.append(wt)
        Xc = np.stack(Xc).astype(np.float32) if Xc else np.zeros((0, 512), np.float32)
        Zs = np.stack(Zs).astype(np.float32) if Zs else np.zeros((len(y), 0), np.float32)
        Xaux = np.stack(Xaux).astype(np.float32) if Xaux else np.zeros((len(y), 8), np.float32)
        y = np.array(y, dtype=object); g = np.array(g); w = np.array(w, np.float32)
        # ограничение веса золотой машины: суммарно не более 10 на машину
        gold_mask = w >= 3.0
        if gold_mask.any():
            gold_cnt = Counter(g[gold_mask].tolist())
            for i in np.where(gold_mask)[0]:
                w[i] = max(10.0 / gold_cnt.get(g[i], 1), 2.0)
        return Xc, Zs, Xaux, y, g, w, picked

    classes = ['E1', 'E2']
    # --- старая оценка (до очистки) — на исходных метках ---
    old_eval_res = None
    old_eval_car = None
    try:
        oXc, oZs, oXaux, oy, og, ow, _ = build_dataset(old_photo_rows)
        old_blocks = [oXc] + ([oZs] if oZs.shape[1] else []) + [oXaux]
        old_eval_res = eval_group(old_blocks, oy, og, ow, classes, folds=5, balance=0.3, l2=0.02, epochs=350)
        old_eval_car = car_level_eval(old_blocks, oy, og, ow, classes, folds=5, balance=0.3, l2=0.02, epochs=350)
    except Exception as e:
        log(cmd, f'старая оценка недоступна: {e}')

    # --- новая оценка (после очистки) ---
    new_rows = photo_rows(con)
    Xc, Zs, Xaux, y, g, w, picked = build_dataset(new_rows)
    log(cmd, f'датасет: {len(y)} фото, {len(set(g.tolist()))} машин, подсказки={"да" if st is not None else "нет"}')
    blocks = [Xc] + ([Zs] if Zs.shape[1] else []) + [Xaux]
    model_path = os.path.join(DATA, 'relearn-series-model.npz')
    eval_res = None
    eval_car = None
    if not recognize_only:
        eval_res = eval_group(blocks, y, g, w, classes, folds=5, balance=0.3, l2=0.02, epochs=350)
        eval_car = car_level_eval(blocks, y, g, w, classes, folds=5, balance=0.3, l2=0.02, epochs=350)
        log(cmd, f'проверка до переобучения (старые веса): фото {old_eval_res}, машины {old_eval_car}')
        log(cmd, f'проверка после очистки: фото {eval_res}, машины {eval_car}')
        W, b, mu, sd, _ = fit_blocks(blocks, y, classes, w, balance=0.3, l2=0.02, epochs=350)
        np.savez(model_path, W=W, b=b, mu=mu, sd=sd, classes=np.array(classes),
                 text_T=(st.astype(np.float32) if st is not None else np.zeros((0, 512), np.float32)),
                 text_classes=np.array(scls if scls else [], dtype=object),
                 has_text=np.array([1 if st is not None else 0]),
                 aux_dim=np.array([8]))
        meta = {'generatedAt': ts(), 'model': 'CLIP ViT-B/32 + текстовые подсказки CLIP + год/кузов/заметки машины + softmax; ручные метки вес 10, авто 0.5; очистка псевдо-меток',
                'examples': int(len(y)), 'cars': int(len(set(g.tolist()))),
                'human_cars': int(len(set(g[w >= 3].tolist()))),
                'eval_grouped': eval_res, 'eval_car_level': eval_car,
                'prev_eval_grouped': old_eval_res, 'prev_eval_car_level': old_eval_car,
                'trained_at': ts()}
        json.dump(meta, open(os.path.join(DATA, 'series-model-relearn.json'), 'w'), ensure_ascii=False, indent=1)
    else:
        if not os.path.exists(model_path):
            log(cmd, 'Нет обученной модели — сначала запустите без --recognize-only')
            return
    m = np.load(model_path, allow_pickle=True)
    W, b, mu, sd = m['W'], m['b'], m['mu'], m['sd']
    classes = [str(c) for c in m['classes']]
    use_text = int(m['has_text'][0]) if 'has_text' in m.files else 0
    m_text = m['text_T'] if 'text_T' in m.files else np.zeros((0, 512), np.float32)
    m_tcls = [str(c) for c in m['text_classes']] if 'text_classes' in m.files else []
    # метрики для отчёта: берём из сохранённой меты или старого отчёта
    if eval_res is None:
        try:
            _meta = json.load(open(os.path.join(DATA, 'series-model-relearn.json'), encoding='utf-8'))
            eval_res = _meta.get('eval_grouped')
            eval_car = _meta.get('eval_car_level')
            old_eval_res = _meta.get('prev_eval_grouped')
            old_eval_car = _meta.get('prev_eval_car_level')
        except Exception:
            if _old_report and isinstance(_old_report.get('model'), dict):
                eval_res = _old_report['model'].get('eval_grouped')
                eval_car = _old_report['model'].get('eval_car_level')
                old_eval_res = _old_report['model'].get('prev_eval_grouped')
                old_eval_car = _old_report['model'].get('prev_eval_car_level')
    cars = [dict(r) for r in con.execute(
        'SELECT id, registry_no, series, series_source, year, year_confidence, body, body_source, notes FROM cars ORDER BY registry_no')]
    entries = []
    written = weak_n = no_photo = 0
    for c in cars:
        if c['series_source'] in HUMAN_SRC:
            continue
        yr = c.get('year')
        before = c['series']
        ps = picked.get(c['id'], [])
        if not ps:
            # даже без фото можно применить детерминированные правила
            # по году/кузову/заметкам — они не зависят от снимков
            target = None
            ns = series_from_notes(c.get('notes'))
            if len(ns) == 1:
                target = next(iter(ns))
            elif c.get('body') in ('sedan2', 'caravan3'):
                target = 'E1'
            elif yr is not None and int(yr) >= 1984:
                target = 'E2'
            elif yr is not None and int(yr) <= 1980:
                target = 'E1'
            if target and target != before:
                cur = con.execute("UPDATE cars SET series=?, series_source='ai', updated_at=? WHERE id=? "
                                  "AND COALESCE(series_source,'') NOT IN ('manual','human')",
                                  (target, ts(), c['id']))
                if cur.rowcount:
                    written += 1
                    con.execute("INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note) "
                                "VALUES (?,?,?,?,?,?,?,?)",
                                (ts(), c['id'], c['registry_no'], 'update', 'series', before, target,
                                 f'Серия определена по году/кузову/заметкам (без фото)'))
                    status = 'changed'
            elif target == before:
                status = 'same'
            else:
                weak_n += 1
                status = 'weak'
                entries.append({'registryNo': c['registry_no'], 'before': before, 'pred': 'неизвестно',
                                'conf': None, 'reason': 'нет фото', 'status': 'weak'})
            no_photo += 1
            continue
        feat_rows = []
        for p in ps:
            v = np.asarray(clip_res[p['url']], np.float32)
            parts = [v]
            if use_text and m_text.shape[1]:
                parts.append(zs_for(clip_unit(v), m_text, m_tcls, ['E1', 'E2']))
            parts.append(aux_series(c))
            feat_rows.append(np.concatenate(parts))
        pr = proba(W, b, mu, sd, np.stack(feat_rows))
        mean_pr = pr.mean(0)
        # ограничение поколения по году/кузову
        yr = c.get('year')
        allowed_idx = list(range(len(classes)))
        if yr is not None:
            if int(yr) >= 1984:
                allowed_idx = [i for i, cl in enumerate(classes) if cl == 'E2']
            elif int(yr) <= 1980:
                allowed_idx = [i for i, cl in enumerate(classes) if cl == 'E1']
        if c.get('body') in ('sedan2', 'caravan3'):
            allowed_idx = [i for i, cl in enumerate(classes) if cl == 'E1']
        if not allowed_idx:
            allowed_idx = list(range(len(classes)))
        sub = sorted([(float(mean_pr[i]), i) for i in allowed_idx], reverse=True)
        conf, k = sub[0]
        pred = classes[k]
        margin = conf - (float(mean_pr[sub[1][1]]) if len(sub) > 1 else 0.0)
        agree = int(sum(1 for row in pr if classes[int(row.argmax())] == pred)) / len(ps)
        before = c['series']
        # решающие правила по заметкам/кузову/году
        rule = None
        ns = series_from_notes(c.get('notes'))
        if len(ns) == 1:
            nser = next(iter(ns))
            if nser != pred:
                pred, conf, rule = nser, 0.95, 'notes'
        elif c.get('body') in ('sedan2', 'caravan3') and pred != 'E1':
            pred, conf, rule = 'E1', 0.95, 'body'
        elif yr is not None and int(yr) >= 1984 and pred != 'E2':
            pred, conf, rule = 'E2', 0.95, 'year'
        elif yr is not None and int(yr) <= 1980 and pred != 'E1':
            pred, conf, rule = 'E1', 0.95, 'year'
        if rule:
            can_apply = True
        else:
            can_apply = (
                (len(ps) >= 2 and conf >= 0.75 and margin >= 0.15 and agree >= 0.75)
                or (len(ps) == 1 and conf >= 0.85 and margin >= 0.30)
            )
        if can_apply and pred != before:
            cur = con.execute("UPDATE cars SET series=?, series_source='ai', updated_at=? WHERE id=? "
                              "AND COALESCE(series_source,'') NOT IN ('manual','human')",
                              (pred, ts(), c['id']))
            if cur.rowcount:
                written += 1
                con.execute("INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note) "
                            "VALUES (?,?,?,?,?,?,?,?)",
                            (ts(), c['id'], c['registry_no'], 'update', 'series', before, pred,
                             f'Серия распознана моделью (уверенность {round(conf*100)}%, фото {len(ps)})'))
        if pred == before:
            status = 'same'
        elif can_apply:
            status = 'changed'
        else:
            weak_n += 1
            status = 'weak'
            entries.append({'registryNo': c['registry_no'], 'before': before, 'pred': pred,
                            'conf': round(conf, 3), 'margin': round(margin, 3), 'photos': len(ps),
                            'reason': f'неуверенно: {pred} {round(conf*100)}%', 'status': 'weak'})
    con.commit(); con.close()
    report_model = {'model': 'CLIP ViT-B/32 + текстовые подсказки CLIP + год/кузов/заметки машины + softmax; ручные метки вес 10, авто 0.5; очистка псевдо-меток',
                    'eval_grouped': eval_res, 'eval_car_level': eval_car,
                    'prev_eval_grouped': old_eval_res, 'prev_eval_car_level': old_eval_car,
                    'trained_at': ts()}
    report = {'generatedAt': ts(), 'model': report_model,
              'updated': written, 'weak': weak_n, 'noPhoto': no_photo, 'entries': entries}
    with open(os.path.join(DATA, 'series-report.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    _improve = ''
    if _old_report is not None:
        _old_weak = _old_report.get('weak')
        if _old_weak is not None:
            _improve = f', было слабых {_old_weak}, стало {weak_n} (улучшение {_old_weak - weak_n})'
    _acc_imp = ''
    if eval_car is not None and old_eval_car is not None:
        def _d(a, b):
            return f'{a:.3f} -> {b:.3f} ({b - a:+.3f})'
        _acc_imp = (f'; проверка (было -> стало): машины {_d(old_eval_car["acc"], eval_car["acc"])}, '
                    f'ручные машины {_d(old_eval_car["human_acc"], eval_car["human_acc"])}')
    log(cmd, f'Готово: weak={weak_n}, записано={written}, без фото={no_photo}{_improve}{_acc_imp}; '
             f'проверка grouped={eval_res}, на уровне машины={eval_car}')

# ============================================================================
# 5. МУСОРНЫЕ ФОТО
# ============================================================================
def _resnet_for_url(url, res):
    v = res.get(url)
    if v is not None and np.any(v):
        return v
    p = image_path(url, allow_download=True)
    if not p:
        return None
    import cv2, torch, torchvision.models as tvm
    torch.set_num_threads(4)
    im = cv2.imread(p)
    if im is None:
        return None
    im = cv2.cvtColor(im, cv2.COLOR_BGR2RGB)
    im = cv2.resize(im, (224, 224), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    im = (im - np.array([0.485, 0.456, 0.406], np.float32)) / np.array([0.229, 0.224, 0.225], np.float32)
    m = tvm.resnet18(weights=tvm.ResNet18_Weights.IMAGENET1K_V1); m.fc = torch.nn.Identity(); m.eval()
    with torch.no_grad():
        e = m(torch.from_numpy(im.transpose(2, 0, 1))[None]).numpy()[0]
    e = (e / (np.linalg.norm(e) + 1e-9)).astype(np.float32)
    res[url] = e
    return e


def auc_score(y, p):
    """AUC (площадь под ROC) без sklearn: средние ранги при равных оценках."""
    y = np.asarray(y); p = np.asarray(p, np.float64)
    n1 = int((y == 1).sum()); n0 = int((y == 0).sum())
    if not n1 or not n0:
        return 0.0
    order = np.argsort(p, kind='mergesort')
    ranks = np.empty(len(p), np.float64)
    sp = p[order]
    i = 0
    while i < len(p):
        j = i
        while j + 1 < len(p) and sp[j + 1] == sp[i]:
            j += 1
        ranks[order[i:j + 1]] = (i + j) / 2.0 + 1.0
        i = j + 1
    return float((ranks[y == 1].sum() - n1 * (n1 + 1) / 2.0) / (n1 * n0))


def fit_logistic(X, y, C=10.0, epochs=1500, lr=5.0):
    """Логистическая регрессия (numpy), веса классов сбалансированы."""
    y = np.asarray(y, np.float64)
    n, d = X.shape
    pos = max(float(y.sum()), 1.0); neg = max(float(n - y.sum()), 1.0)
    cw = np.where(y == 1, n / (2.0 * pos), n / (2.0 * neg)).astype(np.float32)
    w = np.zeros(d, np.float32); b = 0.0
    # штраф согласован с C из sklearn: (1/n) * loss + (1/(2*C*n)) * ||w||^2
    l2 = 1.0 / (C * n)
    for _ in range(epochs):
        z = X @ w + b
        p = 1.0 / (1.0 + np.exp(-np.clip(z, -30, 30)))
        g = (p - y) * cw / n
        w -= lr * (X.T @ g + l2 * w)
        b -= lr * float(g.sum())
    return w, np.array([b], np.float32)


JUNK_META_SCALE = 0.1


def junk_meta_raw(r):
    url = str(r.get('url') or '')
    seg = url.strip('/').split('/')
    bucket = seg[1] if len(seg) > 1 and seg[0] == 'images' else (seg[0] if seg else '')
    caption = str(r.get('caption') or '')
    return (str(r.get('source') or r.get('car_source') or ''), str(r.get('kind') or ''), bucket,
            1.0 if caption else 0.0, 1.0 if 'nomerogram' in url else 0.0, min(len(caption), 200) / 200.0)


def junk_meta_vocab(raws):
    return {name: sorted({m[j] for m in raws}) for j, name in enumerate(('src', 'kind', 'bucket'))}


def junk_meta_features(raw, cats):
    row = []
    for j, name in enumerate(('src', 'kind', 'bucket')):
        vals = cats.get(name, [])
        row.extend([0.0] * len(vals))
        if raw[j] in vals:
            row[-(len(vals) - vals.index(raw[j]))] = 1.0
    row.extend([float(raw[3]), float(raw[4]), float(raw[5])])
    return np.asarray(row, dtype=np.float32)


def cmd_junk(recognize_only=False):
    cmd = 'junk'
    log(cmd, 'Старт: мусорные фото')
    _old_report = None
    try:
        with open(os.path.join(DATA, 'junk-model.json'), encoding='utf-8') as _f:
            _old_report = json.load(_f)
    except Exception:
        _old_report = None
    con = sqlite3.connect(DB); con.row_factory = sqlite3.Row
    rows = photo_rows(con)
    clip_res = load_clip()
    # Метка относится к конкретной записи фото/привязке, а не только к URL:
    # один и тот же файл может быть связан с разными карточками.
    latest = {}
    for lr in con.execute('SELECT * FROM photo_labels ORDER BY id ASC'):
        key = ('photo', lr['photo_id']) if lr['photo_id'] is not None else ('url', lr['url'])
        latest[key] = dict(lr)
    labels = list(latest.values())

    def junk_category(url):
        v = clip_res.get(url)
        if v is None or not np.any(v):
            return 'не похоже на Rekord'
        try:
            import junklab
            _, cat = junklab.explain_category(np.asarray(v, dtype=np.float32))
            return cat
        except Exception:
            return 'не похоже на Rekord'
    # Признаки: CLIP ViT-B/32 + метаданные источника/типа/папки.
    # Метаданные дают заметный прирост AUC при групповой проверке по машинам.
    meta_rows = {r['id']: dict(r) for r in con.execute(
        'SELECT p.id, p.url, p.kind, p.caption, p.car_id, c.source AS car_source '
        'FROM photos p LEFT JOIN cars c ON c.id = p.car_id')}
    meta_by_url = {}
    for mr in meta_rows.values():
        meta_by_url.setdefault(mr['url'], mr)
    samples, y, g = [], [], []
    miss = 0
    for r in labels:
        v = clip_res.get(r['url'])
        if v is None or not np.any(v):
            miss += 1
            continue
        mr = meta_rows.get(r['photo_id']) if r.get('photo_id') is not None else meta_by_url.get(r['url'])
        samples.append((clip_unit(v), bool(r['label'] == 'junk'), mr or r))
    cats = junk_meta_vocab([junk_meta_raw(mr) for _, _, mr in samples])
    X = []
    for v, is_junk, mr in samples:
        mv = junk_meta_features(junk_meta_raw(mr), cats) * JUNK_META_SCALE
        X.append(np.concatenate([v, mv]))
        y.append(1 if is_junk else 0)
    # car_id для группировки берём из метки/фото
    g = []
    for r in labels:
        v = clip_res.get(r['url'])
        if v is None or not np.any(v):
            continue
        mr = meta_rows.get(r['photo_id']) if r.get('photo_id') is not None else meta_by_url.get(r['url'])
        g.append(r.get('car_id') or (mr or {}).get('car_id') or ('url:' + r['url']))
    X = np.stack(X).astype(np.float32) if X else np.zeros((0, 512), np.float32)
    y = np.array(y, np.int64); g = np.array(g)
    log(cmd, f'меток={len(labels)}, использовано={len(y)} (мусор={int((y==1).sum())}, нужные={int((y==0).sum())}), без эмбеддинга={miss}')
    # групповая кросс-валидация по машинам (numpy, без sklearn)
    eval_res = None
    if len(y) >= 20 and 0 < y.sum() < len(y):
        ids = sorted(set(g.tolist())); random.Random(0).shuffle(ids)
        fold = {c: i % 5 for i, c in enumerate(ids)}
        fid = np.array([fold[c] for c in g])
        oof = np.zeros(len(y), np.float32)
        for f in range(5):
            tr = fid != f; te = ~tr
            if te.sum() == 0 or y[tr].min() == y[tr].max():
                continue
            w_, b_ = fit_logistic(X[tr], y[tr], C=10.0)
            oof[te] = 1.0 / (1.0 + np.exp(-np.clip(X[te] @ w_ + b_[0], -30, 30)))
        valid = (oof > 0)
        if valid.any():
            auc = auc_score(y[valid], oof[valid])
            METRIC_THRESHOLD = 0.75
            pred = (oof[valid] >= METRIC_THRESHOLD).astype(int)
            tp = int(((pred == 1) & (y[valid] == 1)).sum())
            fp = int(((pred == 1) & (y[valid] == 0)).sum())
            fn = int(((pred == 0) & (y[valid] == 1)).sum())
            tn = int(((pred == 0) & (y[valid] == 0)).sum())
            eval_res = {'threshold': METRIC_THRESHOLD, 'n': int(valid.sum()),
                        'nCars': int(len(ids)), 'folds': 5,
                        'auc': round(auc, 4),
                        'precisionJunk': round(tp / max(tp + fp, 1), 4),
                        'recallJunk': round(tp / max(tp + fn, 1), 4),
                        'accuracy': round(float((pred == y[valid]).mean()), 4),
                        'confusionMatrix': {'tp': tp, 'fp': fp, 'fn': fn, 'tn': tn},
                        'falsePositiveKeep': fp}
            log(cmd, f'проверка по машинам: {eval_res}')
    if not recognize_only:
        w_, b_ = fit_logistic(X, y, C=10.0)
        np.savez(os.path.join(DATA, 'junk-model-clip.npz'), w=w_.astype(np.float32),
                 b=b_.astype(np.float32), thr=np.array([0.5], np.float32),
                 meta_scale=np.array([JUNK_META_SCALE], np.float32),
                 cat_src=np.array(cats['src'], dtype=str),
                 cat_kind=np.array(cats['kind'], dtype=str),
                 cat_bucket=np.array(cats['bucket'], dtype=str))
        json.dump({'trainedAt': ts(), 'labels': len(labels), 'used': int(len(y)),
                   'junk': int((y == 1).sum()), 'keep': int((y == 0).sum()),
                   'features': 'CLIP ViT-B/32 (512) + метаданные источника/типа/папки', 'folds': 5,
                   'oofAuc': eval_res['auc'] if eval_res else None,
                   'oofAccuracy': eval_res['accuracy'] if eval_res else None,
                   'oofPrecisionJunk': eval_res['precisionJunk'] if eval_res else None,
                   'oofRecallJunk': eval_res['recallJunk'] if eval_res else None,
                   'foldAuc': eval_res['auc'] if eval_res else None,
                   'foldAccuracy': eval_res['accuracy'] if eval_res else None,
                   'foldPrecisionJunk': eval_res['precisionJunk'] if eval_res else None,
                   'foldRecallJunk': eval_res['recallJunk'] if eval_res else None,
                   'threshold': 0.75, 'recommendationOnly': True, 'eval': eval_res, 'model': 'логистическая регрессия (numpy)'},
                  open(os.path.join(DATA, 'junk-model.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    md = np.load(os.path.join(DATA, 'junk-model-clip.npz'))
    w, b = md['w'], float(md['b'][0])
    model_cats = None
    model_meta_scale = 0.0
    if 'cat_src' in md.files:
        model_cats = {'src': [str(x) for x in md['cat_src']],
                      'kind': [str(x) for x in md['cat_kind']],
                      'bucket': [str(x) for x in md['cat_bucket']]}
        model_meta_scale = float(md['meta_scale'][0]) if 'meta_scale' in md.files else JUNK_META_SCALE
    labeled_photo_ids = {int(r['photo_id']) for r in labels if r.get('photo_id') is not None}
    legacy_labeled_urls = {r['url'] for r in labels if r.get('photo_id') is None}
    now = ts()
    # Только рекомендации: модель не меняет disputed/hidden и не убирает фото
    # из карточек. Человек отдельно подтверждает мусор или оставляет фото нужным.
    skipped_labeled = 0
    hidden_total = con.execute("SELECT COUNT(*) FROM photos WHERE COALESCE(hidden, 0) = 1").fetchone()[0]
    disputed_total = con.execute("SELECT COUNT(*) FROM photos WHERE COALESCE(hidden, 0) = 0 AND COALESCE(disputed, 0) = 1").fetchone()[0]
    scores = []
    for r in rows:
        v = clip_res.get(r['url'])
        if v is None or not np.any(v):
            continue
        v = clip_unit(v)
        if model_cats:
            mr = meta_rows.get(r['id']) or meta_by_url.get(r['url']) or r
            v = np.concatenate([v, junk_meta_features(junk_meta_raw(mr), model_cats) * model_meta_scale])
        prob = float(1.0 / (1.0 + np.exp(-(float(v @ w) + b))))
        already_labeled = int(r['id']) in labeled_photo_ids or r['url'] in legacy_labeled_urls
        scores.append({'id': r['id'], 'car_id': r['car_id'], 'registry_no': r['registry_no'],
                       'url': r['url'], 'prob': round(prob, 4), 'disputed': bool(r['disputed']),
                       'attr_source': r['attr_source'], 'alreadyLabeled': already_labeled})
        if already_labeled:
            skipped_labeled += 1
    con.commit()
    with open(os.path.join(DATA, 'junk-scores.jsonl'), 'w', encoding='utf-8') as f:
        for s in scores:
            f.write(json.dumps(s, ensure_ascii=False) + '\n')
    # Рекомендации: только с высокой уверенностью; порог для рекомендации, не для действия.
    REC_THRESHOLD = 0.75
    # В очередь рекомендаций идут только неразмеченные и ещё не спорные фото.
    reviewable = [s for s in scores if not s['alreadyLabeled'] and not s['disputed']]
    candidates = sorted([s for s in reviewable if s['prob'] >= REC_THRESHOLD], key=lambda s: -s['prob'])
    uncertain = sorted([s for s in reviewable if 0.50 <= s['prob'] < REC_THRESHOLD], key=lambda s: -s['prob'])
    with open(os.path.join(DATA, 'junk-candidates.json'), 'w', encoding='utf-8') as f:
        json.dump({'generatedAt': now, 'recommendationThreshold': REC_THRESHOLD,
                   'note': 'Только рекомендации. Фото не скрываются и не снимаются с карточек автоматически.',
                   'candidates': candidates[:2000],
                   'uncertain': uncertain[:2000]}, f, ensure_ascii=False, indent=1)
    scan = {'total': len(rows), 'scored': len(scores), 'missing': len(rows) - len(scores),
            'recommendationThreshold': REC_THRESHOLD, 'threshold': REC_THRESHOLD,
            'autoThreshold': 0.50, 'candidates': len(candidates) + len(uncertain),
            'highConfidence': len(candidates), 'uncertain': len(uncertain),
            'added': len(candidates) + len(uncertain), 'restored': 0,
            'skippedKeep': skipped_labeled, 'skippedHidden': hidden_total, 'skippedDisputed': disputed_total,
            'newEmbed': None, 'seconds': None, 'autoRemovalDisabled': True}
    _improve = ''
    if _old_report is not None:
        _old_eval = _old_report.get('eval') or {}
        _new_eval = eval_res or {}
        parts = []
        for key, label in (('auc', 'AUC'), ('recallJunk', 'полнота мусора'), ('precisionJunk', 'точность мусора')):
            if _old_eval.get(key) is not None and _new_eval.get(key) is not None:
                parts.append(f'{label} {_old_eval[key]} -> {_new_eval[key]} (+{round(_new_eval[key] - _old_eval[key], 4)})')
        if parts:
            _improve = ', ' + '; '.join(parts)
        if _old_eval.get('falsePositiveKeep') is not None and _new_eval.get('falsePositiveKeep') is not None:
            _improve += f', ложных срабатываний {_old_eval["falsePositiveKeep"]} -> {_new_eval["falsePositiveKeep"]}'
    log(cmd, f'Готово: кандидатов={len(candidates)}, неуверенных={len(uncertain)}, порог={REC_THRESHOLD}{_improve}; проверка {eval_res}')
    with open(os.path.join(DATA, 'junk-job.json'), 'w', encoding='utf-8') as f:
        json.dump({'running': False, 'phase': 'done', 'label': 'Готово: модель обучена, рекомендации сформированы (без автоскрытия)',
                   'done': 1, 'total': 1, 'percent': 100, 'scan': scan, 'error': None,
                   'startedAt': now, 'finishedAt': now, 'updatedAt': now}, f, ensure_ascii=False, indent=1)
    con.close()
    log(cmd, f'Готово: оценено {len(scores)}, новых рекомендаций {len(candidates) + len(uncertain)} '
             f'(высокая вероятность {len(candidates)}, средняя {len(uncertain)}), '
             f'уже размечено пропущено {skipped_labeled}. Автоматических изменений фото нет.')


COMMANDS = {'photoattr': cmd_photoattr, 'color': cmd_color, 'body': cmd_body,
            'series': cmd_series, 'junk': cmd_junk}


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'all'
    write_diagnostics(cmd)
    ro = '--recognize-only' in sys.argv
    # очищаем лог
    if cmd != 'all':
        try: open(os.path.join(DATA, f'relabel-{cmd}.log'), 'w').close()
        except Exception: pass
    if cmd == 'all':
        for c in ('photoattr', 'color', 'body', 'series', 'junk'):
            try: open(os.path.join(DATA, f'relabel-{c}.log'), 'w').close()
            except Exception: pass
        for c in ('photoattr', 'color', 'body', 'series', 'junk'):
            try:
                COMMANDS[c](False)
            except Exception as e:
                log(c, f'ОШИБКА: {type(e).__name__}: {e}')
    elif cmd == 'recognize':
        # Только распознавание по готовым моделям (без переобучения) —
        # вызывается автоматически после импорта новых фото.
        for c in ('photoattr', 'color', 'body', 'series', 'junk'):
            try:
                COMMANDS[c](True)
            except Exception as e:
                log(c, f'ОШИБКА: {type(e).__name__}: {e}')
        cmd = 'all'
    elif cmd in COMMANDS:
        COMMANDS[cmd](ro)
    else:
        raise SystemExit('Команды: photoattr | color | body | series | junk | all | recognize')


if __name__ == '__main__':
    main()
