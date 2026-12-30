#!/bin/sh
export TZ=Europe/Moscow
cd /workspace/chats/1c58288e6b6a5237754e0972
while pgrep -f recheck_clip >/dev/null; do sleep 60; done
python3 scratchpad/relabel.py photoattr --recognize-only >> data/relabel-photoattr.log 2>&1
nohup node server/plate-batch.mjs --car-ids=/tmp/retry-ids.txt --photos=4 --report=data/plate-report-retry.json >> data/plate-retry.log 2>&1 &
