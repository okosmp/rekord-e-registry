#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# ============================================================================
# Номерограм — повторный локальный сбор для машин, где данные не нашлись
# ============================================================================
#
# Что делает:
#   1. Находит nomerogram-local-progress.json (папка data рядом со скриптом
#      или в проекте; можно указать --data-dir).
#   2. Берёт из него только машины со статусом не "found" (46 шт.).
#   3. Заново ищет их на nomerogram.ru и собирает данные, объявления и большие
#      фото (страницы /e/...).
#   4. Обновляет эти записи в nomerogram-local-progress.json и
#      nomerogram-local-results.json. Остальные найденные машины не меняются.
#   5. Перед записью делает копии: *.before-retry.json.
#
# Установка (если ещё не ставили):
#   pip install playwright
#   Chromium не нужен: используется установленный Microsoft Edge.
#
# Запуск:
#   python nomerogram-retry.py
#   python nomerogram-retry.py --list               # только показать список
#   python nomerogram-retry.py --plate RE-1977-555  # только одна машина
#   python nomerogram-retry.py --limit 5
#   python nomerogram-retry.py --data-dir C:\Users\auz57\data
#
# Совет: перед запуском отключите сон компьютера.
# Прогресс сохраняется после каждой машины. Если прервать скрипт, при
# следующем запуске он снова возьмёт только те машины, где статус не "found".
#
# Результат: nomerogram-local-results.json (все 1544 машины).
# Передайте его обратно для импорта.
# ============================================================================

import argparse
import json
import os
import re
import shutil
import sys
import time
from datetime import datetime
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# ---------- пути (заполняются в main) ----------
DATA_DIR = None
RESULTS_PATH = None
PROGRESS_PATH = None

# ---------- параметры ----------
DELAY_SEC = 2.0          # пауза между машинами
AD_DELAY_SEC = 1.5       # пауза между объявлениями
PAGE_TIMEOUT_MS = 30000  # таймаут загрузки страницы
SEARCH_ATTEMPTS = 2      # число попыток для одной машины (сон/сбой сети)

CYR_TO_LATIN = {
    "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M",
    "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T",
    "У": "Y", "Х": "X",
}
LATIN_TO_CYR = {v: k for k, v in CYR_TO_LATIN.items()}

AD_DOMAINS = re.compile(r"drom\.ru|avito\.ru|auto\.ru|drive2\.ru|cars\.ru|youla\.ru|cian\.ru|bibika\.ru|am\.ru|carprice\.ru|tutu\.ru|vk\.com|ok\.ru", re.I)


def ts() -> str:
    return datetime.now().isoformat(timespec="seconds")


def fmt_duration(seconds: float) -> str:
    seconds = max(0, int(seconds))
    h = seconds // 3600
    m = (seconds % 3600) // 60
    s = seconds % 60
    if h > 0:
        return f"{h}ч {m:02d}м {s:02d}с"
    if m > 0:
        return f"{m}м {s:02d}с"
    return f"{s}с"


def log(msg: str) -> None:
    print(f"[{datetime.now().strftime('%H:%M:%S')}] {msg}", flush=True)


def log_detail(label: str, value) -> None:
    if value is None or value == "":
        return
    print(f"       {label}: {str(value)[:200]}", flush=True)


def canon_plate(raw) -> str:
    if not raw:
        return ""
    s = str(raw).upper()
    s = re.sub(r"[^0-9A-ZА-ЯЁ]", "", s)
    out = []
    for ch in s:
        if "A" <= ch <= "Z":
            out.append(LATIN_TO_CYR.get(ch, ch))
        else:
            out.append(ch)
    return "".join(out)


def sleep(sec: float) -> None:
    time.sleep(sec)


def load_json(path: Path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


# ---------- браузер ----------
browser = None
page = None
playwright = None


def init_browser() -> None:
    global browser, page, playwright
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("ОШИБКА: playwright не установлен.")
        print("Установите: pip install playwright")
        print("Установка Chromium не нужна: используется Microsoft Edge.")
        sys.exit(1)

    log("Запуск браузера...")
    playwright = sync_playwright().start()
    browser = playwright.chromium.launch(
        channel="msedge",
        headless=True,
        args=[
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-blink-features=AutomationControlled",
            "--disable-dev-shm-usage",
            "--window-size=1280,800",
        ],
    )
    context = browser.new_context(
        user_agent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        locale="ru-RU",
        viewport={"width": 1280, "height": 800},
        extra_http_headers={"Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7"},
    )
    page = context.new_page()
    page.set_default_timeout(PAGE_TIMEOUT_MS)

    # маскируем автоматизацию
    page.add_init_script("""
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
        window.chrome = { runtime: {} };
        Object.defineProperty(navigator, 'plugins', { get: () => [1,2,3,4,5] });
        Object.defineProperty(navigator, 'languages', { get: () => ['ru-RU','ru','en-US','en'] });
    """)

    log("Браузер запущен.")


def close_browser() -> None:
    global browser, playwright
    if browser is not None:
        browser.close()
        browser = None
    if playwright is not None:
        playwright.stop()
        playwright = None


def is_real_ad_link(href: str) -> bool:
    """Отсекаем ссылки-мусор (vin.drom, YouTube, общий VK-канал и т.п.)."""
    if not href:
        return False
    try:
        from urllib.parse import urlparse, parse_qs
        u = urlparse(href)
        host = (u.netloc or "").lower()
        path = (u.path or "").lower()
        qs = parse_qs(u.query or "")
    except Exception:
        return False
    if "nomerogram.ru" in host:
        return False
    # Сервисные/нерелевантные домены
    if host in ("vin.drom.ru", "www.drom.ru", "drom.ru", "youtube.com", "www.youtube.com",
                "t.me", "play.google.com", "apps.apple.com", "appgallery.huawei.com",
                "www.rustore.ru", "rustore.ru"):
        return False
    # VK/OK: берём только конкретные посты/фото/альбомы, не общий профиль
    if host in ("vk.com", "www.vk.com", "m.vk.com"):
        # конкретный пост: /wall-123_456 или ?w=wall-123_456
        if re.search(r"/wall-?\d+_\d+", path):
            return True
        if any(re.search(r"wall-?\d+_\d+", str(v)) for vals in qs.values() for v in vals):
            return True
        # конкретное фото/альбом/видео/топик
        if re.search(r"/(photo|album|video|topic|market)-?\d+_\d+", path):
            return True
        # ссылка с id/photo параметром
        if "z=" in (u.query or "").lower() or "w=" in (u.query or "").lower():
            return True
        # общий профиль/канал (vk.com/nomerogram и т.п.) — не берём
        return False
    if host in ("ok.ru", "www.ok.ru", "m.ok.ru"):
        # конкретный пост/тема/фото
        if re.search(r"/(topic|photo|group/.+/topic|profile/.+/status)", path):
            return True
        return False
    # drom: только реальные страницы объявлений/авто
    if "drom.ru" in host:
        if not (re.search(r"/\d+\.html", path) or "/opel/" in path or "/rekord/" in path or "/auto/" in path):
            return False
    # слишком короткий путь — скорее всего главная/раздел
    if len(path) < 6:
        return False
    return True


# ---------- сбор данных со страницы ----------
def collect_page_data(url: str) -> dict:
    result = {
        "url": url,
        "ok": False,
        "title": "",
        "plate": "",
        "photos": [],
        "adLinks": [],
        "photoPages": [],
        "allLinks": [],
        "text": "",
        "fields": {},
        "html": "",
    }
    try:
        page.goto(url, wait_until="networkidle", timeout=PAGE_TIMEOUT_MS)
        sleep(1.0)
        solve_altcha_if_present()
        # прокрутка для lazy-load фото — несколько шагов, чтобы подгрузились все data-src/data-srcset
        try:
            for step in range(5):
                page.evaluate(f"window.scrollTo(0, document.body.scrollHeight * {step+1} / 5)")
                sleep(0.4)
            page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
            sleep(1.0)
            page.evaluate("window.scrollTo(0, 0)")
            sleep(0.5)
        except Exception:
            pass
        result["url"] = page.url
        result["title"] = page.title()
        result["html"] = page.content()
        result["ok"] = True

        title_match = re.search(r"Номер\s+([A-ZА-Я0-9\s-]+)", result["title"], re.I)
        if title_match:
            result["plate"] = canon_plate(title_match.group(1))

        # фото (оригиналы из srcset, data-атрибутов и ссылок на фото)
        photos = page.evaluate('''() => {
            const out = [];
            document.querySelectorAll('img').forEach(img => {
                // srcset: берём ВСЕ кандидаты (2x, 3x, w) — чтобы не потерять большие
                if (img.srcset) {
                    img.srcset.split(',').forEach(s => {
                        const parts = s.trim().split(/\\s+/);
                        if (parts[0]) out.push(parts[0]);
                    });
                }
                // data-srcset: nomerogram хранит большие фото (2x) именно здесь
                const ds = img.getAttribute('data-srcset') || img.dataset.srcset;
                if (ds) {
                    ds.split(',').forEach(s => {
                        const parts = s.trim().split(/\\s+/);
                        if (parts[0]) out.push(parts[0]);
                    });
                }
                const main = img.src || img.dataset.src || img.dataset.lazySrc || img.dataset.original || img.getAttribute('data-src') || '';
                if (main) out.push(main);
                for (const k of ['data-src', 'data-lazy-src', 'data-original', 'data-full', 'data-large', 'data-zoom', 'data-href']) {
                    const v = img.getAttribute(k);
                    if (v) out.push(v);
                }
            });
            // ссылки, ведущие на фото
            document.querySelectorAll('a[href]').forEach(a => {
                if (/s\\.nomerogram\\.ru.*\\.jpe?g/i.test(a.href)) out.push(a.href);
            });
            // background-image в style
            document.querySelectorAll('[style*="background"]').forEach(el => {
                const m = (el.getAttribute('style') || '').match(/url\\(["']?([^"')]+)["']?\\)/i);
                if (m) out.push(m[1]);
            });
            return out.filter(s => /s\.nomerogram\.ru/i.test(s));
        }''')
        photo_set = set()
        for p in photos or []:
            clean = str(p).split("?")[0]
            if "s.nomerogram.ru/photo/" in clean.lower() and clean not in photo_set:
                photo_set.add(clean)
                result["photos"].append(clean)
        # Также ищем в HTML все URL фото nomerogram
        for m in re.finditer(r"https?://s\.nomerogram\.ru/photo/[^\"'\s<>]+\.jpe?g", result["html"], re.I):
            clean = m.group(0).split("?")[0]
            if clean not in photo_set:
                photo_set.add(clean)
                result["photos"].append(clean)
        # og:image и twitter:image
        for m in re.finditer(r'<meta[^>]+(?:property|name)="(?:og:image|twitter:image)"[^>]+content="([^"]+)"', result["html"], re.I):
            clean = m.group(1).split("?")[0]
            if "s.nomerogram.ru/photo/" in clean.lower() and clean not in photo_set:
                photo_set.add(clean)
                result["photos"].append(clean)

        # все ссылки (включая iframes)
        links = page.evaluate('''() => {
            const out = [];
            document.querySelectorAll('a[href]').forEach(a => out.push({href: a.href, text: (a.textContent || '').trim().slice(0,200)}));
            document.querySelectorAll('iframe').forEach(f => {
                try {
                    f.contentDocument && f.contentDocument.querySelectorAll('a[href]').forEach(a => out.push({href: a.href, text: (a.textContent || '').trim().slice(0,200)}));
                } catch(e) {}
            });
            return out;
        }''')
        seen_links = set()
        for l in links or []:
            href = l.get("href")
            if not href or href in seen_links:
                continue
            seen_links.add(href)
            item = {"href": href, "text": l.get("text", "")}
            result["allLinks"].append(item)
            if AD_DOMAINS.search(href) and "nomerogram.ru" not in href and is_real_ad_link(href):
                result["adLinks"].append(item)
            # ссылки на объявления nomerogram (внутренние /e/...): собираем их как отдельные страницы фото
            if re.search(r"nomerogram\.ru/e/", href) and href != url and href != result["url"] and href not in [x.get("href") for x in result["adLinks"]]:
                if href not in result["photoPages"]:
                    result["photoPages"].append(href)
        # Запасной поиск ссылок на страницы отдельных фото /e/... прямо в HTML
        # (на странице /n/... это <a class="ng-item" href="https://www.nomerogram.ru/e/...">)
        for m in re.finditer(r'https?://(?:www\.)?nomerogram\.ru/e/[A-Za-z0-9-]+/?', result["html"], re.I):
            href = m.group(0)
            if href.rstrip("/") != result["url"].rstrip("/") and href not in result["photoPages"]:
                result["photoPages"].append(href)

        result["text"] = page.evaluate("() => document.body ? document.body.innerText : ''") or ""

        # JSON-LD структурированные данные
        ld_blocks = re.findall(r'<script[^>]+type="application/ld\+json"[^>]*>(.*?)</script>', result["html"], re.I | re.S)
        result["jsonLd"] = []
        for b in ld_blocks:
            try:
                result["jsonLd"].append(json.loads(b))
            except Exception:
                result["jsonLd"].append(b.strip()[:2000])

        # Таблицы на странице (ключ-значение)
        tables = page.evaluate('''() => {
            const out = [];
            document.querySelectorAll('table').forEach(t => {
                const rows = [];
                t.querySelectorAll('tr').forEach(tr => {
                    const cells = Array.from(tr.querySelectorAll('td,th')).map(c => (c.innerText||'').trim());
                    if (cells.length) rows.push(cells);
                });
                if (rows.length) out.push(rows);
            });
            return out;
        }''')
        result["tables"] = tables or []
        # dl/dt/dd списки
        dl = page.evaluate('''() => {
            const out = [];
            document.querySelectorAll('dl').forEach(d => {
                const items = [];
                let cur = null;
                d.querySelectorAll('dt,dd').forEach(el => {
                    if (el.tagName === 'DT') { cur = {key: (el.innerText||'').trim(), value: ''}; items.push(cur); }
                    else if (cur) { cur.value = (el.innerText||'').trim(); }
                });
                if (items.length) out.push(items);
            });
            return out;
        }''')
        result["definitionLists"] = dl or []

        text = result["text"]
        # год
        ym = re.search(r"год\s*(?:выпуска|производства|изготовления)?[:\s]*(\d{4})", text, re.I)
        if ym:
            result["fields"]["year"] = int(ym.group(1))
        if "year" not in result["fields"]:
            ym2 = re.search(r"Opel\s+Rekord\s+(\d{4})", text, re.I)
            if ym2:
                result["fields"]["year"] = int(ym2.group(1))
        # пробег
        mm = re.search(r"пробег[:\s]*([\d\s]+)\s*км", text, re.I)
        if mm:
            result["fields"]["mileage"] = int(mm.group(1).replace(" ", ""))
        # цена
        pm = re.search(r"цена[:\s]*([\d\s]+)\s*(?:руб|₽|р\.)", text, re.I)
        if pm:
            result["fields"]["price"] = int(pm.group(1).replace(" ", ""))
        if "price" not in result["fields"]:
            pm2 = re.search(r"(\d[\d\s]{2,})\s*руб", text, re.I)
            if pm2:
                val = int(pm2.group(1).replace(" ", ""))
                if 100 < val < 100000000:
                    result["fields"]["price"] = val
        # регион
        rm = re.search(r"(Республика\s+[А-ЯЁ][а-яё\-]+(?:,\s*[А-ЯЁ][а-яё\-]+)?|[А-ЯЁ][а-яё\-]+(?:ская|ая)?\s+(?:область|край|округ)(?:,\s*[А-ЯЁ][а-яё\-]+)?)", text, re.I)
        if rm:
            result["fields"]["region"] = rm.group(1).strip().rstrip(',')
        # модель
        modm = re.search(r"(?:марка|модель|автомобиль)[:\s]*([A-Za-zА-Яа-яЁё0-9\s\-]{3,40})", text, re.I)
        if modm:
            result["fields"]["model"] = modm.group(1).strip()
        # цвет
        cm = re.search(r"цвет[:\s]*([А-Яа-яЁё\- ]{3,30})", text, re.I)
        if cm:
            result["fields"]["color"] = cm.group(1).strip()
        # кузов
        bm = re.search(r"кузов[:\s]*([А-Яа-яЁёA-Za-z0-9\- ]{3,30})", text, re.I)
        if bm:
            result["fields"]["body"] = bm.group(1).strip()
        # двигатель / объём
        em = re.search(r"(?:двигатель|мотор|объ[её]м)[:\s]*([\d.,]+)\s*(?:л|см|куб)", text, re.I)
        if em:
            result["fields"]["engine"] = em.group(1)
        # мощность
        pwm = re.search(r"(\d+)\s*(?:л\.?с\.?|лс|hp|кВт)", text, re.I)
        if pwm:
            result["fields"]["power"] = int(pwm.group(1))
        # VIN / номер кузова
        vinm = re.search(r"(?:VIN|ВИН|номер кузова|кузов)[:\s]*([A-HJ-NPR-Z0-9]{10,17})", text, re.I)
        if vinm:
            result["fields"]["vin"] = vinm.group(1)
        # дата объявления
        dm = re.search(r"(?:дата|опубликовано|добавлено)[:\s]*(\d{1,2}[\.\-/]\d{1,2}[\.\-/]\d{2,4})", text, re.I)
        if dm:
            result["fields"]["date"] = dm.group(1)

        # Распаковка таблиц/dl в fields (если ключ известен)
        known_keys = {
            "год": "year", "год выпуска": "year", "год производства": "year",
            "пробег": "mileage", "цена": "price", "цвет": "color",
            "кузов": "body", "тип кузова": "body", "двигатель": "engine",
            "объём": "engine", "объем": "engine", "мощность": "power",
            "регион": "region", "город": "region", "модель": "model",
            "марка": "model", "vin": "vin", "вин": "vin",
        }
        for table in result["tables"]:
            for row in table:
                if len(row) >= 2:
                    key = row[0].lower().strip().rstrip(":")
                    val = row[1].strip()
                    if key in known_keys and val:
                        fk = known_keys[key]
                        if fk not in result["fields"]:
                            # привести тип
                            if fk in ("year", "mileage", "price", "power"):
                                nm = re.search(r"\d+", val.replace(" ", ""))
                                if nm:
                                    result["fields"][fk] = int(nm.group(0))
                            else:
                                result["fields"][fk] = val
        for dl in result["definitionLists"]:
            for item in dl:
                key = item.get("key", "").lower().strip().rstrip(":")
                val = item.get("value", "").strip()
                if key in known_keys and val:
                    fk = known_keys[key]
                    if fk not in result["fields"]:
                        if fk in ("year", "mileage", "price", "power"):
                            nm = re.search(r"\d+", val.replace(" ", ""))
                            if nm:
                                result["fields"][fk] = int(nm.group(0))
                        else:
                            result["fields"][fk] = val

    except Exception as err:
        result["error"] = str(err)
        result["ok"] = False

    return result


# ---------- решение ALTCHA-капчи ----------
def solve_altcha_if_present(timeout_ms: int = 60000) -> bool:
    """Если текущая страница — ALTCHA-капча, решаем её (PoW в браузере) и ждём редиректа."""
    def is_captcha() -> bool:
        try:
            if "/captcha/" in (page.url or ""):
                return True
        except Exception:
            pass
        try:
            html = (page.content() or "").lower()
            if "altcha" in html or "я не робот" in html:
                return True
        except Exception:
            pass
        return False

    if not is_captcha():
        return True

    log("  Обнаружена ALTCHA-капча, решаю...")
    # кликаем виджет/чекбокс (включая shadow DOM)
    try:
        page.evaluate("""() => {
            const w = document.querySelector('altcha-widget');
            if (w && w.shadowRoot) {
                const cb = w.shadowRoot.querySelector('input, button, [role="checkbox"], [role="button"]');
                if (cb) { cb.click(); return 'clicked-inner'; }
            }
            if (w) { try { w.click(); } catch(e){} return 'clicked-widget'; }
            const nodes = Array.from(document.querySelectorAll('*')).filter(e => (e.textContent||'').trim() === 'Я не робот');
            if (nodes.length) { nodes[0].click(); return 'clicked-text'; }
            return 'none';
        }""")
    except Exception:
        pass
    for sel in ['altcha-widget', 'text=Я не робот', 'input[type="checkbox"]']:
        try:
            loc = page.locator(sel).first
            if loc.count() > 0:
                try:
                    loc.click(timeout=2000)
                except Exception:
                    pass
        except Exception:
            pass

    # ждём, пока виджет заполнит скрытое поле altcha
    token_deadline = time.time() + 30.0
    while time.time() < token_deadline:
        try:
            if "/captcha/" not in (page.url or ""):
                break
            token = page.evaluate("() => (document.querySelector('input[name=\"altcha\"]')||{}).value || ''")
            if token:
                break
        except Exception:
            pass
        # повторный клик, если не решилось
        try:
            page.evaluate("""() => {
                const w = document.querySelector('altcha-widget');
                if (w && w.shadowRoot) {
                    const cb = w.shadowRoot.querySelector('input, button, [role="checkbox"], [role="button"]');
                    if (cb && !cb.checked) { cb.click(); }
                }
            }""")
        except Exception:
            pass
        sleep(0.5)

    # отправляем форму
    try:
        page.evaluate("""() => {
            const f = document.querySelector('form');
            const inp = document.querySelector('input[name="altcha"]');
            if (f && inp && inp.value) { try { f.requestSubmit(); } catch(e){ try { f.submit(); } catch(e2){} } }
            document.querySelectorAll('button[type="submit"], input[type="submit"], button').forEach(b => {
                const t = (b.textContent||'').toLowerCase();
                if (t.includes('продолж') || t.includes('провер') || t.includes('отправ') || t.includes('искать')) { try { b.click(); } catch(e){} }
            });
        }""")
    except Exception:
        pass
    for sel in ['button[type="submit"]', 'input[type="submit"]', 'button:has-text("Продолжить")', 'button:has-text("Проверить")']:
        try:
            loc = page.locator(sel).first
            if loc.count() > 0:
                try:
                    loc.click(timeout=2000)
                except Exception:
                    pass
        except Exception:
            pass

    # ждём редиректа
    deadline = time.time() + timeout_ms / 1000.0
    while time.time() < deadline:
        try:
            if "/captcha/" not in (page.url or ""):
                break
        except Exception:
            pass
        sleep(1.0)
    try:
        page.wait_for_load_state("domcontentloaded", timeout=PAGE_TIMEOUT_MS)
    except Exception:
        pass
    try:
        page.wait_for_load_state("networkidle", timeout=15000)
    except Exception:
        pass
    sleep(1.5)

    solved = "/captcha/" not in (page.url or "")
    if solved:
        log(f"  Капча решена → {page.url}")
    else:
        log("  Капча не решена (остаёмся на странице капчи)")
    return solved


def _canon(s):
    return re.sub(r'[^A-Z0-9]', '', str(s).upper())

def _plate_latin(plate):
    t = plate.upper().replace(' ', '')
    for cyr, lat in CYR_TO_LATIN.items():
        t = t.replace(cyr, lat)
    return re.sub(r'[^A-Z0-9]', '', t)

def search_by_plate(plate: str) -> dict:
    result = {"found": False, "url": None, "method": None, "error": None}
    target_canon = _plate_latin(plate)

    # Метод 1: форма поиска
    try:
        clean = plate.replace(" ", "")
        m = re.match(r"^([АВЕКМНОРСТУХ])(\d{3,4})([АВЕКМНОРСТУХ]{2})(\d{2,3})$", clean)
        if m:
            series1, number, series2, region = m.groups()
            page.goto("https://nomerogram.ru/", wait_until="domcontentloaded", timeout=PAGE_TIMEOUT_MS)
            try:
                page.wait_for_load_state("networkidle", timeout=10000)
            except Exception:
                pass
            sleep(1.0)
            solve_altcha_if_present()
            for sel, val in [('input[name="series1"]', series1),
                            ('input[name="number"]', number),
                            ('input[name="series2"]', series2), ('input[name="region"]', region)]:
                try:
                    page.fill(sel, val, timeout=3000)
                    try:
                        page.dispatch_event(sel, 'input')
                    except Exception:
                        pass
                    try:
                        page.dispatch_event(sel, 'change')
                    except Exception:
                        pass
                except Exception:
                    pass
            # разблокировать кнопку поиска (на случай, если JS-валидация не сработала)
            try:
                page.evaluate("""() => {
                    const f = document.querySelector('form[data-carplate-form]');
                    if (f) { f.querySelectorAll('input,button').forEach(el => { el.disabled = false; }); }
                }""")
            except Exception:
                pass
            sleep(0.8)

            submitted = False
            # Кликаем и ждём навигацию (если будет редирект на страницу номера)
            for sel in ['[data-search-btn]', 'button[type="submit"]', 'input[type="submit"]',
                        'button.search', 'button:has-text("Искать")', 'button:has-text("Найти")',
                        'button:has-text("Поиск")', 'form button', 'form input[type=submit]']:
                try:
                    btn = page.locator(sel).first
                    if btn.count() == 0:
                        continue
                    try:
                        with page.expect_navigation(wait_until="domcontentloaded", timeout=15000):
                            btn.click(timeout=2000)
                    except Exception:
                        # Навигации могло не быть (результаты на той же странице) — просто кликаем
                        try:
                            btn.click(timeout=2000)
                        except Exception:
                            pass
                    submitted = True
                    break
                except Exception:
                    continue
            if not submitted:
                try:
                    with page.expect_navigation(wait_until="domcontentloaded", timeout=15000):
                        page.press('input[name="region"]', 'Enter')
                    submitted = True
                except Exception:
                    try:
                        page.press('input[name="region"]', 'Enter')
                        submitted = True
                    except Exception:
                        pass

            # Если навигации не было — пробуем отправить форму напрямую
            if "/n/" not in page.url and "/e/" not in page.url:
                try:
                    page.evaluate("""() => {
                        const f = document.querySelector('form[data-carplate-form]');
                        if (f) { try { f.requestSubmit(); } catch(e) { try { f.submit(); } catch(e2){} } }
                    }""")
                except Exception:
                    pass
                try:
                    page.wait_for_load_state("domcontentloaded", timeout=PAGE_TIMEOUT_MS)
                except Exception:
                    pass
                try:
                    page.wait_for_load_state("networkidle", timeout=15000)
                except Exception:
                    pass
                sleep(2.0)

            try:
                page.wait_for_load_state("domcontentloaded", timeout=PAGE_TIMEOUT_MS)
            except Exception:
                pass
            try:
                page.wait_for_load_state("networkidle", timeout=15000)
            except Exception:
                pass
            sleep(2.5)
            solve_altcha_if_present()
            try:
                print(f"    [debug] URL после поиска: {page.url}", flush=True)
                _links = page.evaluate("""() => Array.from(document.querySelectorAll('a[href*="/e/"], a[href*="/n/"]')).length""")
                print(f"    [debug] ссылок /e|/n: {_links}", flush=True)
            except Exception:
                pass

            current_url = page.url
            if ("/e/" in current_url or "/n/" in current_url):
                try:
                    page.wait_for_load_state("networkidle", timeout=5000)
                except Exception:
                    pass
                try:
                    html = page.content()
                except Exception:
                    html = ""
                if target_canon and (target_canon in _canon(html) or plate.replace(' ', '') in html.replace(' ', '')):
                    result["found"] = True
                    result["url"] = current_url
                    result["method"] = "form-submit"
                    return result

            try:
                page.wait_for_load_state("networkidle", timeout=5000)
            except Exception:
                pass
            links = []
            for _ in range(5):
                try:
                    links = page.evaluate("""() => Array.from(document.querySelectorAll('a[href*="/e/"], a[href*="/n/"]')).map(a => ({href: a.href, text: (a.innerText || a.textContent || '').trim()}))""")
                    break
                except Exception:
                    sleep(1.0)
            chosen = None
            for l in links or []:
                href = l.get("href") or ""
                txt = l.get("text") or ""
                if "/e/" not in href and "/n/" not in href:
                    continue
                if _plate_latin(txt) == target_canon or target_canon in _plate_latin(txt):
                    chosen = href
                    break
            if not chosen:
                for l in links or []:
                    href = l.get("href") or ""
                    low = href.lower()
                    if target_canon.lower() in low:
                        chosen = href
                        break
            if not chosen and links and len(links) == 1:
                chosen = links[0].get("href")
            if chosen:
                result["found"] = True
                result["url"] = chosen
                result["method"] = "form-submit-link"
                return result
    except Exception as err:
        result["error"] = f"form: {err}"

    # Метод 2: DuckDuckGo
    try:
        query = f'site:nomerogram.ru "{plate}"'
        from urllib.parse import quote
        page.goto(f"https://duckduckgo.com/?q={quote(query)}", wait_until="domcontentloaded", timeout=PAGE_TIMEOUT_MS)
        try:
            page.wait_for_load_state("networkidle", timeout=10000)
        except Exception:
            pass
        sleep(2.0)
        html = page.content()
        link_match = re.search(r"nomerogram\.ru/(?:e|n)/[A-Za-z0-9-]+", html)
        if link_match:
            result["found"] = True
            result["url"] = "https://" + link_match.group(0)
            result["method"] = "duckduckgo"
            return result
    except Exception as err:
        if not result["error"]:
            result["error"] = f"ddg: {err}"

    # Метод 3: прямой URL
    try:
        latin_plate = plate
        for cyr, lat in CYR_TO_LATIN.items():
            latin_plate = latin_plate.replace(cyr, lat)
        latin_plate = re.sub(r"\s+", "", latin_plate).lower()
        page.goto(f"https://nomerogram.ru/n/{latin_plate}/", wait_until="domcontentloaded", timeout=PAGE_TIMEOUT_MS)
        try:
            page.wait_for_load_state("networkidle", timeout=10000)
        except Exception:
            pass
        sleep(1.5)
        solve_altcha_if_present()
        if "/n/" in page.url:
            try:
                html = page.content()
            except Exception:
                html = ""
            if ("s.nomerogram.ru/photo" in html or "c.nomerogram.ru" in html
                    or "Фотографии" in html or "Объявления" in html
                    or "Пробег" in html or "Год выпуска" in html):
                result["found"] = True
                result["url"] = page.url
                result["method"] = "direct-n"
                return result
    except Exception:
        pass

    return result


# ---------- сбор данных с объявления ----------
def collect_ad_data(ad_url: str, single_main: bool = False) -> dict:
    result = {"url": ad_url, "ok": False, "title": "", "text": "", "fields": {}, "photos": []}
    try:
        page.goto(ad_url, wait_until="networkidle", timeout=PAGE_TIMEOUT_MS)
        sleep(1.5)
        solve_altcha_if_present()
        try:
            page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
        except Exception:
            pass
        sleep(1.0)
        result["ok"] = True
        result["title"] = page.title()
        # Пропускаем мёртвые страницы (404 и т.п.) — не собираем фото/поля с них
        if re.search(r"не существует|404|не найден|страница не найдена", result["title"], re.I):
            result["dead"] = True
            result["text"] = page.evaluate("() => document.body ? document.body.innerText : ''") or ""
            return result
        result["text"] = page.evaluate("() => document.body ? document.body.innerText : ''") or ""
        html = page.content()
        result["html"] = html

        # og:image / twitter:image (часто там лежит полноразмерное фото)
        for m in re.finditer(r'<meta[^>]+(?:property|name)="(?:og:image|twitter:image)"[^>]+content="([^"]+)"', html, re.I):
            clean = m.group(1).split("?")[0]
            if not re.search(r"\.(jpe?g|png|webp|gif)(\?|$)", clean, re.I):
                continue
            if re.search(r"logo|icon|avatar|banner|sprite|flag|404|counter|tiktok|youtube|telegram|odnoklassniki|favicon|gstatic|yadro", clean, re.I):
                continue
            if len(clean) < 30:
                continue
            if clean not in (result.get("_og", []) or []):
                result.setdefault("_og", []).append(clean)

        imgs = page.evaluate('''() => {
            const out = [];
            document.querySelectorAll('img').forEach(img => {
                // srcset: берём ВСЕ кандидаты (2x, 3x, w) — чтобы не потерять большие
                if (img.srcset) {
                    img.srcset.split(',').forEach(s => {
                        const parts = s.trim().split(/\\s+/);
                        if (parts[0]) out.push(parts[0]);
                    });
                }
                // data-srcset: nomerogram хранит большие фото (2x) именно здесь
                const ds = img.getAttribute('data-srcset') || img.dataset.srcset;
                if (ds) {
                    ds.split(',').forEach(s => {
                        const parts = s.trim().split(/\\s+/);
                        if (parts[0]) out.push(parts[0]);
                    });
                }
                const main = img.src || img.dataset.src || img.dataset.lazySrc || img.dataset.original || img.getAttribute('data-src') || '';
                if (main) out.push(main);
                for (const k of ['data-src', 'data-lazy-src', 'data-original', 'data-full', 'data-large', 'data-zoom', 'data-href']) {
                    const v = img.getAttribute(k);
                    if (v) out.push(v);
                }
            });
            document.querySelectorAll('a[href]').forEach(a => {
                if (/\\.(jpe?g|png|webp|gif)(\\?|$)/i.test(a.href)) out.push(a.href);
            });
            return out;
        }''')
        photo_set = set()
        for img in imgs or []:
            clean = str(img).split("?")[0]
            # Только реальные фото объявлений: файлы изображений, не UI-элементы
            if not re.search(r"\.(jpe?g|png|webp|gif)(\?|$)", clean, re.I):
                continue
            if re.search(r"logo|icon|avatar|banner|sprite|flag|404|counter|tiktok|youtube|telegram|odnoklassniki|favicon|gstatic|yadro|c\.nomerogram\.ru|img-add-photo|empty\.gif", clean, re.I):
                continue
            if len(clean) < 30:
                continue
            if clean not in photo_set:
                photo_set.add(clean)
                result["photos"].append(clean)
        # og:image / twitter:image — добавляем в photos
        for clean in result.get("_og", []) or []:
            if clean not in photo_set:
                photo_set.add(clean)
                result["photos"].append(clean)
        # Все URL s.nomerogram.ru/photo из HTML страницы
        for m in re.finditer(r"https?://s\.nomerogram\.ru/photo/[^\"'\s<>]+\.jpe?g", html, re.I):
            clean = m.group(0).split("?")[0]
            if clean not in photo_set:
                photo_set.add(clean)
                result["photos"].append(clean)
        # Для страницы отдельного фото /e/... берём только главное (большое) фото —
        # первое s.nomerogram.ru/photo/ в DOM. Остальные — миниатюры и «похожие» фото.
        if single_main:
            main_photos = [u for u in result["photos"] if "s.nomerogram.ru/photo/" in u.lower()]
            result["photos"] = [main_photos[0]] if main_photos else []

        text = result["text"]
        ym = re.search(r"(?:год выпуска|год производства|год)[:\s]*(\d{4})", text, re.I)
        if ym:
            result["fields"]["year"] = int(ym.group(1))
        mm = re.search(r"пробег[:\s]*([\d\s]+)\s*км", text, re.I)
        if mm:
            result["fields"]["mileage"] = int(mm.group(1).replace(" ", ""))
        pm = re.search(r"([\d\s]+)\s*(?:руб|₽|р\.|рублей)", text, re.I)
        if pm:
            val = int(pm.group(1).replace(" ", ""))
            if 1000 < val < 100000000:
                result["fields"]["price"] = val
        em = re.search(r"(?:двигатель|мотор|объём|объем)[:\s]*([\d.,]+)\s*(?:л|см)", text, re.I)
        if em:
            result["fields"]["engine"] = em.group(1)
        pwm = re.search(r"(\d+)\s*(?:л\.?с\.?|лс|hp|кВт)", text, re.I)
        if pwm:
            result["fields"]["power"] = int(pwm.group(1))

    except Exception as err:
        result["error"] = str(err)
        result["ok"] = False

    return result

# ---------- основная часть ----------
def find_data_dir(explicit: str):
    candidates = []
    if explicit:
        candidates.append(Path(explicit))
    env = os.environ.get("NOMEROGRAM_DATA_DIR")
    if env:
        candidates.append(Path(env))
    here = Path(__file__).resolve().parent
    candidates += [
        here / "data",
        here.parent / "data",
        Path.cwd() / "data",
        Path.cwd(),
        Path.home() / "data",
    ]
    seen = set()
    for c in candidates:
        try:
            c = c.expanduser().resolve()
        except Exception:
            continue
        if c in seen:
            continue
        seen.add(c)
        if (c / "nomerogram-local-progress.json").exists() or (c / "nomerogram-local-results.json").exists():
            return c
    return None


def backup_once(path: Path) -> None:
    if not path.exists():
        return
    bak = path.with_name(path.stem + ".before-retry" + path.suffix)
    if not bak.exists():
        shutil.copy2(path, bak)
        log(f"Сохранена резервная копия: {bak}")


def restart_browser() -> None:
    close_browser()
    init_browser()


def save_results(progress) -> None:
    entries = list(progress.get("results", {}).values())
    report = {
        "generatedAt": ts(),
        "method": "local-browser (Playwright, Russian IP)",
        "totals": {
            "processed": len(entries),
            "found": sum(1 for e in entries if e.get("status") == "found"),
            "notFound": sum(1 for e in entries if e.get("status") == "not-found"),
            "errors": sum(1 for e in entries if e.get("status") == "error"),
            "photos": sum(len(e.get("photos") or []) for e in entries),
            "adLinks": sum(len(e.get("adLinks") or []) for e in entries),
        },
        "entries": entries,
    }
    save_json(RESULTS_PATH, report)
    log(f"Сохранено: {len(entries)} записей")


def main() -> None:
    global DATA_DIR, RESULTS_PATH, PROGRESS_PATH

    parser = argparse.ArgumentParser(description="Nomerogram local retry collector (only missed cars)")
    parser.add_argument("--data-dir", default="", help="папка с nomerogram-local-progress.json / nomerogram-local-results.json")
    parser.add_argument("--limit", type=int, default=0, help="только первые N машин")
    parser.add_argument("--plate", default="", help="только одна машина: госномер или registryNo")
    parser.add_argument("--attempts", type=int, default=SEARCH_ATTEMPTS, help="число попыток на машину (по умолчанию 2)")
    parser.add_argument("--list", action="store_true", help="только показать список машин и выйти")
    args = parser.parse_args()

    print("=" * 70)
    print("  НОМЕРОГРАМ — повторный сбор (только ненайденные машины)")
    print("=" * 70)
    print()

    DATA_DIR = find_data_dir(args.data_dir)
    if DATA_DIR is None:
        print("ОШИБКА: не найден nomerogram-local-progress.json или nomerogram-local-results.json.")
        print("Положите скрипт рядом с папкой data (или укажите --data-dir C:\\Users\\auz57\\data).")
        sys.exit(1)
    RESULTS_PATH = DATA_DIR / "nomerogram-local-results.json"
    PROGRESS_PATH = DATA_DIR / "nomerogram-local-progress.json"
    log(f"Папка данных: {DATA_DIR}")

    # Загружаем прогресс. Если его нет, берём записи из results.
    progress = None
    if PROGRESS_PATH.exists():
        try:
            progress = load_json(PROGRESS_PATH)
        except Exception as err:
            log(f"Не удалось прочитать прогресс: {err}")
            progress = None
    if progress is None:
        if RESULTS_PATH.exists():
            log("Файл прогресса не найден — беру записи из результатов.")
            report = load_json(RESULTS_PATH)
            entries_list = report.get("entries", [])
            progress = {"completed": [], "results": {}}
            for e in entries_list:
                cid = e.get("carId")
                if cid:
                    progress["results"][cid] = e
                    progress["completed"].append(cid)
            log("Прогресс будет сохранён в nomerogram-local-progress.json.")
        else:
            print("ОШИБКА: нет файлов nomerogram-local-progress.json и nomerogram-local-results.json.")
            sys.exit(1)

    all_results = progress.setdefault("results", {})
    completed = progress.setdefault("completed", [])
    log(f"Записей в прогрессе: {len(all_results)}")

    missed = [e for e in all_results.values() if e.get("status") != "found"]
    log(f"Машин со статусом не 'found': {len(missed)}")
    if args.plate:
        needle = re.sub(r"\s+", "", args.plate).upper()
        missed = [e for e in missed
                  if needle in (e.get("plate") or "").replace(" ", "").upper()
                  or needle == (e.get("registryNo") or "").upper()]
        log(f"Фильтр --plate: {len(missed)} машин")
    if args.limit > 0:
        missed = missed[:args.limit]

    if args.list:
        print()
        print("Список машин для повторного сбора:")
        for n, e in enumerate(missed, 1):
            print(f"  {n:2d}. {e.get('registryNo')} | {e.get('plate')} | год={e.get('year')} | {e.get('status')}")
        print()
        print(f"Всего: {len(missed)}")
        return

    if not missed:
        log("Не найдено машин для повторного сбора — все записи уже со статусом 'found'.")
        save_results(progress)
        return

    backup_once(PROGRESS_PATH)
    backup_once(RESULTS_PATH)

    attempts = max(1, args.attempts)
    init_browser()

    processed = 0
    found = 0
    not_found = 0
    errors = 0
    total_photos = 0
    total_ads = 0
    run_start = time.time()
    machine_times = []

    def build_entry(target) -> dict:
        return {
            "carId": target["carId"],
            "registryNo": target["registryNo"],
            "plate": target["plate"],
            "year": target.get("year"),
            "body": target.get("body"),
            "series": target.get("series"),
            "color": target.get("color"),
            "processedAt": ts(),
            "status": "pending",
            "nomerogramUrl": None,
            "searchMethod": None,
            "photos": [],
            "adLinks": [],
            "adData": [],
            "fields": {},
            "text": "",
            "notes": [],
        }

    try:
        for i, target in enumerate(missed):
            idx = i + 1
            machine_start = time.time()
            print("-" * 70)
            log(f"[{idx}/{len(missed)}] {target['plate']} ({target['registryNo']}) год={target.get('year')} {target.get('body') or ''}")

            entry = build_entry(target)

            for attempt in range(1, attempts + 1):
                if attempt > 1:
                    log(f"  Попытка {attempt}/{attempts}...")
                entry = build_entry(target)
                try:
                    log("  Поиск страницы...")
                    search = search_by_plate(target["plate"])

                    if not search["found"]:
                        entry["status"] = "not-found"
                        entry["notes"].append("Страница не найдена на nomerogram.ru")
                        log("  ✗ Не найдено")
                        if search.get("error"):
                            log("  Ошибка поиска: " + search["error"])
                        if attempt < attempts:
                            log("  Повторная попытка через несколько секунд...")
                            sleep(4.0)
                            continue
                        not_found += 1
                        break

                    entry["nomerogramUrl"] = search["url"]
                    entry["searchMethod"] = search["method"]
                    log(f"  ✓ Найдено: {search['url']} (метод: {search['method']})")

                    log("  Сбор данных со страницы...")
                    page_data = collect_page_data(search["url"])
                    if not page_data.get("ok"):
                        raise RuntimeError("не удалось загрузить страницу номера")
                    entry["photos"] = page_data["photos"]
                    entry["adLinks"] = page_data["adLinks"]
                    entry["photoPages"] = page_data.get("photoPages", [])
                    entry["fields"] = page_data["fields"]
                    entry["text"] = (page_data["text"] or "")[:5000]
                    entry["title"] = page_data["title"]

                    log(f"  Фото: {len(entry['photos'])}")
                    log(f"  Ссылки на фото (/e/): {len(entry['photoPages'])}")
                    log(f"  Ссылки на объявления: {len(entry['adLinks'])}")
                    if entry["fields"]:
                        log("  Извлечённые поля:")
                        for k, v in entry["fields"].items():
                            log_detail(k, v)

                    entry.setdefault("photoPageData", [])
                    if entry.get("photoPages"):
                        log(f"  Переход по {len(entry['photoPages'])} страницам отдельных фото...")
                        for j, pp in enumerate(entry["photoPages"]):
                            log(f"    [{j+1}/{len(entry['photoPages'])}] {pp}")
                            sleep(AD_DELAY_SEC)
                            ppd = collect_ad_data(pp, single_main=True)
                            ppd_slim = {"url": ppd.get("url"), "ok": ppd.get("ok"), "dead": ppd.get("dead"), "photos": ppd.get("photos", []), "error": ppd.get("error")}
                            entry["photoPageData"].append(ppd_slim)
                            if ppd.get("ok"):
                                new_here = 0
                                for u in ppd.get("photos", []):
                                    if u not in entry["photos"]:
                                        entry["photos"].append(u)
                                        new_here += 1
                                if new_here:
                                    log(f"      + большое фото ({new_here})")
                            else:
                                log(f"      x Ошибка: {ppd.get('error')}")

                    if entry["adLinks"]:
                        log(f"  Переход по {len(entry['adLinks'])} ссылкам на объявления...")
                        for j, ad in enumerate(entry["adLinks"]):
                            log(f"    [{j+1}/{len(entry['adLinks'])}] {ad['href']}")
                            sleep(AD_DELAY_SEC)
                            ad_data = collect_ad_data(ad["href"])
                            entry["adData"].append(ad_data)
                            if ad_data["ok"]:
                                log(f"      ✓ Загружено: {str(ad_data['title'])[:80]}")
                                log(f"      Фото на странице объявления: {len(ad_data['photos'])}")
                                total_ads += 1
                            else:
                                log(f"      ✗ Ошибка: {ad_data.get('error')}")

                    entry["status"] = "found"
                    total_photos += len(entry["photos"])
                    found += 1
                    break

                except Exception as err:
                    entry["status"] = "error"
                    entry["notes"].append(f"Ошибка (попытка {attempt}): {err}")
                    log(f"  ✗ ОШИБКА: {err}")
                    if attempt < attempts:
                        log("  Перезапуск браузера и ещё одна попытка...")
                        try:
                            restart_browser()
                        except Exception as err2:
                            log(f"  Не удалось перезапустить браузер: {err2}")
                        sleep(5.0)
                        continue
                    errors += 1
                    break

            progress["results"][target["carId"]] = entry
            if target["carId"] not in completed:
                completed.append(target["carId"])
            save_json(PROGRESS_PATH, progress)

            processed += 1
            machine_elapsed = time.time() - machine_start
            machine_times.append(machine_elapsed)
            avg_per = sum(machine_times) / len(machine_times)
            remaining = len(missed) - processed
            eta_sec = remaining * (avg_per + DELAY_SEC)
            elapsed_total = time.time() - run_start
            log(f"  Прогресс: {processed}/{len(missed)} (найдено: {found}, не найдено: {not_found}, ошибок: {errors})")
            log(f"  Время: прошло {fmt_duration(elapsed_total)}, на эту машину {fmt_duration(machine_elapsed)}, осталось ~{fmt_duration(eta_sec)}")

            if i < len(missed) - 1:
                sleep(DELAY_SEC)

    finally:
        close_browser()
        try:
            save_results(progress)
        except Exception as err:
            log(f"Не удалось сохранить результаты: {err}")

    print()
    print("=" * 70)
    print("  ИТОГИ ПОВТОРНОГО СБОРА")
    print("=" * 70)
    print(f"  Обработано:     {processed}")
    print(f"  Найдено:        {found}")
    print(f"  Не найдено:     {not_found}")
    print(f"  Ошибок:         {errors}")
    print(f"  Фото собрано:   {total_photos}")
    print(f"  Объявлений:     {total_ads}")
    print(f"  Затрачено времени: {fmt_duration(time.time() - run_start)}")
    print()
    print(f"  Результат: {RESULTS_PATH}")
    print(f"  Прогресс:  {PROGRESS_PATH}")
    totals = progress.get("results", {})
    nf = sum(1 for e in totals.values() if e.get("status") == "found")
    print(f"  Всего в файле: {len(totals)} машин, найдено: {nf}")
    print()
    print("Передайте файл nomerogram-local-results.json обратно для импорта.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nПрервано пользователем.")
        close_browser()
        sys.exit(1)
    except Exception as err:
        print("КРИТИЧЕСКАЯ ОШИБКА:", err)
        close_browser()
        sys.exit(1)
