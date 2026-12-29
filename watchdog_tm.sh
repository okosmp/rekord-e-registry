#!/bin/bash
URL="https://msvnb9-ip-51-81-166-76.tunnelmole.net"
PIDFILE="/workspace/chats/1c58288e6b6a5237754e0972/tm.pid"
LOG="/workspace/chats/1c58288e6b6a5237754e0972/tm.log"
while true; do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 10 "$URL/" 2>/dev/null)
  if [ "$code" != "200" ]; then
    if [ -f "$PIDFILE" ]; then
      kill $(cat "$PIDFILE") 2>/dev/null
    fi
    sleep 2
    nohup npx --yes tunnelmole 3000 > "$LOG" 2>&1 &
    echo $! > "$PIDFILE"
    sleep 20
  fi
  sleep 30
done
