#!/usr/bin/env bash
# Автоматическое продолжение обхода форума OpelRekord.ru.
# Форум иногда закрывает доступ с IP (SSL/503), поэтому скрипт делает паузы
# и пробует снова, пока не соберёт все темы или пока не кончатся попытки.
cd "$(dirname "$0")/.." || exit 1

ROUNDS=${ROUNDS:-12}
PAUSE=${PAUSE:-600}

for i in $(seq 1 "$ROUNDS"); do
  echo "$(date -u +%H:%M:%S) попытка $i из $ROUNDS"
  REKORD_FORUM_LIMIT=${REKORD_FORUM_LIMIT:-700} node server/forum-crawl.mjs >> forum.log 2>&1
  left=$(tail -n 5 forum.log | grep -o 'осталось тем [0-9]*' | tail -n 1 | grep -o '[0-9]*$')
  echo "$(date -u +%H:%M:%S) осталось тем: ${left:-?}"
  if [ "${left:-1}" = "0" ]; then
    echo "обход завершён"
    break
  fi
  sleep "$PAUSE"
done
