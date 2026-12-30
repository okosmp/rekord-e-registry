#!/bin/sh
export TZ=Europe/Moscow
cd /workspace/chats/1c58288e6b6a5237754e0972 || exit 1
LOG=data/queued-recognition.log
echo "[$(date -Is)] waiting for color/junk to finish" >> "$LOG"
while pgrep -f "relabel.py (color|junk)" >/dev/null || pgrep -f "recheck_run.sh color" >/dev/null; do
  sleep 30
done
echo "[$(date -Is)] color/junk finished; starting series" >> "$LOG"
curl -s -X POST http://127.0.0.1:8787/api/series/recognize >> "$LOG" 2>&1; echo >> "$LOG"
while pgrep -f "relabel.py series" >/dev/null || pgrep -f "recheck_run.sh series" >/dev/null; do sleep 30; done
echo "[$(date -Is)] series finished; starting body" >> "$LOG"
curl -s -X POST http://127.0.0.1:8787/api/body/recognize >> "$LOG" 2>&1; echo >> "$LOG"
while pgrep -f "relabel.py body" >/dev/null || pgrep -f "recheck_run.sh body" >/dev/null; do sleep 30; done
echo "[$(date -Is)] body finished; starting photo-attr" >> "$LOG"
curl -s -X POST http://127.0.0.1:8787/api/photos/attr/run >> "$LOG" 2>&1; echo >> "$LOG"
echo "[$(date -Is)] queued recognition done" >> "$LOG"
