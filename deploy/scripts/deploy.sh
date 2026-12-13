#!/usr/bin/env bash
set -euo pipefail

echo "=== 1. Pre-flight server checks (existing Telegram bot & services untouched) ==="
ss -tulnp | grep -E ':8010\b' && echo "ERROR: Port 8010 is already in use!" && exit 1 || echo "Port 8010 available."
free -h
df -h /var/lib

echo "=== 2. Prepare directories ==="
sudo mkdir -p /opt/codeon-photobooth /var/lib/codeon-photobooth/storage /var/lib/codeon-photobooth/backups /var/log/codeon-photobooth /etc/codeon-photobooth
sudo chown -R www-data:www-data /var/lib/codeon-photobooth /var/log/codeon-photobooth

echo "=== 3. Backend venv & Alembic migrations ==="
cd /opt/codeon-photobooth/backend
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt
.venv/bin/alembic upgrade head
.venv/bin/python -m app.cli init-db

echo "=== 4. Frontend build ==="
cd /opt/codeon-photobooth/frontend
npm ci
npm run build

echo "=== 5. Nginx & systemd ==="
sudo cp /opt/codeon-photobooth/deploy/nginx/photo.cdoeroom.cloud.conf /etc/nginx/sites-available/photo.cdoeroom.cloud.conf
sudo ln -sf /etc/nginx/sites-available/photo.cdoeroom.cloud.conf /etc/nginx/sites-enabled/photo.cdoeroom.cloud.conf
sudo nginx -t
sudo systemctl reload nginx

sudo cp /opt/codeon-photobooth/deploy/systemd/codeon-photobooth.service /etc/systemd/system/codeon-photobooth.service
sudo systemctl daemon-reload
sudo systemctl enable --now codeon-photobooth.service
sudo systemctl status codeon-photobooth.service --no-pager
