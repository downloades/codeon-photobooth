# Ubuntu VPS Deployment & Operations Guide

> **[🇺🇸 English](#-english)** | **[🇰🇷 한국어](#-한국어)**

---

## 🇺🇸 English

> **Note**: Do not modify or stop any existing personal services or cron jobs (e.g., Telegram report bots) on the VPS.

### 1. Pre-Deploy Server Check
```bash
ss -tulnp | grep -E ':8010\b'
systemctl list-units --type=service --state=running
free -h
df -h /var/lib
```

### 2. Required Packages & Environment Variables
```bash
sudo apt update
sudo apt install -y python3-venv python3-pip nginx certbot python3-certbot-nginx sqlite3 fonts-nanum
```

Create `/etc/codeon-photobooth/backend.env` (based on `backend/.env.example`):
```ini
APP_ENV=production
APP_NAME="코드온 포토부스"
BASE_URL=https://photo.cdoeroom.cloud

SECRET_KEY=<python3 -c "import secrets; print(secrets.token_urlsafe(48))">
SESSION_COOKIE_SECURE=true
SESSION_COOKIE_SAMESITE=lax
CORS_ORIGINS=https://photo.cdoeroom.cloud

DATABASE_URL=sqlite:////var/lib/codeon-photobooth/photobooth.db
STORAGE_DIR=/var/lib/codeon-photobooth/storage
BACKUP_DIR=/var/lib/codeon-photobooth/backups
LOG_DIR=/var/log/codeon-photobooth

MAX_UPLOAD_BYTES=10485760
MAX_IMAGE_DIMENSION=4096
MAX_CONCURRENT_COMPOSITE=2

DISPLAY_DEVICE_TOKEN=<strong_display_token>
DEFAULT_REAUTH_TTL_SECONDS=60
DEFAULT_RETENTION_DAYS=14
```
Protect file permissions:
```bash
sudo chown root:www-data /etc/codeon-photobooth/backend.env
sudo chmod 640 /etc/codeon-photobooth/backend.env
```

### 3. Deploy & Apply SSL Certificate
```bash
chmod +x /opt/codeon-photobooth/deploy/scripts/deploy.sh
chmod +x /opt/codeon-photobooth/deploy/scripts/backup_restore.sh
sudo /opt/codeon-photobooth/deploy/scripts/deploy.sh

sudo certbot --nginx -d photo.cdoeroom.cloud
sudo cp /opt/codeon-photobooth/deploy/logrotate/codeon-photobooth /etc/logrotate.d/codeon-photobooth
```

### 4. Create Initial Super Admin
```bash
cd /opt/codeon-photobooth/backend
sudo -u www-data .venv/bin/python -m app.cli create-admin --username admin --display-name "총괄관리자" --role super_admin
```

### 5. Isolated Load Test, Backup & Restore
- **Load Test** (uses temporary DB, safe from production DB):
  ```bash
  cd /opt/codeon-photobooth/backend && .venv/bin/python -m tests.load_test_100_teams
  ```
- **Backup**: `sudo /opt/codeon-photobooth/deploy/scripts/backup_restore.sh`
- **Restore**:
  ```bash
  sudo systemctl stop codeon-photobooth
  sudo cp /var/lib/codeon-photobooth/backups/db_YYYYMMDD_HHMMSS.sqlite3 /var/lib/codeon-photobooth/photobooth.db
  sudo chown www-data:www-data /var/lib/codeon-photobooth/photobooth.db
  sudo systemctl start codeon-photobooth
  ```

---

## 🇰🇷 한국어

> **주의**: 실제 운영 서버 적용은 별도 승인 후 진행합니다. 기존 개인 **텔레그램 리포트 봇**(07:20 / 22:00) 및 기타 크론·서비스는 수정하거나 중지하지 않습니다.

### 1. 배포 전 서버 점검

```bash
# 1) 포트 8010 사용 여부 및 기존 서비스 확인 (텔레그램 봇 유지 확인)
ss -tulnp | grep -E ':8010\b'
systemctl list-units --type=service --state=running

# 2) 메모리 및 디스크 여유 공간 확인 (RAM ~3.0GiB, SSD ~21GB 여유 예상)
free -h
df -h /var/lib
```

### 2. 필수 패키지 및 환경변수 설정

```bash
sudo apt update
sudo apt install -y python3-venv python3-pip nginx certbot python3-certbot-nginx sqlite3 fonts-nanum
```

`/etc/codeon-photobooth/backend.env` 생성 (`backend/.env.example` 기반):
```ini
APP_ENV=production
APP_NAME="코드온 포토부스"
BASE_URL=https://photo.cdoeroom.cloud

SECRET_KEY=<python3 -c "import secrets; print(secrets.token_urlsafe(48))">
SESSION_COOKIE_SECURE=true
SESSION_COOKIE_SAMESITE=lax
CORS_ORIGINS=https://photo.cdoeroom.cloud

DATABASE_URL=sqlite:////var/lib/codeon-photobooth/photobooth.db
STORAGE_DIR=/var/lib/codeon-photobooth/storage
BACKUP_DIR=/var/lib/codeon-photobooth/backups
LOG_DIR=/var/log/codeon-photobooth

MAX_UPLOAD_BYTES=10485760
MAX_IMAGE_DIMENSION=4096
MAX_CONCURRENT_COMPOSITE=2

DISPLAY_DEVICE_TOKEN=<강력한_전광판_토큰>
DEFAULT_REAUTH_TTL_SECONDS=60
DEFAULT_RETENTION_DAYS=14
```
권한 보호:
```bash
sudo chmod 600 /etc/codeon-photobooth/backend.env
sudo chown root:www-data /etc/codeon-photobooth/backend.env
sudo chmod 640 /etc/codeon-photobooth/backend.env
```

### 3. 배포 실행 및 SSL 인증서 적용

```bash
# 프로젝트 배치 후 (/opt/codeon-photobooth)
chmod +x /opt/codeon-photobooth/deploy/scripts/deploy.sh
chmod +x /opt/codeon-photobooth/deploy/scripts/backup_restore.sh
sudo /opt/codeon-photobooth/deploy/scripts/deploy.sh

# HTTPS 인증서 발급 (최초 1회)
sudo certbot --nginx -d photo.cdoeroom.cloud

# 로그 순환 설정
sudo cp /opt/codeon-photobooth/deploy/logrotate/codeon-photobooth /etc/logrotate.d/codeon-photobooth
```

### 4. 초기 관리자 계정 생성

```bash
cd /opt/codeon-photobooth/backend
sudo -u www-data .venv/bin/python -m app.cli create-admin --username admin --display-name "총괄관리자" --role super_admin
```

### 5. 배포 후 격리 부하 테스트 및 백업·복구 절차

- **격리 부하 테스트**: 운영 DB(`/var/lib/codeon-photobooth/photobooth.db`)가 아닌 별도 임시 DB를 사용하는 `load_test_100_teams.py`를 실행하여 Ubuntu 2 vCPU / 4GB RAM 환경의 실제 CPU·RAM·응답시간을 측정합니다.
  ```bash
  cd /opt/codeon-photobooth/backend
  .venv/bin/python -m tests.load_test_100_teams
  ```
- **백업**: `sudo /opt/codeon-photobooth/deploy/scripts/backup_restore.sh` (SQLite 온라인 `.backup` + `frames/finals/captures` 아카이브, `chmod 600`)
- **복구**:
  ```bash
  sudo systemctl stop codeon-photobooth
  sudo cp /var/lib/codeon-photobooth/backups/db_YYYYMMDD_HHMMSS.sqlite3 /var/lib/codeon-photobooth/photobooth.db
  sudo chown www-data:www-data /var/lib/codeon-photobooth/photobooth.db
  sudo systemctl start codeon-photobooth
  ```
