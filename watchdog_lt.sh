#!/bin/bash
URL="https://opelrekord.loca.lt"
PIDFILE="/workspace/chats/1c58288e6b6a5237754e0972/lt.pid"
LOG="/workspace/chats/1c58288e6b6a5237754e0972/lt.log"
while true; do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 10 "$URL/" 2>/dev/null)
  if [ "$code" != "200" ]; then
    if [ -f "$PIDFILE" ]; then
      kill $(cat "$PIDFILE") 2>/dev/null
    fi
    sleep 2
    nohup npx --yes localtunnel --port 3000 --subdomain opelrekord > "$LOG" 2>&1 &
    echo $! > "$PIDFILE"
    sleep 20
  fi
  sleep 30
done
