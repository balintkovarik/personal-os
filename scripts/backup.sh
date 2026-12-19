#!/usr/bin/env bash
# Nightly backup: pg_dump of the database, encrypted with age to a public key, kept for 14 days,
# then copied off the server with rclone when BACKUP_REMOTE is set. Run from cron on the server:
#   15 3 * * * cd /opt/personal-os && scripts/backup.sh >> /var/log/personal-os-backup.log 2>&1
# Needs in .env: AGE_RECIPIENT (public key "age1...", or several separated by commas: any one private key can restore); optional BACKUP_DIR, BACKUP_REMOTE (e.g. "storagebox:personal-os").
# The private key never lives on the server: keep it in your password manager.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
: "${AGE_RECIPIENT:?set AGE_RECIPIENT in .env}"
dir="${BACKUP_DIR:-/var/backups/personal-os}"
mkdir -p "$dir"
file="$dir/personal-os-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
recipients=(); IFS=',' read -ra keys <<< "$AGE_RECIPIENT"
for k in "${keys[@]}"; do recipients+=(-r "$k"); done
docker compose exec -T db pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc | age "${recipients[@]}" -o "$file.tmp"
mv "$file.tmp" "$file"
find "$dir" -name 'personal-os-*.dump.age' -mtime +14 -delete
if [ -n "${BACKUP_REMOTE:-}" ]; then
  rclone copy "$dir" "$BACKUP_REMOTE" --include 'personal-os-*.dump.age'
  rclone delete "$BACKUP_REMOTE" --min-age 30d --include 'personal-os-*.dump.age'
fi
echo "$(date -u +%FT%TZ) backup ok: $(basename "$file") ($(du -h "$file" | cut -f1))"
