# Changelog

## 2026-12-30

### Added
- Кнопка «Мусор» на странице проверки ракурсов и типов (`src/components/PhotoAnglesPage.tsx`).
- Кнопка «Удалить выбранное как мусор» в блоке массовых действий.
- Обе кнопки вызывают существующие эндпоинты: сначала `POST /api/photos/disputed`, затем `POST /api/photos/disputed/delete`.
- Метка `junk` записывается в `photo_labels` и попадает в обучающую выборку модели мусорных фото.

### Changed
- `confirmJunk` в `server/junk.mjs` больше не удаляет запись фото, а скрывает её (`hidden=1`) и сохраняет метаданные/историю.
- Защита production-БД: `assertWritable()` с `realpath`-сравнением, middleware для всех mutating-запросов.
- Единая система путей: кэши/логи/отчёты в `scratchpad/relabel.py` и `scratchpad/recheck_run.sh` зависят от `REKORD_DATA_DIR`.
- Порог рекомендаций модели мусора установлен на 0.70, `junk-model.json` threshold = 0.70.
- `.gitignore` обновлён: временные кэши, логи и результаты сканирования не версионируются.

### Fixed
- Автоматическое скрытие фото моделью отключено.
- `startJunkRetrain` при `queued=true` отвечает 200, а не 409.
- `PhotoReviewPage` разделена на две независимые задачи (привязка и мусор).

### Verified
- `npm test`: 36/36 passed.
- `npm run build`: успешно.
- `PRAGMA integrity_check`: ok.
- `PRAGMA foreign_key_check`: пусто.
- Защита production-БД проверена при `REKORD_DB_PATH=data/rekord.db`.
- Восстановление фото после ошибочного подтверждения мусора проверено (id=623).