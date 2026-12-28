#!/bin/bash
# Saves the database every 15 minutes. Keeps every copy for 2 days, then the first one of each day for 14 days.
# Only the owner can read the copies, because they hold participants' details.
set -u
umask 077

prune() {
  local recent oldest last='' f stamp day
  recent=$(date -d '2 days ago' +%F-%H%M)
  oldest=$(date -d '14 days ago' +%F)
  for f in /backups/yuktaha-*.gz; do
    stamp=${f#/backups/yuktaha-}
    day=${stamp:0:10}
    if [[ $day < $oldest ]] || [[ $stamp < $recent && $day == "$last" ]]; then rm -f "$f"; fi
    last=$day
  done
}

while true; do
  file="/backups/yuktaha-$(date +%F-%H%M).gz"
  if mongodump --quiet --uri "$MONGO_URL" --archive="$file.part" --gzip; then
    mv "$file.part" "$file"
    prune
    echo "saved $file"
  else
    rm -f "$file.part"
    echo "BACKUP FAILED" >&2
  fi
  sleep $((900 - $(date +%s) % 900))
done
