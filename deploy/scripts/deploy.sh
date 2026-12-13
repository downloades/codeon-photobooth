#!/usr/bin/env bash
set -euo pipefail

echo "=== 1. Pre-flight server checks (existing Telegram bot & services untouched) ==="
ss -tulnp | grep -E ':8010\b' && echo "ERROR: Port 8010 is already in use!" && exit 1 || echo "Port 8010 available."
free -h
df -h /var/lib

echo "=== 2. Prepare directories & env ==="
sudo mkdir -p /home/ubuntu/codeon-photobooth /var/lib/codeon-photobooth/storage /var/lib/codeon-photobooth/backups /var/log/codeon-photobooth /etc/codeon-photobooth
sudo chown -R ubuntu:ubuntu /home/ubuntu/codeon-photobooth
chmod 755 /home/ubuntu

if [ ! -f /etc/codeon-photobooth/backend.env ]; then
  sudo cp /home/ubuntu/codeon-photobooth/deploy/env/backend.ubuntu.env /etc/codeon-photobooth/backend.env
  RAND_SECRET=$(openssl rand -hex 32)
  RAND_DISPLAY=$(openssl rand -hex 12)
  sudo sed -i "s|__AUTO_SECRET_KEY__|${RAND_SECRET}|g" /etc/codeon-photobooth/backend.env
  sudo sed -i "s|__AUTO_DISPLAY_TOKEN__|${RAND_DISPLAY}|g" /etc/codeon-photobooth/backend.env
  sudo chmod 600 /etc/codeon-photobooth/backend.env
  echo "[INFO] Created /etc/codeon-photobooth/backend.env with generated SECRET_KEY and DISPLAY_DEVICE_TOKEN."
fi

echo "=== 3. Backend venv & Alembic migrations ==="
cd /home/ubuntu/codeon-photobooth/backend
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install -r requirements.txt

set -a
source /etc/codeon-photobooth/backend.env
set +a
.venv/bin/alembic upgrade head
.venv/bin/python -m app.cli init-db
sudo chown -R www-data:www-data /var/lib/codeon-photobooth /var/log/codeon-photobooth

echo "=== 4. Frontend build ==="
cd /home/ubuntu/codeon-photobooth/frontend
npm ci
npm run build

echo "=== 5. Nginx & systemd ==="
sudo cp /home/ubuntu/codeon-photobooth/deploy/nginx/photo.cdoeroom.cloud.conf /etc/nginx/sites-available/photo.cdoeroom.cloud.conf
sudo ln -sf /etc/nginx/sites-available/photo.cdoeroom.cloud.conf /etc/nginx/sites-enabled/photo.cdoeroom.cloud.conf
sudo nginx -t
sudo systemctl reload nginx

sudo cp /home/ubuntu/codeon-photobooth/deploy/systemd/codeon-photobooth.service /etc/systemd/system/codeon-photobooth.service
sudo systemctl daemon-reload
sudo systemctl enable --now codeon-photobooth.service
sudo systemctl status codeon-photobooth.service --no-pager
