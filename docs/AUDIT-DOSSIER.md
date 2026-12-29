# Досье проекта «Реестр Opel Rekord E» — для внешнего аудита

Снимок состояния: **7 декабря 2026**, рабочая копия в `/workspace/chats/1c58288e6b6a5237754e0972`.
Все числа ниже получены прямыми запросами к `data/rekord.db` и к рабочему дереву, а не взяты из документации.

> **Актуализация на 28.12.2026.** Этот файл оставлен как исторический снимок на 7.12.2026.
> Текущие числа и статусы идей — в `docs/IDEAS.md` и `docs/NEXT_STEPS.md`.
> Кратко: в базе 3057 машин и 13899 фото; цвет — 2820 известных, 95 «неизвестно»,
> 142 без фото; модель кузова v4 даёт 92,3%; OCR номеров — 6,0% точных на 167
> проверочных; `year_confidence='low'` у 700 машин; без фото 321 машина;
> 21 группа дубликатов машин; скрытых фото 130, спорных 376; очередь ручной
> проверки номеров 1979 элементов. Сайт собирается и запущен на порту 3000.
> Проблемы из раздела 10 в основном остаются открытыми: нет входа в API,
> нет удалённого git и автотестов.

---

## 1. Краткая карточка

| | |
|---|---|
| Что это | Открытый реестр конкретных экземпляров Opel Rekord E (E1 1977–1982, E2 1982–1986) |
| Запись реестра | Одна машина = одна строка `cars` с номером `RE-<год>-<номер>`, галерея фото, история изменений |
| Объём | 2177 машин, 3834 фото, 10165 записей журнала, 25 запусков синхронизации |
| Стек | Node.js 24 + Express 4 (ESM), React 18 + TypeScript 5.6 + Vite 5, SQLite через встроенный `node:sqlite` |
| Зависимости | 4 runtime (`express`, `react`, `react-dom`, `tesseract.js`), 5 dev. Внешних БД/ORM нет |
| Код | ~15 700 строк: server ~5 300, src ~5 500, scripts ~440, styles 1 070 |
| Тип проекта | Локальный инструмент: аутентификации нет, API открыт на порту 8787/3000 |
| Git | 3 коммита, удалённого репозитория **нет**, 450 неотслеживаемых файлов, 34 изменённых, 6 удалённых |
| Проверка типов | `npx tsc --noEmit` — проходит без ошибок (7.12.2026) |

---

## 2. Запуск и окружение

```bash
npm install
npm run build     # tsc --noEmit && vite build
npm start         # node server/index.mjs → :8787 (API + dist/)
# разработка:
npm run api       # :8787
npm run dev       # vite :5173, проксирует /api на :8787
```

Переменные окружения (`README.md`, `.env.example`):

| Переменная | Смысл | Задана? |
|---|---|---|
| `PORT` | порт API (8787) | нет |
| `REKORD_DATA_DIR` | каталог данных (`data/`) | нет |
| `REKORD_NO_SEED` | не заливать демо-записи | нет |
| `REKORD_PROXY_URL` / `REKORD_FEED_URL` / `REKORD_QUERY` | внешний сборщик/фид | нет |
| `REKORD_RDW_LIMIT`, `REKORD_FORUM`, `REKORD_OLDCAFOTO`, `REKORD_KUFAR`, `REKORD_FORUM_DELAY` | флаги источников | нет |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_VISION_MODEL` | распознавание цвета | **нет** (сознательно: работаем локально) |

Фактически `.env` отсутствует — работает только `.env.example`. Живые процессы на момент снимка:
`node` на `0.0.0.0:3000` (HTTP-мост для пакетной разметки), `ollama` на `127.0.0.1:11434` (модель `moondream`), `llama-server` на `127.0.0.1:19422`.

---

## 3. Архитектура

```
┌──────────────────────────────┐
│  React SPA (src/)            │  12 разделов, hash-роутер, один bootstrap-запрос
│  Registry / CarPage / ...    │
└──────────────┬───────────────┘
               │ fetch /api/*
┌──────────────▼───────────────┐
│  Express (server/index.mjs)  │  45 маршрутов, отдаёт dist/ как статику
├──────────────────────────────┤
│  store.mjs    выборки, CRUD, │
│               дедупликация,  │
│               слияние        │
│  sync.mjs     конвейер       │
│  collector-ы  адаптеры       │
│  importer/    нормализация   │
│  reference.mjs справочники   │
└──────────────┬───────────────┘
               │ node:sqlite (WAL, busy_timeout 15s, FK ON)
        data/rekord.db  ← data/backups/*.db
```

Ключевые решения:

* **Нет ORM и нет внешней СУБД.** `server/db.mjs` целиком отвечает за схему; миграции — императивные
  проверки `PRAGMA table_info` + `ALTER TABLE` при старте. Это дешево, но плохо масштабируется при
  росте числа миграций.
* **Справочники в коде** (`server/reference.mjs`): модели, 13 моторов, 4 кузова, статусы, 14 источников,
  23 страны с флагом `cis`, палитра 14 заводских цветов, 3 коробки.
* **Фронтенд получает всё сразу** через `GET /api/bootstrap` (все записи + справочники + статистика +
  фасеты + статусы источников) и фильтрует на клиенте. При 2177 записях это ещё приемлемо, при 10k+ —
  узкое место.
* **Побочные пайплайны** (OCR номеров, pHash, цвет, пакетные обходы) вынесены в отдельные CLI-скрипты
  в `server/*-batch.mjs` и `scripts/*.py`, пишут отчёты в `data/*.json` и обновляют БД через `store.mjs`.

### Дерево

```
server/            index.mjs (824) store.mjs (992) db.mjs (277) sync.mjs collect.mjs
  collectors/      opelrekord(532) nomerogram-archive(296) drive2(265) avby(263) autoria(222)
                   rdw(220) wikimedia(218) kufar(196) platesmania(187) color(139) http(88)
                   nomerogram(50) oldcarfoto(262) + color/plate/vin логика
  importer/        normalize.mjs (248) sources.mjs (212) csv.mjs (79)
  *-batch.mjs      avby, color, cv, nomerogram, phash, plate, platesmania
src/               App.tsx (209) components/ (12 страниц, ~4 700 строк) styles.css (1070)
scripts/           backup.mjs restore.mjs db-check.mjs dup-check.mjs
                   recognize-color.py phash.py cv_features.py plate-crops.py plate-sheets.py
examples/          import-template.csv import-example.json cis-cars.csv proxy-collector.mjs
data/              rekord.db (6.1 МБ) + отчёты пайплайнов + backups/
public/images/     205 МБ локально скачанных фото (commons, forum, drive2, oldcarfoto, autoria, kufar)
```

---

## 4. Модель данных

`cars` — 38 колонок. Ядро: `id` (uuid), `registry_no` (уникальный), `series` (E1/E2), `year`, `body`,
`doors`, `engine_label/engine_code/displacement/power/fuel`, `transmission`, `drivetrain`,
`color_name/color_hex/color_simple/color_source`, `country/city/city_source`, `price/currency/mileage`,
`status`, `source/source_url/source_id/sources`, `vin/plate/owner`, `notes`, `features` (JSON),
`demo`, `created_at/updated_at/last_seen_at`.

`photos` — `car_id` (FK, CASCADE), `url`, `year`, `caption`, `kind` (`listing|spotting|forum|illustration`),
`position`, и три CV-колонки: `phash`, `dhash`, `color_hash`, плюс `orb_count`.

`changes` — журнал: `ts, car_id, registry_no, action, field, old_value, new_value, note, reverted, batch_id`.
Отмена правки реализована (`POST /api/changes/:id/revert`, «batch» — групповая отмена).

`sync_runs` — история запусков конвейера с полным текстовым логом.
`archive_photos` / `archive_facts` — фотоархив Wikimedia Commons (автор + лицензия) и выжимки Wikipedia.
`merge_conflicts` — конфликты полей при слиянии дубликатов (сейчас 0 строк: механизм есть, не использовался).
`duplicate_dismissals` — пары «это разные машины» (24 пары).

Индексы: `year`, `series`, `body`, `photos(car_id)`, `cars(plate)`, `photos(phash|dhash|color_hash)`,
уникальный `(source, source_id)`, `changes(batch_id)`.

---

## 5. HTTP API (45 маршрутов)

| Группа | Маршруты |
|---|---|
| Служебное | `GET /api/health`, `GET /api/bootstrap` |
| Записи | `GET /api/cars` (фильтры+сортировка), `GET /api/cars/:id`, `POST /api/cars`, `PATCH`, `DELETE` |
| Фото | `POST /api/cars/:id/photos`, `DELETE /api/photos/:id`, `GET /api/photos/reused`, `GET /api/photos/duplicates`, `GET /api/photos/cv-duplicates` |
| Журнал | `GET /api/history`, `POST /api/changes/:id/revert`, `GET /api/batches`, `POST /api/batches/:id/revert` |
| Импорт/синк | `POST /api/import`, `POST /api/sync`, `GET /api/sync/runs`, `GET /api/collect/sources`, `POST /api/collect` |
| Дубликаты | `GET /api/duplicates`, `GET /api/cars/:id/duplicates`, `POST /api/duplicates/merge`, `POST /api/duplicates/dismiss`, `GET /api/conflicts`, `POST /api/conflicts/:id/resolve`, `GET /api/data-loss` |
| Номера | `POST /api/plate/recognize` (OCR), `POST /api/plate/validate`, `GET /api/plate/lookup`, `GET /api/plates/report`, `GET /api/plates/uncertain` |
| VIN | `GET /api/vin/decode`, `GET /api/vin/audit` |
| Цвет | `POST /api/cars/:id/recognize-color` |
| Регионы | `POST /api/cars/fill-regions` |
| Номерограм | `POST /api/nomerogram/fetch`, `POST /api/nomerogram/import`, `POST /api/nomerogram/import-photos`, `GET|POST /api/nomerogram/batch` |
| Архив | `GET /api/archive` |
| Резерв | `GET /api/backups`, `POST /api/backups` |
| Экспорт | `GET /api/export?format=csv\|json` |
| SPA | `GET *` → `dist/index.html` |

Валидации на входе — самописные (нет zod/joi). Тело запроса проверяется вручную в каждом обработчике.

---

## 6. Интерфейс

Хэш-маршруты: `#/` реестр · `#/car/:id` карточка · `#/models` модели · `#/map` география ·
`#/timeline` лента · `#/stats` статистика · `#/quality` качество данных · `#/annotate` разметка ·
`#/plates` неуверенные номера · `#/sync` обновление/импорт · `#/merge` слияние дубликатов · `#/about`.

Язык интерфейса — русский, стиль «архивный каталог» (моноширинные подписи, плотные таблицы),
1 070 строк CSS без фреймворка и без тёмной темы.

---

## 7. Источники данных и их реальный статус

| Источник | Файл | Как работает | Машин в базе | Статус |
|---|---|---|---|---|
| PlatesMania | `collectors/platesmania.mjs`, `platesmania-batch.mjs` | фото по госномеру; CDN отдаёт серверу 403, грузится только в облачном браузере | **1650** | основной объём, обход через браузер |
| Форум OpelRekord.ru | `collectors/opelrekord.mjs` (532) | раздел `showforum=4`, темы, профиль автора, вложения; пауза 5 с, `Retry-After` | 212 | работает, 97 из них без фото |
| Drive2 | `collectors/drive2.mjs` (265) | бортжурналы | 144 | работает |
| OldCarFoto.ru | `collectors/oldcarfoto.mjs` (262) | галерея по регионам/номерам | 70 | работает |
| av.by | `collectors/avby.mjs` (263) | **только архивные копии Wayback** (WAF 468/423 на живом сайте) | 39 | архивный, 39 без фото |
| Auto.RIA | `collectors/autoria.mjs` (222) | объявления UA | 36 | работает |
| Avito | импорт/закладка | данные приносит пользователь | 19 | вручную |
| Kufar | `collectors/kufar.mjs` (196) | публичный API, фото качаются локально | 4 | работает |
| Drom / Auto.ru | импорт | вручную | 2 / 1 | вручную |
| RDW (NL) | `collectors/rdw.mjs` (220) | открытые данные, без пробега/цены/фото | 0 | подключён, записей нет |
| Wikimedia Commons | `collectors/wikimedia.mjs` (218) | модельный фотоархив, 61 файл с лицензией | — | отдельная таблица |
| Wikipedia ru/en/de | там же | 3 справки | — | — |
| Nomerogram.ru | `collectors/nomerogram-archive.mjs` (296) | антибот QRATOR: сервер/браузер/прокси → 403. Только архив Wayback, скан ~25 тыс. страниц по `<title>` | — | блокирован, отчёт есть |

**Принципиальная позиция проекта:** Avito, Drom, Auto.ru, Drive2, Carspotter, Nomerogram не обходятся
программно; данные приходят через импорт, закладку в браузере или законный API.

---

## 8. Пайплайн распознавания цвета (текущая незавершённая работа)

Задача: у каждой машины должен быть известен цвет кузова, без платных API.

* Локальная модель `moondream` через Ollama — для не-PlatesMania фото, 384 px, majority по всем фото машины
  (`server/collectors/color.mjs`, `server/color-batch.mjs`, лог `data/color-batch.log`).
* `scripts/recognize-color.py` — OpenCV-классификатор в HSV для массовой обработки.
* Для PlatesMania: фото скачиваются **облачным браузером** (same-origin `fetch` → `ImageBitmap` → canvas 64 px →
  JPEG q0.7 → base64), пачками по 8 машин, выгрузка в JSON, затем локальная классификация.
  Мост: `node` на `:3000`, `GET /todo?limit=N` и `POST /result`.
* Пишется `color_simple` (слово) + `color_source` (`ai` / `local` / `manual`).

Состояние: **1104 из 2177 (50.7 %) с цветом**, 1073 без. Из оставшихся 933 имеют только PlatesMania-фото
(нужен браузерный проход), 122 без фото вообще, остальные — прочие.

---

## 9. Фактическое состояние данных (на 7.12.2026)

**Покрытие полей (2177 записей):**

| Поле | Заполнено |
|---|---|
| series, year, body, doors, status, country, notes, source | 100 % |
| country | 99.5 % |
| `source_url` | 99.9 % |
| `source_id` | 99.0 % |
| `plate` | 85.2 % |
| `city` | 82.3 % |
| `color_simple` | 50.7 % |
| `fuel` | 25.0 % |
| `owner` | 16.4 % |
| `engine_label` / `displacement` | 16.2 % |
| `power` | 9.7 % |
| `vin` | 3.8 % |
| `mileage` | 3.0 % |
| `color_name` | 2.8 % |
| `price` | 2.1 % |

**Распределения:** E1 783 / E2 1394; кузова sedan4 1821, caravan5 258, sedan2 95, caravan3 3;
годы 1977 — 508, 1982 — 1028, 1986 — 131 (пики на границах поколений — следствие округления года в источниках).
Страны: Россия 1302, Украина 552, Беларусь 256, Казахстан 32, без страны 10, Узбекистан 9, Молдова 9.

**Цвета:** синий 180, красный 173, коричневый 108, серебристый 107, белый 106, зелёный 99, бежевый 89,
серый 84, чёрный 77, жёлтый 34, голубой 32, оранжевый 11, розовый 1, золотой 1, «антрацит» 1, «Вишневый » 1.

**Фото:** 3834 шт., в среднем 1.88 на машину; 1240 машин с одним фото, 142 машины вообще без фото.
По типу: spotting 2222, listing 1133, forum 473, illustration 6. По доменам: `img03.platesmania.com` 2084,
локальные 953, `a1.drive-data.ru` 616, `img04.platesmania.com` 138, `opelrekord.ru` 24.

**Журнал:** create 4867, update 4574, delete 720, edit 4. Дубликатов по `plate` и по `vin` — 0.

---

## 10. Находки: проблемы и риски

**Критично для публикации**

1. **Нет аутентификации и авторизации вообще.** Любой, кто дотянется до порта, может `DELETE /api/cars/:id`,
   сменить данные, запустить обход источников. README это признаёт; для локального инструмента приемлемо,
   для публикации — блокер.
2. **Нет ограничения частоты и нет CSRF-защиты.** API принимает JSON с любого origin (CORS не настроен
   явно, но и не закрыт).
3. **`GET /api/bootstrap` отдаёт всю базу с историей.** Размер ответа растёт линейно; при 2k записей — уже
   мегабайты, мобильный клиент будет страдать.

**Данные**

4. **Два невалидных значения цвета**: `антрацит` и `Вишневый ` (с пробелом, с большой буквы) — вне списка
   из 15 допустимых. Нужна нормализация и CHECK-ограничение.
5. **`color_source = 'manual'` у 1274 записей**, хотя `color_simple` заполнен лишь у 1104. Причина: миграция
   поставила `DEFAULT 'manual'` на всю таблицу. Метрика «сколько цветов размечено вручную» сейчас врёт.
6. **Дублирующиеся названия стран**: «Кыргызстан» (1) и «Киргизия» (3) — нормализация стран неполная.
7. **6 битых ссылок на фото** — записи ссылаются на удалённые демо-иллюстрации
   (`/images/e1-sedan-beige.jpg`, `/images/interior-brown.jpg`, `/images/engine-bay.jpg`, `/images/e2-caravan-silver.jpg`).
8. **Год определяется грубо**: пики 1977 (508) и 1982 (1028) означают, что источник давал только «попал в
   диапазон поколения». Для 1977 года 508 записей — почти наверняка год не настоящий, а нижняя граница.
9. **Низкое покрытие технических полей**: мотор известен у 16 %, VIN у 4 %, цена у 2 %, пробег у 3 %.
   Реестр фактически «фотографический», а не технический.
10. **142 машины без фото** (97 — форум, 39 — архивные av.by) — карточки пустые визуально.
11. **`vin` содержит не VIN**: пример — `91178509` у машины с `plate Р 906 АВ 22`; это номер кузова из
    OldCarFoto, положенный в поле VIN. Есть `GET /api/vin/audit`, но данные уже смешаны.

**Код**

12. **`server/index.mjs` — 824 строки, 45 маршрутов в одном файле**, `store.mjs` — 992 строки. Разделения на
    роутеры/сервисы нет: любая правка требует держать в голове весь файл.
13. **Валидация входа ручная**, дублируется в обработчиках; нет единой схемы и нет типизации API-контракта
    (типы в `src/types.ts` написаны руками и могут расходиться с сервером).
14. **Миграции императивные** в `db.mjs` (12+ `ALTER TABLE` по `PRAGMA table_info`). Работает, но нет версии
    схемы и нет отката.
15. **`server/sync.mjs.bak`** лежит в дереве; `.pid`-файлы (`avby`, `collect`, `color`, `forum`, `nomerogram`,
    `server`) и 6 логов закоммичены/разбросаны в корне — рабочая помойка.
16. **Скрипты-однодневки в `server/`**: `avby-batch`, `color-batch`, `cv-batch`, `nomerogram-batch`,
    `phash-batch`, `plate-batch`, `platesmania-batch` — 1 000+ строк побочной логики рядом с продовым кодом.
17. **Нет ни одного автотеста.** Проверки — только `tsc --noEmit` и пара ручных скриптов
    (`scripts/db-check.mjs`, `dup-check.mjs`).
18. **`demo` — INTEGER вместо BOOLEAN**, конвертируется в `carRow`; `features` и `sources` — JSON-строки без
    валидации при записи.
19. **Отсутствует пагинация** во всех списковых эндпоинтах.

**Инфраструктура**

20. **Нет удалённого git-репозитория**, 450 неотслеживаемых файлов, 205 МБ картинок и 144 МБ данных вне
    контроля версий. Потеря рабочей копии = потеря проекта.
21. **`data/rekord.db-wal` 898 КБ** — WAL не checkpoint-ится; бэкап `scripts/backup.mjs` копирует только `.db`,
    что при живом WAL даёт потенциально несогласованный снимок.
22. **Нет health-мониторинга**: пайплайны падают молча, отчёт остаётся в `data/*.json`.
23. **`.env.example` склеен в одну строку**: `OPENAI_VISION_MODEL=gpt-4o-mini# URL вашего сборщика…` —
    потерян перевод строки, при копировании файла в `.env` переменная получит мусор в значении.
24. **`node:sqlite` — экспериментальный модуль Node**; при обновлении Node поведение может измениться,
    внешние инструменты (sqlite3 CLI, GUI) с ним совместимы, но заявление «без зависимостей» держится на
    экспериментальном API.

---

## 11. Технический долг — сводка по приоритетам

| Приоритет | Что | Оценка |
|---|---|---|
| P0 | Аутентификация + закрытие мутаций, если реестр публикуется | 1–2 дня |
| P0 | Бэкап с `VACUUM INTO` вместо копирования файла | часы |
| P1 | Нормализация цветов и стран + CHECK/справочник | часы |
| P1 | Разбить `index.mjs`/`store.mjs` на роутеры и сервисы | 2–3 дня |
| P1 | Пагинация и лёгкий `/api/cars` вместо полного bootstrap | 1 день |
| P2 | Схема валидации (zod) и генерация типов клиента | 1–2 дня |
| P2 | Версионирование схемы БД (migrations-таблица) | полдня |
| P2 | Вынести batch-скрипты в `tools/`, убрать `.pid`/`.bak`/логи из корня | часы |
| P3 | Минимальные тесты: store (дедуп/слияние), импорт, API smoke | 1–2 дня |

---

## 12. Что лежит вне git (важно для передачи проекта)

| Путь | Размер | В git |
|---|---|---|
| `data/rekord.db` | 6.1 МБ | нет (в `.gitignore`) |
| `data/` целиком (отчёты, кэш, бэкапы) | 144 МБ | нет |
| `public/images/` (фото машин) | 205 МБ | нет (450 неотслеживаемых файлов) |
| `dist/` | 206 МБ | нет |
| `node_modules/` | 111 МБ | нет |
| `*.traineddata` (tesseract rus/eng) | 10 МБ | нет |
| Исходники `src/`, `server/`, `scripts/`, `docs/` | ~13 МБ | **частично**: 21 файл в `server/`, 8 в `src/`, весь `scripts/` — не закоммичены |

То есть **репозиторий не содержит рабочего состояния проекта**: без `data/` и `public/images/` он не
воспроизводится. Это первое, что нужно исправить перед любой передачей наружу.

---

## 13. Что попросить у ChatGPT на аудите

1. Ревью архитектуры: правильно ли, что SPA получает всю базу одним bootstrap-запросом при росте до 10 000+?
2. Ревью `server/store.mjs` (992 строки): дедупликация и слияние — где логические дыры, что потеряется при merge?
3. Ревью схемы `cars` (38 колонок): нормализация (справочники моторов/цветов/стран), нужен ли `cars_engines`.
4. Стратегия миграций: как перейти от императивных `ALTER TABLE` к версионируемым, без потери базы.
5. Валидация API: схема zod + генерация TS-типов вместо ручного `src/types.ts`.
6. Безопасность перед публикацией: минимальный чек-лист (auth, rate limit, CSRF, CORS, бэкапы).
7. Качество данных: как формализовать «достоверность» записи (provenance: источник, дата, confidence) — сейчас
   есть только `source`, `color_source`, `city_source`.
8. Как надёжно отличать «год выпуска» от «нижней границы поколения» — сейчас 508 записей 1977 года подозрительны.
9. Пайплайн цвета: оценка точности 64-px + majority и что делать с 122 машинами без фото.
10. Тесты: минимальный набор, который даст максимальную защиту при рефакторинге store/importer.
