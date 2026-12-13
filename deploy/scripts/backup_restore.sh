#!/usr/bin/env bash
set -euo pipefail

DB_PATH="/home/ubuntu/codeon-photobooth/data/photobooth.db"
STORAGE_DIR="/home/ubuntu/codeon-photobooth/data/storage"
BACKUP_DIR="/home/ubuntu/codeon-photobooth/data/backups"
TS=$(date +%Y%m%d_%H%M%S)

mkdir -p "$BACKUP_DIR"
sqlite3 "$DB_PATH" ".backup '$BACKUP_DIR/db_$TS.sqlite3'"
tar -czf "$BACKUP_DIR/storage_$TS.tar.gz" -C "$STORAGE_DIR" frames finals captures
chmod 600 "$BACKUP_DIR/db_$TS.sqlite3" "$BACKUP_DIR/storage_$TS.tar.gz"
echo "Backup created: $BACKUP_DIR/db_$TS.sqlite3 & storage_$TS.tar.gz"
