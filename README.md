# Opel Rekord E Registry

Реестр машин Opel Rekord E с фото, номерами, цветом, кузовом и серией.

## Запуск

1. Установить зависимости: `npm install` (один раз).
2. Запустить API: `node server/index.mjs` (порт 8787).
3. Запустить фронтенд: `npm run dev -- --port 3000`.
4. Открыть `http://localhost:3000`.

## Данные

- База данных: `data/rekord.db` (SQLite).
- Отчёты распознавания: `data/*-report.json`, `data/*-recognize.log`.
- Скрипты распознавания: `scratchpad/relabel.py`, `scratchpad/recheck_*.py`.
- Фото: `public/images/` (демо, gitignored).

## Восстановление после сбоя БД

1. Найти последний бэкап в `data/backups/` или `/tmp/rekord-recover/`.
2. Заменить `data/rekord.db` на бэкап.
3. Проверить целостность: `sqlite3 data/rekord.db "PRAGMA integrity_check;"`.
4. Перезапустить API.

## Полезные страницы

- `/status` — единый статус всех процессов распознавания.
- `/color-review`, `/body-review`, `/series-review` — проверка цвета, кузова, серии.
- `/plates` — неуверенные номера.
- `/photo-angles` — ракурсы и типы фото.
- `/disputed` — спорные фото.

## Примечания

- Ручные метки (`attr_source='human'`) не перезаписываются автоматическим распознаванием.
- Длинные процессы распознавания запускаются через API и пишут логи в `data/`.