#!/usr/bin/env bash
set -euo pipefail

echo "[CODEON] Stopping backend service..."
sudo systemctl stop codeon-photobooth.service
sudo systemctl status codeon-photobooth.service --no-pager || true
echo "[CODEON] Stopped."
