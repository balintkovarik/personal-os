#!/usr/bin/env bash
# Run on your Mac: copy new encrypted backups from the server into a local folder.
# Uses a backup-only SSH key that the server limits to read-only access on the backup folder
# (authorized_keys: restrict,command="rrsync -ro /var/backups/personal-os" <public key>).
# Env: POS_SERVER (e.g. deploy@os.example.com, required), POS_BACKUP_KEY, POS_BACKUP_DEST, POS_KEEP_DAYS.
set -euo pipefail
host="${POS_SERVER:?set POS_SERVER, e.g. deploy@os.example.com}"
key="${POS_BACKUP_KEY:-$HOME/.ssh/personal-os-backup}"
dest="${POS_BACKUP_DEST:-$HOME/Backups/personal-os}"
mkdir -p "$dest"
rsync -a --ignore-existing -e "ssh -i $key -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=20" "$host:/" "$dest/"
find "$dest" -name 'personal-os-*.dump.age' -mtime +"${POS_KEEP_DAYS:-90}" -delete
echo "$(date -u +%FT%TZ) pull ok: $(ls -1 "$dest" | wc -l | tr -d ' ') files in $dest"
