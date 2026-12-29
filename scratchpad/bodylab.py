#!/usr/bin/env python3
"""Распознавание кузова Opel Rekord E: обучение и прогон по базе.

Признаки: CLIP ViT-B/32 эмбеддинги (data/junk-emb.npz, 512) + ResNet18
эмбеддинги (scratchpad/body_dataset/embed_v5.npz). Классификатор — softmax
регрессия с весами меток (ручные метки важнее, PlatesMania — надёжнее
остальных сайтов). Несколько фото машины усредняются.

  python3 scratchpad/bodylab.py train       # обучить модель, сохранить отчёт и предсказания
  python3 scratchpad/bodylab.py apply       # записать уверенные предсказания (не ручные метки)
  python3 scratchpad/bodylab.py apply --conf=0.8

Запись в базу — только для не ручных меток, когда модель уверена
(порог 0.8), у машины есть хотя бы 2 фото и они согласны между собой.
Остальные расхождения попадают в отчёт как «слабые» — их проверяет человек.
"""
import os, sys, json, sqlite3, time, re
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, 'data/rekord.db')
V5 = os.path.join(ROOT, 'scratchpad/body_dataset/embed_v5.npz')
JEMB = os.path.join(ROOT, 'data/junk-emb.npz')
MODEL = os.path.join(ROOT, 'scratchpad/body_model.npz')
META = os.path.join(ROOT, 'scratchpad/body_model.json')
REPORT = os.path.join(ROOT, 'data/body-report.json')
PRED = os.path.join(ROOT, 'data/body-predictions.json')
CLASSES = ['sedan2', 'sedan4', 'caravan5', 'caravan3']
DOORS = {'sedan2': 2, 'sedan4': 4, 'caravan3': 3, 'caravan5': 5}
CONF_MIN = 0.75
MIN_PHOTOS = 2
MIN_AGREE = 0.75

# Явное указание кузова в описании источника (профиль форума, архив Drom, отзыв,
# заголовок Auto.RIA). Используется как решающее правило: такие записи часто
# были помечены моделью/импортом неверно.
NOTES_PATTERNS = [
    r'Авто по профилю:[^.]{0,200}',
    r'Архив Drom\.ru:[^.]{0,120}',
    r'Drom\.ru отзыв:[^.]{0,120}',
    r'AUTO\.RIA[^.]{0,200}',
    r'Drive2(?:\.ru)?:[^.]{0,200}',
]


def body_from_notes(notes):
    n = notes or ''
    found = set()
    for pat in NOTES_PATTERNS:
        for m in re.finditer(pat, n):
            s = m.group(0).lower()
            is_wagon = bool(re.search(r'универсал|caravan|3-дв|5-дв', s))
            sedan = bool(re.search(r'седан|sedan|4-дв|4 дв', s))
            coupe = bool(re.search(r'купе|2-дв|2 дв', s))
            if is_wagon and not sedan and not coupe:
                found.add('caravan3' if re.search(r'3-дв|3 дв|трёхдвер|трехдвер', s) else 'caravan5')
            elif coupe and not is_wagon:
                found.add('sedan2')
            elif sedan and not is_wagon and not coupe:
                found.add('sedan4')
    return found


def load_features():
    V = np.load(V5, allow_pickle=True)
    E, G, Y, S, B, U = V['E'], V['G'], V['Y'], V['S'], V['B'], [str(u) for u in V['U']]
    J = np.load(JEMB, allow_pickle=True)
    jidx = {str(u): i for i, u in enumerate(J['urls'])}
    JE = J['E']
    C = np.empty((len(U), JE.shape[1]), np.float32)
    for i, u in enumerate(U):
        C[i] = JE[jidx[u]]
    # объединяем CLIP (вес 0.7) и ResNet18 (вес 0.3)
    F = np.concatenate([C * 0.7, E * 0.3], 1).astype(np.float32)
    return F, G, Y, S, B, U


def label_weights(S, B):
    w = np.ones(len(S), np.float32)
    for i in range(len(S)):
        if str(B[i]) in ('human', 'manual'):
            w[i] = 1.0
        elif str(S[i]) == 'platesmania':
            w[i] = 0.8
        else:
            w[i] = 0.25
    return w


def fit_softmax(X, y, w, balance=0.6, epochs=400, lr=0.5, l2=0.05):
    n, dd = X.shape
    k = len(CLASSES)
    idx = {c: i for i, c in enumerate(CLASSES)}
    Yh = np.zeros((n, k), np.float32)
    for i, t in enumerate(y):
        Yh[i, idx[str(t)]] = 1
    w = w.astype(np.float32).copy()
    w = w / w.sum() * n
    cnt = np.array([(y == c).sum() for c in CLASSES], np.float32)
    cw = (1.0 / np.maximum(cnt, 1)) ** balance
    cw /= cw.mean()
    for i, t in enumerate(y):
        w[i] *= cw[idx[str(t)]]
    W = np.zeros((dd, k), np.float32)
    b = np.zeros(k, np.float32)
    for _ in range(epochs):
        z = X @ W + b
        z -= z.max(1, keepdims=True)
        p = np.exp(z)
        p /= p.sum(1, keepdims=True)
        W -= lr * (X.T @ ((p - Yh) * w[:, None]) / n + l2 * W)
        b -= lr * ((p - Yh) * w[:, None]).mean(0)
    return W, b


def predict_proba(model, X):
    Z = (X.astype(np.float32) - model['mu']) / model['sd']
    z = Z @ model['W'] + model['b']
    z -= z.max(1, keepdims=True)
    p = np.exp(z)
    p /= p.sum(1, keepdims=True)
    return p


def eval_holdout(F, G, Y, S, B, balance=0.6):
    cars = sorted(set(G.tolist()))
    rng = np.random.default_rng(7)
    def lab(c):
        m = G == c
        return (str(Y[m][0]), 'human' if str(B[m][0]) in ('human', 'manual') else 'auto')
    hold = set()
    for key in set(lab(c) for c in cars):
        grp = [c for c in cars if lab(c) == key]
        if len(grp) >= 4:
            hold.update(rng.choice(grp, size=max(1, int(round(len(grp) * 0.25))), replace=False).tolist())
    te = np.array([g in hold for g in G]); tr = ~te
    w = label_weights(S[tr], B[tr])
    mu = F[tr].mean(0); sd = F[tr].std(0) + 1e-6
    W, b = fit_softmax((F[tr] - mu) / sd, Y[tr], w, balance=balance)
    p = predict_proba({'W': W, 'b': b, 'mu': mu, 'sd': sd}, F[te])
    gte, yte, bte = G[te], Y[te], B[te]
    out = {}
    for name, mask in (('all', np.ones(len(gte), bool)),
                       ('human', np.isin(bte, ['human', 'manual'])),
                       ('auto', ~np.isin(bte, ['human', 'manual']))):
        ok = n = 0
        per = {}
        for c in set(gte[mask].tolist()):
            ii = gte == c
            pr = p[ii].mean(0)
            pred = CLASSES[int(pr.argmax())]
            true = str(yte[ii][0])
            n += 1
            ok += (pred == true)
            per.setdefault(true, [0, 0]); per[true][1] += 1; per[true][0] += (pred == true)
        out[name] = {'acc': round(ok / max(n, 1), 3), 'ok': int(ok), 'n': int(n),
                     'perClass': {k: {'ok': int(v[0]), 'n': int(v[1])} for k, v in per.items()}}
    return out


def car_all_photos_junk(car_id):
    """Все фото машины помечены как мусор (disputed=1) — кузов не трогаем."""
    import sqlite3
    con = sqlite3.connect(DB)
    rows = con.execute('SELECT disputed FROM photos WHERE car_id = ?', (car_id,)).fetchall()
    con.close()
    if not rows:
        return False
    return all((r[0] or 0) == 1 for r in rows)


def generation_rule(probs, classes, car):
    """E2 (год >= 1982, серия E2) не имел 2-дверного седана и 3-дверного универсала."""
    series = str(car['series'] or '')
    year = car['year']
    is_e2 = series == 'E2' or (series != 'E1' and year and int(year) >= 1982)
    if is_e2:
        keep = [i for i, c in enumerate(classes) if c in ('sedan4', 'caravan5')]
    else:
        keep = list(range(len(classes)))
    sub = [(float(probs[i]), i) for i in keep]
    sub.sort(reverse=True)
    conf, k = sub[0]
    return classes[k], conf


def train():
    F, G, Y, S, B, U = load_features()
    print('фото:', len(Y), 'машин:', len(set(G.tolist())), flush=True)
    ev = eval_holdout(F, G, Y, S, B)
    print('холдаут:', json.dumps({k: v['acc'] for k, v in ev.items()}, ensure_ascii=False), flush=True)
    w = label_weights(S, B)
    mu = F.mean(0); sd = F.std(0) + 1e-6
    W, b = fit_softmax((F - mu) / sd, Y, w, balance=0.6)
    model = {'W': W, 'b': b, 'mu': mu, 'sd': sd, 'classes': np.array(CLASSES)}
    np.savez(MODEL, **model)
    meta = {
        'examples': int(len(Y)), 'cars': int(len(set(G.tolist()))),
        'human_cars': int(len(set(G[np.isin(B, ['human', 'manual'])].tolist()))),
        'assumption': 'ручные метки — эталон; PlatesMania вес 0.8; остальные сайты вес 0.25',
        'features': 'CLIP ViT-B/32 (0.7) + ResNet18 (0.3), 1024 признака',
        'model': 'softmax regression, balance=0.6',
        'holdout': ev,
        'classes': CLASSES, 'trained_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
    }
    json.dump(meta, open(META, 'w'), ensure_ascii=False, indent=1)

    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    cars = [dict(r) for r in conn.execute("SELECT * FROM cars ORDER BY registry_no")]
    by_id = {c['id']: c for c in cars}
    car_idx = {}
    for i, cid in enumerate(G.tolist()):
        car_idx.setdefault(cid, []).append(i)
    p_all = predict_proba(model, F)
    entries = []
    stats = {'total': len(cars), 'evaluated': 0, 'same': 0, 'changed': 0, 'weak': 0, 'noPhoto': 0, 'notesRule': 0}
    for c in cars:
        idx = car_idx.get(c['id'], [])
        if not idx:
            stats['noPhoto'] += 1
            entries.append({'id': c['id'], 'registryNo': c['registry_no'], 'before': c['body'],
                            'pred': None, 'conf': None, 'status': 'no-photo', 'source': c['source'],
                            'bodySource': c['body_source']})
            continue
        stats['evaluated'] += 1
        pr = p_all[idx].mean(0)
        pred, conf = generation_rule(pr, CLASSES, c)
        # сколько фото машины согласно с итоговым предсказанием
        agree = int(sum(1 for i in idx if CLASSES[int(p_all[i].argmax())] == pred))
        rule = None
        # явный текст источника важнее визуальной догадки
        from_notes = body_from_notes(c.get('notes'))
        if len(from_notes) == 1 and c.get('body_source') not in ('human', 'manual'):
            note_body = next(iter(from_notes))
            if note_body != c['body']:
                pred, conf, rule = note_body, 0.95, 'notes'
                agree = max(agree, 1)
        e = {'id': c['id'], 'registryNo': c['registry_no'], 'before': c['body'],
             'pred': pred, 'conf': round(conf, 3), 'source': c['source'],
             'bodySource': c['body_source'], 'photos': len(idx),
             'agree': agree, 'agreeRatio': round(agree / len(idx), 2),
             'written': False}
        if rule:
            e['rule'] = rule
        can_apply = rule == 'notes' or (conf >= CONF_MIN and len(idx) >= MIN_PHOTOS and agree / len(idx) >= MIN_AGREE)
        if car_all_photos_junk(c['id']):
            can_apply = False
            e['allJunk'] = True
        e['canApply'] = can_apply
        if pred == c['body']:
            e['status'] = 'same'
            stats['same'] += 1
        elif can_apply:
            e['status'] = 'changed'
            stats['changed'] += 1
            if rule == 'notes':
                stats['notesRule'] += 1
        else:
            e['status'] = 'weak'
            stats['weak'] += 1
        entries.append(e)
    report = {'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
              'model': meta, 'confMin': CONF_MIN, 'applied': False, 'written': 0,
              'stats': stats, 'entries': entries}
    json.dump(report, open(REPORT, 'w'), ensure_ascii=False, indent=1)
    json.dump({'stats': stats, 'entries': entries}, open(PRED, 'w'), ensure_ascii=False)
    print('итог:', stats, flush=True)
    # разбивка изменений
    from collections import Counter
    ch = Counter((e['before'], e['pred']) for e in entries if e['status'] == 'changed')
    print('изменения (было→стало):', dict(ch), flush=True)


def apply(conf_min):
    report = json.load(open(REPORT))
    if 'entries' not in report:
        print('нет отчёта'); return
    report['applied'] = False
    conn = sqlite3.connect(DB)
    written = 0
    ts = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    for e in report['entries']:
        if e.get('status') not in ('changed', 'weak'): continue
        if not e.get('pred') or (e.get('conf') or 0) < conf_min: continue
        if e.get('rule') != 'notes':
            if (e.get('photos') or 0) < MIN_PHOTOS or (e.get('agreeRatio') or 0) < MIN_AGREE: continue
        row = conn.execute("SELECT body, body_source FROM cars WHERE id=?", (e['id'],)).fetchone()
        if not row: continue
        if row[1] in ('manual', 'human'): continue
        if car_all_photos_junk(e['id']): continue
        if row[0] == e['pred']: continue
        conn.execute("UPDATE cars SET body=?, doors=?, body_source='ai', updated_at=? WHERE id=?",
                     (e['pred'], DOORS[e['pred']], ts, e['id']))
        conn.execute("INSERT INTO changes (ts, car_id, registry_no, action, field, old_value, new_value, note) VALUES (?,?,?,?,?,?,?,?)",
                     (ts, e['id'], e['registryNo'], 'update', 'body', e['before'], e['pred'],
                      (f"Кузов по тексту источника: {e['pred']}" if e.get('rule') == 'notes'
                       else f"Модель кузова (уверенность {round((e.get('conf') or 0)*100)}%)")))
        e['written'] = True
        e['status'] = 'changed'
        written += 1
    conn.commit()
    report['applied'] = True
    report['confMin'] = conf_min
    report['written'] = written
    json.dump(report, open(REPORT, 'w'), ensure_ascii=False, indent=1)
    print('записано:', written)


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'train'
    if cmd == 'train':
        train()
    elif cmd == 'apply':
        cm = next((float(a.split('=')[1]) for a in sys.argv[2:] if a.startswith('--conf=')), CONF_MIN)
        apply(cm)
    else:
        print('команды: train | apply [--conf=0.7]')
