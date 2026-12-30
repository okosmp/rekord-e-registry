#!/usr/bin/env python3
"""Скачивает удалённые фото реестра в /tmp/rekord-imgs (кэш по md5 URL).

Запуск в фоне:
  python3 scratchpad/recheck_download.py [--workers=16]
Прогресс пишется в data/recheck-download.log.
"""
import sqlite3, hashlib, urllib.request, urllib.parse, os, sys, time, json
from concurrent.futures import ThreadPoolExecutor, as_completed

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.environ.get('REKORD_DATA_DIR') or os.path.join(ROOT, 'data')
if not os.path.isabs(DATA_DIR):
    DATA_DIR = os.path.join(ROOT, DATA_DIR)
DB = os.environ.get('REKORD_DB_PATH') or os.path.join(DATA_DIR, 'rekord-working.db')
if not os.path.isabs(DB):
    DB = os.path.join(ROOT, DB)
CACHE = os.environ.get('REKORD_IMG_CACHE') or os.path.join(DATA_DIR, 'img-cache')
LOG = os.path.join(DATA_DIR, 'recheck-download.log')
# Защита production-БД
PRODUCTION_DB = os.path.join(ROOT, 'data', 'rekord.db')
if os.path.realpath(DB) == os.path.realpath(PRODUCTION_DB) and os.environ.get('REKORD_ALLOW_WRITES') != '1':
    raise SystemExit('ОТКАЗ: recheck_download.py не должен работать с production data/rekord.db.')
os.makedirs(CACHE, exist_ok=True)

WORKERS = next((int(a.split('=')[1]) for a in sys.argv[1:] if a.startswith('--workers=')), 16)
PROXY = '--proxy' in sys.argv



def _msk_clock():
    return time.strftime('%H:%M:%S', time.gmtime(time.time() + 3 * 3600))

def log(msg):
    line = f'[{_msk_clock()}] {msg}'
    print(line, flush=True)
    try:
        with open(LOG, 'a', encoding='utf-8') as f:
            f.write(line + '\n')
    except Exception:
        pass


def cache_path(url):
    return os.path.join(CACHE, hashlib.md5(url.encode()).hexdigest() + '.jpg')


def fetch(url, timeout=25):
    req = urllib.request.Request(url, headers={
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
        'Referer': 'https://nomerogram.ru/' if 'nomerogram' in url else url,
    })
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read(15 * 1024 * 1024 + 1)
    if not data or len(data) < 500:
        raise ValueError('empty')
    if len(data) > 15 * 1024 * 1024:
        raise ValueError('too large')
    return data


def download_one(url):
    dst = cache_path(url)
    if os.path.exists(dst) and os.path.getsize(dst) > 0:
        return (url, True, 'cache')
    try:
        data = fetch(url)
    except Exception as e1:
        try:
            if PROXY or 'nomerogram' in url:
                p = 'https://wsrv.nl/?url=' + urllib.parse.quote(url, safe='')
                data = fetch(p, 35)
            else:
                raise e1
        except Exception as e2:
            return (url, False, str(e1)[:80] + ' | ' + str(e2)[:80])
    try:
        with open(dst, 'wb') as f:
            f.write(data)
        return (url, True, len(data))
    except Exception as e:
        return (url, False, str(e)[:80])


def main():
    con = sqlite3.connect(DB)
    urls = [r[0] for r in con.execute("SELECT DISTINCT url FROM photos WHERE url NOT LIKE '/images/%' AND url IS NOT NULL AND url <> ''")]
    con.close()
    todo = [u for u in urls if not (os.path.exists(cache_path(u)) and os.path.getsize(cache_path(u)) > 0)]
    log(f'remote urls={len(urls)} need={len(todo)} workers={WORKERS} proxy={PROXY}')
    t0 = time.time()
    ok = fail = 0
    errors = []
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        futs = {ex.submit(download_one, u): u for u in todo}
        for i, f in enumerate(as_completed(futs), 1):
            u, good, info = f.result()
            if good:
                ok += 1
            else:
                fail += 1
                if len(errors) < 30:
                    errors.append({'url': u, 'err': info})
            if i % 250 == 0 or i == len(todo):
                log(f'{i}/{len(todo)} ok={ok} fail={fail} {time.time()-t0:.0f}s')
    res = {'total': len(urls), 'needed': len(todo), 'ok': ok, 'fail': fail,
           'errors': errors, 'seconds': round(time.time() - t0, 1)}
    with open(os.path.join(ROOT, 'data', 'recheck-download.json'), 'w', encoding='utf-8') as f:
        json.dump(res, f, ensure_ascii=False, indent=1)
    log(f'DONE ok={ok} fail={fail} in {time.time()-t0:.0f}s')


if __name__ == '__main__':
    main()
