#!/bin/sh
# Запуск распознавания/переобучения из веб-интерфейса и командной строки.
# Защита от падений: один тяжёлый процесс за раз, ограничение потоков,
# резервная копия базы перед записью, журнал кода возврата.
cd "$(dirname "$0")/.." || exit 1

export OMP_NUM_THREADS=2
export MKL_NUM_THREADS=2
export OPENBLAS_NUM_THREADS=2
export NUMEXPR_NUM_THREADS=2
export PYTHONUNBUFFERED=1
export HF_HOME="${HF_HOME:-/tmp/hf}"

# Блокировка: не даём двум распознаваниям идти одновременно (это и раньше
# приводило к нехватке памяти и порче базы).
LOCK="data/.recognize.lock"
mkdir -p data data/backups
exec 9>"$LOCK"
if command -v flock >/dev/null 2>&1; then
  if ! flock -n 9; then
    echo "[$(date +%H:%M:%S)] Уже идёт другое распознавание — выхожу"
    exit 1
  fi
fi

# Резервная копия базы перед любым прогоном (храним последние 5).
if [ -f data/rekord.db ] && [ "$1" != "--no-backup" ]; then
  python3 - <<'PY'
import sqlite3, time, os, glob
dst = 'data/backups/auto-%s.db' % time.strftime('%Y%m%d-%H%M%S')
try:
    src = sqlite3.connect('data/rekord.db')
    out = sqlite3.connect(dst)
    src.backup(out); out.close(); src.close()
    files = sorted(glob.glob('data/backups/auto-*.db'), key=os.path.getmtime)
    for f in files[:-5]:
        try: os.remove(f)
        except Exception: pass
    print('[%s] Резервная копия: %s' % (time.strftime('%H:%M:%S'), dst))
except Exception as e:
    print('[%s] Не удалось сделать копию: %s' % (time.strftime('%H:%M:%S'), e))
PY
fi

# Скачивание и признаки — с ограничением числа потоков. ResNet-кэш больше не
# нужен: все модели работают на CLIP и текстовых подсказках.
python3 scratchpad/recheck_download.py --workers=8 >> data/recheck-features.log 2>&1
case "$1" in
  photoattr|color|body|series|junk|all|recognize) python3 scratchpad/recheck_clip.py >> data/recheck-features.log 2>&1 ;;
esac

nice -n 10 python3 scratchpad/relabel.py "$@"
code=$?
echo "[$(date +%H:%M:%S)] Завершено: $* (код $code)"
exit $code
