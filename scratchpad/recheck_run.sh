#!/bin/sh
export TZ=Europe/Moscow
cd "$(dirname "$0")/.." || exit 1

export OMP_NUM_THREADS=2
export MKL_NUM_THREADS=2
export OPENBLAS_NUM_THREADS=2
export NUMEXPR_NUM_THREADS=2
export PYTHONUNBUFFERED=1
export HF_HOME="${HF_HOME:-/tmp/hf}"
export REKORD_DATA_DIR="${REKORD_DATA_DIR:-data}"
export REKORD_DB_PATH="${REKORD_DB_PATH:-$REKORD_DATA_DIR/rekord-working.db}"

DATA_DIR="$REKORD_DATA_DIR"
case "$DATA_DIR" in /*) ;; *) DATA_DIR="$PWD/$DATA_DIR" ;; esac
mkdir -p "$DATA_DIR" "$DATA_DIR/backups"

LOCK="$DATA_DIR/.recognize.lock"
exec 9>"$LOCK"
if command -v flock >/dev/null 2>&1; then
  if ! flock -n 9; then
    echo "[$(date +%H:%M:%S)] Уже идёт другое распознавание — выхожу"
    exit 1
  fi
fi

DB_PATH="$REKORD_DB_PATH"
case "$DB_PATH" in /*) ;; *) DB_PATH="$PWD/$DB_PATH" ;; esac
if [ -f "$DB_PATH" ] && [ "$1" != "--no-backup" ]; then
  python3 - "$DB_PATH" "$DATA_DIR" <<'PY'
import sqlite3, time, os, glob, sys
src_path = sys.argv[1]
data_dir = sys.argv[2]
dst = os.path.join(data_dir, 'backups', 'auto-%s.db' % time.strftime('%Y%m%d-%H%M%S'))
try:
    src = sqlite3.connect(src_path)
    out = sqlite3.connect(dst)
    src.backup(out); out.close(); src.close()
    files = sorted(glob.glob(os.path.join(data_dir, 'backups', 'auto-*.db')), key=os.path.getmtime)
    for f in files[:-5]:
        try: os.remove(f)
        except Exception: pass
    print('[%s] Резервная копия: %s (из %s)' % (time.strftime('%H:%M:%S'), dst, src_path))
except Exception as e:
    print('[%s] Не удалось сделать копию: %s' % (time.strftime('%H:%M:%S'), e))
PY
fi

python3 scratchpad/recheck_download.py --workers=8 >> "$DATA_DIR/recheck-features.log" 2>&1
case "$1" in
  photoattr|color|body|series|junk|all|recognize) python3 scratchpad/recheck_clip.py >> "$DATA_DIR/recheck-features.log" 2>&1 ;;
esac

nice -n 10 python3 scratchpad/relabel.py "$@"
code=$?
echo "[$(date +%H:%M:%S)] Завершено: $* (код $code)"
exit $code