#!/usr/bin/env bash
set -euo pipefail

echo "[CODEON] Starting backend service & reloading nginx..."
sudo systemctl start codeon-photobooth.service
sudo systemctl reload nginx
sudo systemctl status codeon-photobooth.service --no-pager
echo "[CODEON] Started."
