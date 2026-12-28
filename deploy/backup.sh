#!/bin/bash
# Only the owner can read the copies, because they hold participants' details.
set -u
umask 077
while true; do
  file="/backups/yuktaha-$(date +%F-%H%M).gz"
  if mongodump --quiet --uri "$MONGO_URL" --archive="$file.part" --gzip; then
    mv "$file.part" "$file"
    find /backups -name 'yuktaha-*.gz' -mtime +14 -delete
    echo "saved $file"
  else
    rm -f "$file.part"
    echo "BACKUP FAILED" >&2
  fi
  sleep 86400
done
