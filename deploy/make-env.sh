#!/bin/sh
# Creates .env with fresh random secrets. Run it once, from the project folder.
set -eu
[ -e .env ] && { echo ".env already exists. Delete it first if you really want new secrets."; exit 1; }
umask 077
cp .env.example .env
for name in JWT_SECRET MONGO_ROOT_PASSWORD MONGO_PASSWORD REDIS_PASSWORD; do
  sed -i.tmp "s/^$name=\$/$name=$(openssl rand -hex 32)/" .env
done
rm -f .env.tmp
echo "Created .env. Now fill in SITE_URL, SMTP_URL, MAIL_FROM and EMS_EVENT_ID."
