#!/usr/bin/env bash
set -euo pipefail

echo "[CODEON] Restarting backend service & reloading nginx..."
sudo systemctl restart codeon-photobooth.service
sudo systemctl reload nginx
sudo systemctl status codeon-photobooth.service --no-pager
echo "[CODEON] Restarted."
