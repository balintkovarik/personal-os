#!/usr/bin/env bash
# Proves a backup works: decrypts it, restores it into a throwaway database and prints row counts.
#   scripts/restore-test.sh path/to/personal-os-....dump.age path/to/age-key.txt
# Run it on your own machine (where the private key is), with the local database container up.
set -euo pipefail
cd "$(dirname "$0")/.."
backup="${1:?backup file}"; key="${2:?age private key file}"
set -a; . ./.env; set +a
db=personal_os_restore_test
docker compose exec -T db psql -U "$POSTGRES_USER" -d postgres -qc "drop database if exists $db" -c "create database $db"
age -d -i "$key" "$backup" | docker compose exec -T db pg_restore -U "$POSTGRES_USER" -d "$db" --no-owner
docker compose exec -T db psql -U "$POSTGRES_USER" -d "$db" -c \
  "select (select count(*) from sessions where deleted_at is null) as workouts,
          (select count(*) from sets) as sets,
          (select max(started_at) from sessions) as latest_workout"
docker compose exec -T db psql -U "$POSTGRES_USER" -d postgres -qc "drop database $db"
echo "Restore test passed: compare the numbers above with the app."
