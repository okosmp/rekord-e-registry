#!/bin/sh
export TZ=Europe/Moscow
# Автоматическое распознавание после импорта фотографий.
# Запускается сервером (server/auto-recognize.mjs) или вручную:
#   sh scripts/auto-recognize.sh
#
# Шаги:
#   1. Ждём 10 секунд, чтобы пачка импорта успела записаться.
#   2. pHash новых фото -> дубликаты фото и машин.
#   3. Госномера по фото новых машин (Tesseract + EasyOCR + модель).
#   4. CLIP-эмбеддинги и модели: ракурс, тип фото, мусор, цвет, кузов, серия.
#   5. Похожие фото (CLIP) и отчёт для /api/photos/duplicates.
cd "$(dirname "$0")/.." || exit 1

LOG="data/auto-recognize.log"
PENDING="data/auto-recognize.pending"
CARS="data/auto-recognize.cars"
RESULT="data/auto-recognize.json"
AUTO_LOCK="data/.auto-recognize.lock"
mkdir -p data data/backups

show() {
  echo "[$(date +%Y-%m-%dT%H:%M:%S)] $*"
}

exec 9>"$AUTO_LOCK"
if ! flock -w 1800 9; then
  show "Автораспознавание уже идёт — выхожу"
  exit 0
fi

show "Старт: ждём пачку импорта"
sleep 10

# Забираем накопленные машины из очереди (файл может отсутствовать).
CAR_ARGS=""
if [ -s "$PENDING" ]; then
  cut -f1 "$PENDING" | grep -v '^$' | sort -u > "$CARS"
  : > "$PENDING"
  if [ -s "$CARS" ]; then
    CAR_ARGS="--car-ids=$CARS"
    show "Машин в очереди: $(wc -l < "$CARS")"
  fi
fi

export OMP_NUM_THREADS=2
export MKL_NUM_THREADS=2
export OPENBLAS_NUM_THREADS=2
export NUMEXPR_NUM_THREADS=2
export PYTHONUNBUFFERED=1
export HF_HOME="${HF_HOME:-/tmp/hf}"

CODE=0

# 1. Перцептивные хэши новых фото (все фото новых машин, до 50 на машину).
show "Шаг 1/4: pHash фото"
nice -n 10 node server/phash-batch.mjs --per-car=50 --remote-limit=100 >> "$LOG" 2>&1 || CODE=$?

# 2. Госномера: только машины из очереди (если есть).
if [ -n "$CAR_ARGS" ]; then
  show "Шаг 2/4: номера по фото ($CAR_ARGS)"
  nice -n 10 node server/plate-batch.mjs "$CAR_ARGS" --photos=3 >> "$LOG" 2>&1 || CODE=$?
else
  show "Шаг 2/4: новых машин нет — номера пропускаем"
fi

# 3. CLIP-эмбеддинги + модели (без переобучения). Если идёт другой
# тяжёлый процесс, ждём и пробуем ещё раз.
show "Шаг 3/4: анализ фото (цвет, кузов, серия, ракурс, тип, мусор)"
TRY=0
while :; do
  sh scratchpad/recheck_run.sh recognize >> "$LOG" 2>&1
  RC=$?
  if [ "$RC" -eq 0 ]; then break; fi
  if grep -q "Уже идёт другое распознавание" "$LOG" 2>/dev/null && [ "$TRY" -lt 20 ]; then
    TRY=$((TRY + 1))
    sleep 20
    continue
  fi
  CODE=$RC
  break
done

# 4. Похожие фото (CLIP + pHash) для поиска дубликатов фото и машин.
show "Шаг 4/4: похожие фото"
nice -n 10 python3 scripts/photo-dedup.py >> "$LOG" 2>&1 || CODE=$?

DONE_AT="$(TZ=Europe/Moscow date +%Y-%m-%dT%H:%M:%S+03:00)"
python3 - "$CODE" "$DONE_AT" <<'PY'
import json, sys
code = int(sys.argv[1]); done = sys.argv[2]
try:
    json.dump({'finishedAt': done, 'exitCode': code}, open('data/auto-recognize.json', 'w'), ensure_ascii=False)
except Exception:
    pass
PY
show "Готово: код $CODE"
exit $CODE
