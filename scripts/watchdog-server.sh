#!/bin/sh
export TZ=Europe/Moscow
# Сторож сервера: запускает API и перезапускает его, если процесс упал.
# Использование: sh scripts/watchdog-server.sh
# Порт и журнал: PORT (по умолчанию 3000), data/server-watchdog.log
cd "$(dirname "$0")/.." || exit 1
PORT="${PORT:-3000}"
LOG="data/server-watchdog.log"
mkdir -p data
echo "[$(date +%H:%M:%S)] Сторож запущен, порт $PORT" >> "$LOG"
while true; do
  echo "[$(date +%H:%M:%S)] Старт сервера" >> "$LOG"
  PORT="$PORT" node --max-old-space-size=512 server/index.mjs >> "$LOG" 2>&1
  code=$?
  echo "[$(date +%H:%M:%S)] Сервер завершился (код $code), перезапуск через 3 с" >> "$LOG"
  sleep 3
done
