# 📸 CODEON PHOTOBOOTH (코드온 포토부스)

![FastAPI](https://img.shields.io/badge/Backend-FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/Frontend-React%2018%20%2B%20Vite%206-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/Language-TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![DotNet](https://img.shields.io/badge/Print%20Agent-.NET%208%20WinForms-512BD4?style=flat-square&logo=dotnet&logoColor=white)
![SQLite](https://img.shields.io/badge/Database-SQLite%20WAL-003B57?style=flat-square&logo=sqlite&logoColor=white)
![Nginx](https://img.shields.io/badge/Proxy-Nginx%20%2B%20systemd-009639?style=flat-square&logo=nginx&logoColor=white)

> **[🇺🇸 English Documentation](#-english-documentation)** | **[🇰🇷 한국어 문서 바로가기](#-한국어-문서-korean-documentation)**

---

## 🇺🇸 English Documentation

A full-stack photobooth system built for the **CODEON** coding club at **Chidong High School** for the 2026 Club Festival (`2026.12.24`).  
Built and operated by CODEON (Chidong High School) with AI-assisted development (**Google Antigravity**).  
It handles the complete pipeline: Ticket Issuance (QR/Code) → Tablet Kiosk 4-Cut Capture → `1200×1800` Image Compositing → Silent Windows Print Agent Output → Live Display Board → Photo Download (`/share`) → Admin Claim, Inventory, and Backup Management.

> [!NOTE]
> **Reference Hardware, UI Language & Verified Development Environment**
> - **Application Language**: All user-facing UIs (Kiosk, Admin Console, Display Board, Share Page, and Windows Print Agent) and API error messages are implemented in **Korean (`ko-KR`)**.
> - **Target Production Hardware**: **Windows 11** (Print PC / Dev PC) + **Android — Samsung Galaxy Tab S6 Lite** (Kiosk Tablet)
> - **Verified PC Environment**: `Windows 11 Pro (10.0.26200)` · `Node.js v24.15.0` · `npm 11.12.1` · `Python 3.13.9` · `.NET SDK 8.0.425`

### 1. System Architecture

```mermaid
flowchart LR
    subgraph Client["Field Clients (HTTPS / PWA)"]
        K["/ Kiosk<br/>QR Scan & 4-Cut Capture"]
        S["/share<br/>Photo Download"]
        D["/display<br/>Live Queue Board"]
        A["/admin/*<br/>Admin Console"]
    end

    subgraph Server["Ubuntu Server (photo.cdoeroom.cloud)"]
        N["Nginx Reverse Proxy<br/>443 SSL · Static dist/"]
        F["FastAPI Backend (:8010)<br/>--workers 1 · Pillow · ReportLab"]
        DB[("SQLite (WAL)<br/>+ data/storage")]
    end

    subgraph PrintPC["Dedicated Windows Print PC"]
        PA["CodeonPrintAgent.exe<br/>.NET 8 WinForms Tray"]
        PR["Canon SELPHY CP1500<br/>USB · Silent Postcard Print"]
    end

    Client -->|HTTPS 443| N
    N -->|/api/* proxy| F
    F <--> DB
    PA -->|HTTPS Polling<br/>/api/agent/*| N
    PA -->|Windows Print Spooler| PR
```

> [!IMPORTANT]
> **Two Core Architectural Constraints (Preserve When Modifying)**
> 1. **Single Backend Worker (`--workers 1`)**: `uvicorn` must run with `--workers 1` to avoid SQLite WAL write contention and keep in-memory state (`reset_lock.py`, `print_readiness.py`) consistent.
> 2. **Outbound Agent Polling**: `CodeonPrintAgent.exe` polls `/api/agent/*` over outbound HTTPS, so it works behind school/venue firewalls **without port forwarding or inbound firewall rules**.

### 2. Field Connection Modes & End-to-End Flow

#### A. Connection Modes
1. **Mode A — Cloud Server + Distributed Field Devices (Production Standard)**
   - Host web & API on Ubuntu (`https://photo.cdoeroom.cloud`).
   - **Kiosk Tablet**: Samsung Galaxy Tab S6 Lite via browser/PWA (`https://photo.cdoeroom.cloud`). Supports **both portrait and landscape orientation** (and PC webcams), while default capture/compositing is **portrait 3:4 (`510×680`, `1200×1800` 4-cut)**.
   - **Display Board**: `https://photo.cdoeroom.cloud/display` (`DISPLAY_DEVICE_TOKEN`).
   - **Admin Console**: `https://photo.cdoeroom.cloud/admin`.
   - **Print PC**: Windows 11 PC connected via USB to **Canon SELPHY CP1500**, running `CodeonPrintAgent.exe`.
2. **Mode B — Standalone Local PC (Dev / Pre-Event Test / Offline)**
   - Run [`run.bat`](run.bat) on a Windows PC to start Backend (`:8000`) + Frontend (`:5173`), and point `CodeonPrintAgent.exe` to `http://localhost:8000`.
3. **Mode C — Failover Print PC**
   - If the primary print laptop has driver/spooler issues, extract `print-agent-dist.zip` on another Windows PC with the Canon SELPHY CP1500 driver installed, issue a new token in `/admin` → **Print Queue**, and resume printing the queue immediately.

> [!WARNING]
> **Why Camera Capture Fails Without HTTPS**  
> Browsers enforce a **Secure Context** policy for `navigator.mediaDevices.getUserMedia()`. Camera access is only allowed on **`https://`** or **`http://localhost`**. Accessing a local PC via plain LAN IP (`http://192.168.x.x:5173`) will block the camera.

#### B. End-to-End Operational Flow
1. **Pre-Event Setup**: Upload `1200×1800` PNG frames, set paper inventory, batch-issue tickets and print A4 duplex PDFs (4/6/10 per sheet, calibrated via X/Y mm test PDF), connect `CodeonPrintAgent.exe`, and open `/display`.
2. **Booth Capture (`/`)**: Scan ticket QR (or enter code) → enter recipient info & privacy consent → select frame → capture 6 shots / pick 4 cuts (max 1 retake) → select copy count → backend composites `1200×1800` PNG, reserves inventory, and queues print job.
3. **Silent Auto-Print & Live Board**: `CodeonPrintAgent.exe` polls `/api/agent/heartbeat` & `/api/agent/poll` (receives image + copy count only, **no PII**), prints silently via `StandardPrintController`, and reports status to `/api/agent/jobs/{jobId}/report`.
4. **Claim & Download (`/share`)**: Operators mark jobs claimed in `/admin` (preventing duplicate claims); guests download digital copies at `/share`.

#### C. UI Screenshots (Captured Locally)
| Kiosk Main (`/`) | Photo Download (`/share`) |
| :---: | :---: |
| ![Kiosk Main](docs/images/kiosk.png) | ![Photo Download](docs/images/share.png) |

| Display Board Auth (`/display`) | Admin Login (`/admin`) |
| :---: | :---: |
| ![Display Board Auth](docs/images/display.png) | ![Admin Login](docs/images/admin-login.png) |

### 3. Frame Specification (`1200×1800`) & Auto-Slot Detection Guide

- **Canvas Size**: **`1200 × 1800 px`** PNG (300 DPI, 4×6" Postcard ratio; other sizes are LANCZOS-resized on upload/composite).
- **Layer Order (Bottom → Top)**:
  1. **Background PNG (Required)**: Base layer behind the 4 photos.
  2. **4 Photo Slots (`slots`, `X / Y / W / H`)**: Where the 4 captured photos are placed.
  3. **Overlay PNG (Optional)**: Transparent PNG layered on top of the 4 photos (logos, dates, stickers).

#### 📐 Default `1200×1800` Slot Coordinates (`DEFAULT_SLOTS` in [`bootstrap_service.py`](backend/app/services/bootstrap_service.py))
Origin `(0, 0)` is top-left (`X`: `0→1200` right, `Y`: `0→1800` down):

| Cut Position | X | Y | W | H | Bottom-Right (`X+W`, `Y+H`) | Aspect Ratio |
| --- | ---: | ---: | ---: | ---: | :---: | :---: |
| **Cut 1 (Top-Left)** | `66` | `140` | `510` | `680` | `(576, 820)` | 3 : 4 |
| **Cut 2 (Top-Right)** | `624` | `140` | `510` | `680` | `(1134, 820)` | 3 : 4 |
| **Cut 3 (Bottom-Left)** | `66` | `850` | `510` | `680` | `(576, 1530)` | 3 : 4 |
| **Cut 4 (Bottom-Right)** | `624` | `850` | `510` | `680` | `(1134, 1530)` | 3 : 4 |

- Margins: Left/Right `66px`, Center Gap `48px`, Top Header `140px`, Vertical Gap `30px`, Bottom Footer `y = 1530 ~ 1800` (`270px`; keep logos/text around `y = 1600 ~ 1700` to avoid edge clipping on Canon SELPHY CP1500).

> [!TIP]
> **Auto-Slot Detection & Top Preview Workflow (`/admin` → System Ops → Frame Management)**
> - `_detect_four_slots` in [`backend/app/api/frames.py`](backend/app/api/frames.py) automatically detects 4 photo slots from either **4 transparent cutouts** or **4 flat-colored placeholder rectangles** on patterned backgrounds.
> - Click **`영역 자동 맞추기` (Auto-fit Slots)** → **`저장 및 미리보기` (Save & Preview)** → **scroll to the top of the page** to immediately inspect how Cuts 1–4 fit inside the frame thumbnail. Fine-tune `X / Y / W / H` manually if needed.

| Simple Frame | Club School Frame | Christmas Frame |
| :---: | :---: | :---: |
| ![Simple Frame](backend/data/storage/frames/simple_thumb.png) | ![Club School Frame](backend/data/storage/frames/codeon-school_thumb.png) | ![Christmas Frame](backend/data/storage/frames/christmas_thumb.png) |

### 4. Maintenance Cheat Sheet (Where to Edit What)

| Feature / Behavior | Target File(s) | Notes |
| --- | --- | --- |
| **Shot count / countdown / retake limit** | [`frontend/src/pages/KioskPage.tsx`](frontend/src/pages/KioskPage.tsx), [`backend/app/api/kiosk.py`](backend/app/api/kiosk.py) | Currently 6 shots, pick 4, max 1 retake |
| **1200×1800 compositing** | [`backend/app/services/image_service.py`](backend/app/services/image_service.py) | Pillow `bg → 4 slots → overlay` |
| **Auto slot detection** | [`backend/app/api/frames.py`](backend/app/api/frames.py) (`_detect_four_slots`) | Transparent cutouts & flat-color placeholders |
| **A4 duplex ticket PDF & `/share` text** | [`backend/app/services/pdf_service.py`](backend/app/services/pdf_service.py) | 4/6/10 per sheet, QR, footer URL |
| **Inventory reservation & deduction** | [`backend/app/services/inventory_service.py`](backend/app/services/inventory_service.py) | Reserve on submit, deduct on print complete |
| **Admin RBAC & 60s re-auth TTL** | [`backend/app/core/deps.py`](backend/app/core/deps.py), [`backend/app/api/auth.py`](backend/app/api/auth.py) | `super_admin` / `operator`, `DEFAULT_REAUTH_TTL_SECONDS=60` |
| **Print Agent polling & silent print** | [`print-agent/CodeonPrintAgent/ApiClient.cs`](print-agent/CodeonPrintAgent/ApiClient.cs), [`PrinterService.cs`](print-agent/CodeonPrintAgent/PrinterService.cs) | `StandardPrintController`, `Postcard` paper |

### 5. Domain, URL & Port Locations

> [!NOTE]
> The production domain **`photo.cdoeroom.cloud`** and backend port **`8010`** are referenced in the files below. Update all of them when migrating to a new domain or server path.

| Category | File Path | Configured Value / Purpose |
| --- | --- | --- |
| Backend defaults | [`backend/app/core/config.py`](backend/app/core/config.py) | `BASE_URL`, `CORS_ORIGINS` |
| Env templates | [`backend/.env.example`](backend/.env.example), [`deploy/env/backend.ubuntu.env`](deploy/env/backend.ubuntu.env) | `BASE_URL`, `CORS_ORIGINS`, `/home/ubuntu/codeon-photobooth/data/...` |
| Ticket PDF text | [`backend/app/services/pdf_service.py`](backend/app/services/pdf_service.py) | `photo.cdoeroom.cloud/share` |
| Display footer text | [`frontend/src/pages/DisplayBoardPage.tsx`](frontend/src/pages/DisplayBoardPage.tsx) | `photo.cdoeroom.cloud/share` |
| Print Agent | [`print-agent/CodeonPrintAgent/AgentConfig.cs`](print-agent/CodeonPrintAgent/AgentConfig.cs), [`MainForm.cs`](print-agent/CodeonPrintAgent/MainForm.cs) | Default `ServerUrl` & tooltip |
| Nginx config | [`deploy/nginx/photo.cdoeroom.cloud.conf`](deploy/nginx/photo.cdoeroom.cloud.conf) | `server_name`, SSL certs, `frontend/dist`, `/api/` → `127.0.0.1:8010` |
| systemd & deploy | [`deploy/systemd/codeon-photobooth.service`](deploy/systemd/codeon-photobooth.service), [`deploy/scripts/deploy.sh`](deploy/scripts/deploy.sh) | `/home/ubuntu/codeon-photobooth`, port `8010`, `--workers 1` |

### 6. Tech Stack & Directory Structure

- **Frontend (`frontend/`)**: React 18, TypeScript, Vite 6, Tailwind CSS v4, React Router v7, `jsqr`, `lucide-react`, PWA (`sw.js`, `manifest.webmanifest`)
  - Routes ([`frontend/src/main.tsx`](frontend/src/main.tsx)): `/` (`KioskPage`), `/share` (`SharePage`), `/inquiry` (`InquiryPage`), `/display` (`DisplayBoardPage`), `/admin/*` (`AdminPage` — Dashboard, Tickets, ClaimAndRecords, PrintQueue, Inventory, Frames, Stats, Inquiries, SystemOps)
- **Backend (`backend/`)**: Python 3.11+, FastAPI, SQLAlchemy, Alembic, SQLite WAL, Pillow, ReportLab
  - Routers ([`backend/app/main.py`](backend/app/main.py)): `auth`, `kiosk`, `tickets`, `frames`, `print_agent`, `admin_ops`, `share`, `inquiry`, plus `/api/health` and `/api/system/reset-status`
- **Windows Print Agent (`print-agent/`)**: C# / .NET 8.0 (`net8.0-windows`), WinForms Tray, `System.Drawing.Printing`, `System.Printing.LocalPrintServer`, DPAPI token encryption, `HKCU\...\Run` autostart

```text
codeon-photobooth/
├── backend/         # FastAPI app (api, core, models, schemas, services, cli.py, tests/)
├── frontend/        # React + Vite + TypeScript PWA
├── print-agent/     # .NET 8 WinForms Print Agent (CodeonPrintAgent/, dist/ via Releases)
├── deploy/          # env/, logrotate/, nginx/, scripts/, systemd/
├── docs/            # Manuals, deploy guide, QA/audit reports, POST_EVENT_NOTES.md, images/
├── run.bat          # Windows local dev launcher
└── start.sh / stop.sh / restart.sh
```

### 7. Local Dev, Build, Release Setup & Production Deploy

#### Local Dev & Tests
```bash
# Backend
cd backend && python -m venv .venv
# Windows: .venv\Scripts\activate  |  Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt && cp .env.example .env
alembic upgrade head && python -m app.cli init-db
python -m app.cli create-admin --username admin --display-name "총괄관리자" --role super_admin
uvicorn app.main:app --reload --port 8000

# Frontend (or double-click run.bat on Windows)
cd frontend && npm install && npm run dev

# Verification
cd backend && pytest
cd frontend && npm run build
```

#### Windows Print Agent Build & `print-agent-dist.zip` Setup
```powershell
cd print-agent/CodeonPrintAgent
dotnet publish -c Release -r win-x64 --no-self-contained -p:PublishSingleFile=true -o ../dist
dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o ../dist/self-contained
```

> [!CAUTION]
> **GitHub 100MB Limit & Production `.env`**  
> `self-contained/CodeonPrintAgent.exe` (~146 MB) exceeds GitHub's 100 MB file limit, so binaries are archived in **GitHub Releases (`print-agent-dist.zip`)**. Never commit a production `.env` (`APP_ENV=production`, `SESSION_COOKIE_SECURE=true`, strong `SECRET_KEY`) to a public repo.

1. Install **Canon SELPHY CP1500** Windows driver via USB.
2. Download and extract `print-agent-dist.zip` from **GitHub Releases** (`self-contained\CodeonPrintAgent.exe` if .NET 8 is not installed).
3. On first launch, Windows Defender SmartScreen blocks unsigned `.exe` files — click **`추가 정보` (More info)** → **`실행` (Run anyway)**:

   ![Windows SmartScreen Warning](docs/images/smartscreen-warning.png)

4. In `/admin` → **인화 관리 (Print Queue)**, register an agent and copy the token.
5. In `CodeonPrintAgent.exe`, enter Server URL (`https://photo.cdoeroom.cloud`), Agent Token, select `Canon SELPHY CP1500`, verify `Postcard (100×148mm)` via **`드라이버 설정(여백없음)`**, and click **`설정 저장`**.
   - Buttons: `새로고침` (refresh printers), `로컬 테스트 인화` (local driver test), `수동 인화(파일)` (print local file), `일시정지` (pause polling), `완전 종료` (exit).
   - Communication: `POST /api/agent/heartbeat`, `POST /api/agent/poll` → image `GET` → `POST /api/agent/jobs/{jobId}/report`.

#### Production Deploy (Ubuntu + Nginx + systemd)
- Initial setup: [`deploy/scripts/deploy.sh`](deploy/scripts/deploy.sh) & [`docs/UBUNTU_DEPLOY_GUIDE.md`](docs/UBUNTU_DEPLOY_GUIDE.md)
- Update server:
  ```bash
  cd /home/ubuntu/codeon-photobooth && git pull && cd frontend && npm run build && cd .. && ./restart.sh
  ```

### 8. Admin Scope, Password Reset & Troubleshooting

- **Admin Password Change / Reset**: `python -m app.cli create-admin --username admin --role super_admin` (overwrites existing user's password; min 8 chars).
- **Troubleshooting**:
  - **`500 Internal Server Error`**: Check `sudo journalctl -u codeon-photobooth.service -n 100 --no-pager`, `data/logs/`, and `/admin` → System Ops → Error Logs.
  - **`502 Bad Gateway`**: Backend on `:8010` is down; check `systemctl status codeon-photobooth.service` and `/var/log/nginx/error.log`, then run `./restart.sh`.
  - **`413 Request Entity Too Large`**: Upload exceeded `client_max_body_size 15M` in Nginx.
  - **Printer Not Printing (Stuck in Queue)**: Clear Windows Print Spooler queue, restart Canon SELPHY CP1500 power & Windows `Spooler` service, verify `Postcard` driver settings, or failover to a pre-tested PC.
  - **Camera Blocked**: Ensure `https://` (or `http://localhost`) and browser camera permission.
- **2026 Festival Field Incident Analysis**: See [`docs/POST_EVENT_NOTES.md`](docs/POST_EVENT_NOTES.md) for the exact root-cause breakdown of issues encountered during the live event.

---
---

## 🇰🇷 한국어 문서 (Korean Documentation)

치동고등학교 코딩 동아리 **코드온(CODEON)** 2026년 동아리 발표회(2026.12.24) 실운영을 위해 제작된 풀스택 포토부스 시스템입니다.  
치동고등학교 코딩 동아리 코드온(CODEON)에서 기획·실운영하고, AI(**Google Antigravity**) 협업으로 개발했습니다.  
티켓 발급(QR/코드) → 태블릿 키오스크 4컷 촬영 → 1200×1800 이미지 합성 → Windows 인쇄 에이전트 무음 출력 → 전광판 실시간 안내 → 사진 다운로드(`/share`) → 관리자 수령·재고·백업 관리까지 하나의 파이프라인으로 동작합니다.

> [!NOTE]
> **실운영 기준 기기, UI 언어 및 개발 PC 검증 환경**
> - **시스템 언어**: 키오스크, 관리자 웹, 전광판, 사진 공유 페이지, API 오류 메시지 및 Windows Print Agent UI 모두 **한국어(`ko-KR`)** 기준으로 제작되었습니다.
> - **실운영 기준 기기**: **Windows 11** (인화 PC · 개발 PC) + **Android — Samsung Galaxy Tab S6 Lite** (촬영 태블릿)
> - **검증된 개발/빌드 환경 버전**: `Windows 11 Pro (10.0.26200)` · `Node.js v24.15.0` · `npm 11.12.1` · `Python 3.13.9` · `.NET SDK 8.0.425`

### 1. 전체 시스템 아키텍처

```mermaid
flowchart LR
    subgraph Client["현장 클라이언트 (HTTPS / PWA)"]
        K["/ 키오스크<br/>QR스캔·4컷촬영"]
        S["/share<br/>완성본 다운로드"]
        D["/display<br/>실시간 전광판"]
        A["/admin/*<br/>관리자 콘솔"]
    end

    subgraph Server["Ubuntu 서버 (photo.cdoeroom.cloud)"]
        N["Nginx Reverse Proxy<br/>443 SSL · 정적파일(dist)"]
        F["FastAPI Backend (:8010)<br/>--workers 1 · Pillow · ReportLab"]
        DB[("SQLite (WAL)<br/>+ data/storage")]
    end

    subgraph PrintPC["인화 전용 Windows PC"]
        PA["CodeonPrintAgent.exe<br/>.NET 8 WinForms Tray"]
        PR["Canon SELPHY CP1500<br/>USB · Postcard 무음인쇄"]
    end

    Client -->|HTTPS 443| N
    N -->|/api/* 프록시| F
    F <--> DB
    PA -->|HTTPS Polling<br/>/api/agent/*| N
    PA -->|Windows Print Spooler| PR
```

> [!IMPORTANT]
> **설계상 핵심 제약 2가지 (코드 수정 시 반드시 유지)**
> 1. **백엔드 단일 워커 (`--workers 1`)**: SQLite WAL 동시 쓰기 경합 방지 및 인메모리 상태(`reset_lock.py`, `print_readiness.py`) 일관성 유지를 위해 `uvicorn`은 반드시 단일 워커로 실행합니다.
> 2. **인화 에이전트 아웃바운드 폴링**: `CodeonPrintAgent.exe`가 서버를 향해 `/api/agent/*`를 주기적으로 폴링하므로, 학교/행사장 내부망 PC에서도 **포트포워딩이나 방화벽 인바운드 개방 없이** 바로 인쇄할 수 있습니다.

### 2. 실제 현장 연결 방식 및 운영 구조

#### 1) 여러 가지 연결·구성 방법
- **방법 A. 클라우드 서버 + 현장 기기 분산 연결 (실운영 표준)**: Ubuntu 클라우드 서버(`https://photo.cdoeroom.cloud`)에 웹과 백엔드를 띄워두고, 현장의 모든 기기가 각자 인터넷(학교 Wi-Fi 또는 핫스팟)으로 접속합니다.
  - **촬영 태블릿**: Samsung Galaxy Tab S6 Lite 브라우저/PWA로 `https://photo.cdoeroom.cloud` 접속 (가로/세로 회전 모두 지원, PC 웹캠에서도 동일 동작; 기본 촬영·합성 비율은 **세로 3:4 `510×680`, 전체 `1200×1800` 세로 4컷**)
  - **전광판**: `https://photo.cdoeroom.cloud/display` (`DISPLAY_DEVICE_TOKEN` 입력)
  - **관리자**: `https://photo.cdoeroom.cloud/admin`
  - **인화 전용 Windows PC**: **Canon SELPHY CP1500** USB 연결 + `CodeonPrintAgent.exe` 실행
- **방법 B. 로컬 PC 단독 연결 (개발·사전 테스트·오프라인 비상용)**: Windows 노트북 1대에서 [`run.bat`](run.bat)으로 백엔드(`:8000`) + 프론트(`:5173`)를 띄우고, 같은 PC에서 `CodeonPrintAgent.exe`(`http://localhost:8000`) 실행
- **방법 C. 인화 PC 교체 / 다중 운영 비상 연결**: 인화 노트북/드라이버 문제 시, 드라이버가 잡힌 다른 Windows PC에서 `print-agent-dist.zip`을 풀어 실행한 뒤 `/admin` → **인화 관리**에서 새 에이전트 토큰을 발급받아 입력하면 대기열 작업을 그대로 이어서 출력 가능

> [!WARNING]
> **HTTPS가 아니면 카메라(사진 촬영)가 안 켜지는 이유**  
> 브라우저는 보안 정책(`Secure Context`)상 **`https://` 또는 `http://localhost`**에서만 `navigator.mediaDevices.getUserMedia()`(카메라 접근)를 허용합니다. 로컬 PC에 외부 태블릿을 사설 IP(`http://192.168.x.x:5173`)로 직접 연결하면 카메라가 차단되므로, 외부 태블릿 연결 시에는 반드시 HTTPS(Nginx + SSL 또는 터널)를 거쳐야 합니다.

#### 2) 실제 현장 운영 흐름 (End-to-End)
1. **사전 준비**: `/admin`에서 `1200×1800` PNG 프레임 등록, 인화지 재고 입력, 티켓 일괄 발급 및 A4 양면 티켓 PDF(4/6/10매, X/Y mm 정렬 보정) 출력·재단, `CodeonPrintAgent.exe` 온라인 확인, `/display` 실행.
2. **부스 촬영 (`/`)**: QR 스캔/코드 입력 → 대표 수령인·개인정보 동의 → 프레임 선택 → 6컷 촬영 중 4컷 선택(최대 1회 재촬영) → 매수 확정 → 백엔드(`image_service.py`)가 `1200×1800` 합성본 생성 및 재고 예약·차감, 인화 대기열 등록.
3. **무음 자동 인화 & 전광판**: `CodeonPrintAgent.exe`가 `/api/agent/heartbeat` · `/api/agent/poll`로 이미지·매수만 받아(개인정보 비노출) 무음 인쇄 후 `/api/agent/jobs/{jobId}/report`로 결과 보고 → `/display` 실시간 갱신.
4. **수령 및 다운로드 (`/share`)**: 운영자가 `/admin`에서 수령 완료 처리(중복 수령 차단) · 방문객은 `/share`에서 본인 코드로 완성본 저장.

#### 3) 주요 화면 미리보기 (로컬 실구동 캡처)
| 키오스크 메인 (`/`) | 사진 다운로드 (`/share`) |
| :---: | :---: |
| ![키오스크 메인](docs/images/kiosk.png) | ![사진 다운로드](docs/images/share.png) |

| 실시간 전광판 인증 (`/display`) | 관리자 로그인 (`/admin`) |
| :---: | :---: |
| ![전광판 인증](docs/images/display.png) | ![관리자 로그인](docs/images/admin-login.png) |

### 3. 부스 프레임 제작 규정 (`1200×1800`) 및 자동 인식 가이드

- **권장 해상도**: **`1200 × 1800 px`** PNG (300DPI, 4×6 인치 Postcard 비율 — 다른 크기를 올려도 `1200×1800`으로 자동 리사이즈됨)
- **레이어 합성 순서 (아래 → 위)**: **배경 PNG(필수)** → **4컷 사진 슬롯(`slots`)** → **오버레이 PNG(선택, 로고·날짜·스티커)**

#### 📐 1200×1800px 기준 기본 4컷 좌표 배치 (`DEFAULT_SLOTS`, [`bootstrap_service.py`](backend/app/services/bootstrap_service.py))
좌표 원점 `(0, 0)`은 좌측 상단(`X`: 오른쪽 `0~1200`, `Y`: 아래쪽 `0~1800`)입니다.

| 컷 위치 | X | Y | W | H | 끝 좌표 (`X+W`, `Y+H`) | 비율 |
| --- | ---: | ---: | ---: | ---: | :---: | :---: |
| **1컷 (좌상단)** | `66` | `140` | `510` | `680` | `(576, 820)` | 3 : 4 |
| **2컷 (우상단)** | `624` | `140` | `510` | `680` | `(1134, 820)` | 3 : 4 |
| **3컷 (좌하단)** | `66` | `850` | `510` | `680` | `(576, 1530)` | 3 : 4 |
| **4컷 (우하단)** | `624` | `850` | `510` | `680` | `(1134, 1530)` | 3 : 4 |

- 여백: 좌우 `66px`, 가운데 `48px`, 상단 `140px`, 위아래 `30px`, 하단 푸터 `y = 1530 ~ 1800` (`270px`, 인쇄 잘림 방지를 위해 로고/문구는 `y = 1600 ~ 1700` 부근 권장)

> [!TIP]
> **프레임 자동 인식 & 상단 미리보기 팁 (`/admin` → 시스템 · 운영 → 프레임 관리)**
> - `_detect_four_slots`([`frames.py`](backend/app/api/frames.py))가 **투명 구멍 4개** 또는 **단색 채우기 사각형 4개**를 자동 탐지합니다.
> - **`영역 자동 맞추기`** 클릭 → **`저장 및 미리보기`** 클릭 → **페이지 맨 위로 스크롤**하면 상단 프레임 카드 썸네일에서 **1~4컷이 프레임 안에 실제로 들어간 모습**을 바로 확인할 수 있습니다.

| 기본 심플 프레임 | 학교 동아리 프레임 | 크리스마스 프레임 |
| :---: | :---: | :---: |
| ![심플 프레임](backend/data/storage/frames/simple_thumb.png) | ![코드온 학교 프레임](backend/data/storage/frames/codeon-school_thumb.png) | ![크리스마스 프레임](backend/data/storage/frames/christmas_thumb.png) |

### 4. 유지보수 치트시트 (어디를 고치면 뭐가 바뀌는가?)

| 수정하고 싶은 기능 | 수정할 파일 (핵심 위치) | 비고 |
| --- | --- | --- |
| **촬영 컷수 / 카운트다운 / 재촬영 제한** | [`frontend/src/pages/KioskPage.tsx`](frontend/src/pages/KioskPage.tsx), [`backend/app/api/kiosk.py`](backend/app/api/kiosk.py) | 6컷 촬영 중 4컷 선택, 재촬영 최대 1회 |
| **1200×1800 이미지 합성** | [`backend/app/services/image_service.py`](backend/app/services/image_service.py) | Pillow 기반 `bg → 4컷 슬롯 → overlay` |
| **프레임 자동 슬롯 인식** | [`backend/app/api/frames.py`](backend/app/api/frames.py) (`_detect_four_slots`) | 투명 영역 / 단색 placeholder 탐색 |
| **A4 양면 티켓 PDF / `/share` 문구** | [`backend/app/services/pdf_service.py`](backend/app/services/pdf_service.py) | 4/6/10매 배치, QR, 뒷면 안내 문구 |
| **재고 예약·차감·초과 차단** | [`backend/app/services/inventory_service.py`](backend/app/services/inventory_service.py) | 요청 시 예약, 완료 시 차감 |
| **관리자 권한 / 재인증 TTL** | [`backend/app/core/deps.py`](backend/app/core/deps.py), [`backend/app/api/auth.py`](backend/app/api/auth.py) | `super_admin` / `operator`, `DEFAULT_REAUTH_TTL_SECONDS=60` |
| **Print Agent 폴링 / 무음 인쇄** | [`print-agent/CodeonPrintAgent/ApiClient.cs`](print-agent/CodeonPrintAgent/ApiClient.cs), [`PrinterService.cs`](print-agent/CodeonPrintAgent/PrinterService.cs) | `StandardPrintController`, `Postcard` 용지 |

### 5. 도메인·URL·포트 지정 위치

> [!NOTE]
> 운영 도메인 **`photo.cdoeroom.cloud`** 및 백엔드 포트 **`8010`**이 아래 파일들에 지정되어 있습니다. 도메인·서버 이전 시 일괄 수정하세요.

- [`backend/app/core/config.py`](backend/app/core/config.py), [`backend/.env.example`](backend/.env.example), [`deploy/env/backend.ubuntu.env`](deploy/env/backend.ubuntu.env) (`BASE_URL`, `CORS_ORIGINS`, 경로)
- [`backend/app/services/pdf_service.py`](backend/app/services/pdf_service.py), [`frontend/src/pages/DisplayBoardPage.tsx`](frontend/src/pages/DisplayBoardPage.tsx) (`photo.cdoeroom.cloud/share`)
- [`print-agent/CodeonPrintAgent/AgentConfig.cs`](print-agent/CodeonPrintAgent/AgentConfig.cs), [`MainForm.cs`](print-agent/CodeonPrintAgent/MainForm.cs) (`ServerUrl` 기본값·툴팁)
- [`deploy/nginx/photo.cdoeroom.cloud.conf`](deploy/nginx/photo.cdoeroom.cloud.conf), [`deploy/systemd/codeon-photobooth.service`](deploy/systemd/codeon-photobooth.service), [`deploy/scripts/deploy.sh`](deploy/scripts/deploy.sh) (Nginx `server_name`, SSL, 포트 `8010`, `--workers 1`)

### 6. 로컬 실행 · Print Agent · 프로덕션 배포 요약
- **로컬 실행**: Windows에서 [`run.bat`](run.bat) 실행 (또는 `backend`에서 `uvicorn app.main:app --reload --port 8000`, `frontend`에서 `npm run dev`)
- **검증**: `cd backend && pytest` / `cd frontend && npm run build`

> [!CAUTION]
> **GitHub 100MB 제한 및 운영 `.env` 주의**  
> `self-contained/CodeonPrintAgent.exe`(약 146MB)는 GitHub Releases(`print-agent-dist.zip`)에 보관합니다. 운영 `.env`는 `APP_ENV=production`, `SESSION_COOKIE_SECURE=true`로 설정하고 공개 저장소에 올리지 마세요.

#### 서버 `.env` 환경변수 설정 가이드 (`backend/.env`)
서버 인프라·보안 키는 웹 UI에서 편집하지 않고, 서버 터미널(SSH)에서 `backend/.env` 파일로만 관리합니다.
1. 처음 설치 시 예시 파일을 복사해 `.env`를 생성합니다:
   ```bash
   cd /home/ubuntu/codeon-photobooth/backend
   cp .env.example .env
   nano .env
   ```
2. 주요 항목 설명 및 발급/설정 방법:
   | 변수명 | 설명 | 설정 방법 / 예시 |
   | --- | --- | --- |
   | `APP_ENV` | 실행 모드 | 운영 서버는 `production`, 로컬 개발은 `development` |
   | `BASE_URL` | 서비스 대표 주소 | `https://photo.cdoeroom.cloud` (끝에 `/` 제외) |
   | `SECRET_KEY` | 세션·다운로드 토큰 서명 비밀키 | 터미널에서 `python3 -c "import secrets; print(secrets.token_urlsafe(48))"` 실행 후 결과 붙여넣기 |
   | `SESSION_COOKIE_SECURE` | HTTPS 전용 쿠키 | 운영(HTTPS)은 `true`, 로컬(`http://localhost`)은 `false` |
   | `CORS_ORIGINS` | 허용 프론트엔드 출처 | `https://photo.cdoeroom.cloud` (여러 개면 `,`로 구분) |
   | `DATABASE_URL` | SQLite DB 경로 | 기본값 `sqlite:///./data/photobooth.db` 유지 권장 |
   | `STORAGE_DIR` / `BACKUP_DIR` / `LOG_DIR` | 사진·백업·로그 저장 경로 | 기본값 `./data/storage`, `./data/backups`, `./data/logs` |
   | `DISPLAY_DEVICE_TOKEN` | 초기 전광판 인증 토큰 | 초기 부트스트랩용 임의 문자열 (운영 중 `/admin`에서 재발급 가능) |
   | `SMTP_HOST` | SMTP 메일 서버 | Gmail 기준 `smtp.gmail.com` |
   | `SMTP_PORT` | SMTP 포트 | TLS 기준 `587` |
   | `SMTP_USER` | 발신용 Gmail 계정 이메일 | 예: `yourclub@gmail.com` |
   | `SMTP_PASSWORD` | Gmail 16자리 앱 비밀번호 | [Google 계정 보안](https://myaccount.google.com/security)에서 **2단계 인증** 활성화 후 [앱 비밀번호](https://myaccount.google.com/apppasswords)에서 16자리 발급 (공백 없이 입력) |
   | `SMTP_FROM_NAME` | 메일 발신자 표시 이름 | 예: `코드온 포토부스` |
3. **Gmail SMTP 설정 상세 순서 (1:1 문의 메일 알림용)**:
   - Gmail은 일반 로그인 비밀번호로 SMTP 발송이 차단되므로 반드시 **앱 비밀번호**를 사용해야 합니다.
   - ① 발신에 사용할 Google 계정에서 **2단계 인증** 켜기 (`https://myaccount.google.com/security`)
   - ② **앱 비밀번호** 페이지(`https://myaccount.google.com/apppasswords`)에서 앱 이름(예: `코드온 포토부스`) 입력 후 생성 → 표시되는 **16자리 비밀번호** 복사
   - ③ `backend/.env`에 아래 항목 입력:
     ```env
     SMTP_HOST=smtp.gmail.com
     SMTP_PORT=587
     SMTP_USER=yourclub@gmail.com
     SMTP_PASSWORD=abcdefghijklmnop
     SMTP_FROM_NAME=코드온 포토부스
     ```
   - ④ `/admin` → **문의 내역** → **이메일 · 알림 설정**에서 관리자 알림을 받을 이메일(`알림 이메일 1` 필수, 최대 2개)과 메일 제목·본문 양식을 확인/저장합니다.
4. `.env` 수정 후에는 반드시 서버를 재시작해야 반영됩니다:
   ```bash
   cd /home/ubuntu/codeon-photobooth && ./restart.sh
   ```

#### `print-agent-dist.zip` 실행 및 SmartScreen 통과
1. Canon SELPHY CP1500 공식 Windows 드라이버 설치 후 GitHub **Releases**에서 `print-agent-dist.zip` 압축 해제 (`self-contained\CodeonPrintAgent.exe` 실행).
2. 처음 실행 시 코드 서명이 없어 **"Windows의 PC 보호"** 창이 뜨면 **`추가 정보`** → **`실행`**을 클릭합니다:

   ![Windows SmartScreen 경고창](docs/images/smartscreen-warning.png)

3. `/admin` → **인화 관리**에서 토큰 발급 후 에이전트에 서버 주소·토큰·프린터(`Canon SELPHY CP1500`)·용지(`Postcard`)를 입력하고 **`설정 저장`** 클릭.
   - 버튼: `새로고침`, `드라이버 설정(여백없음)`, `로컬 테스트 인화`, `수동 인화(파일)`, `일시정지`, `완전 종료`
   - 송수신: `POST /api/agent/heartbeat`, `POST /api/agent/poll` → 이미지 `GET` → `POST /api/agent/jobs/{jobId}/report`

- **Ubuntu 서버 반영**:
  ```bash
  cd /home/ubuntu/codeon-photobooth && git pull && cd frontend && npm run build && cd .. && ./restart.sh
  ```

### 7. 관리자 제어 · 비밀번호 변경 · 오류 트러블슈팅
- **비밀번호 변경/재설정**: `cd backend && python -m app.cli create-admin --username admin --role super_admin` (기존 계정 비밀번호 즉시 덮어씀, 최소 8자)
- **트러블슈팅**:
  - **`500` 오류**: `sudo journalctl -u codeon-photobooth.service -n 100 --no-pager`, `data/logs/`, `/admin` → 시스템·운영 → 오류 로그 확인
  - **`502` / `413` 오류**: `/var/log/nginx/error.log` 확인 (`8010` 백엔드 다운 시 `./restart.sh`, 업로드 `35M` 초과 확인)
  - **프린터 대기열에만 쌓이고 출력 안 될 때**: Windows 프린터 대기열 전체 취소 + 프린터 전원/Spooler 재시작, 드라이버/`Postcard` 확인, 필요 시 예비 PC로 `print-agent-dist.zip` 이동 연결
  - **카메라 차단**: `https://` 또는 `http://localhost` 접속 여부 및 브라우저 카메라 권한 확인
- **2026 발표회 실운영 장애/회고 상세 분석**: [`docs/POST_EVENT_NOTES.md`](docs/POST_EVENT_NOTES.md) 참고

### 8. 상세 문서 목록 (`docs/`)
- [`docs/POST_EVENT_NOTES.md`](docs/POST_EVENT_NOTES.md): 2026 동아리 발표회 실운영 중 발생한 인쇄 대기열·매수·버벅임 문제 원인 분석 (EN/KO)
- [`docs/OPERATION_MANUAL.md`](docs/OPERATION_MANUAL.md) · [`docs/UBUNTU_DEPLOY_GUIDE.md`](docs/UBUNTU_DEPLOY_GUIDE.md) · [`docs/HARDWARE_TEST_CHECKLIST.md`](docs/HARDWARE_TEST_CHECKLIST.md) · [`docs/AUDIT_REPORT.md`](docs/AUDIT_REPORT.md) · [`docs/FINAL_QA_REPORT.md`](docs/FINAL_QA_REPORT.md)

### 9. 최근 주요 업데이트 및 수정 내역 (코드 검증 완료)

1. **1:1 문의 시스템 (`/inquiry`) 및 관리자 `문의 내역` 개편**
   - [`InquiryPage.tsx`](frontend/src/pages/InquiryPage.tsx), [`EmailSplitInput.tsx`](frontend/src/components/ui/EmailSplitInput.tsx): 분리형 이메일 입력(`아이디 @ 도메인 + 선택 드롭다운`), 첨부파일(이미지·문서 최대 3개, 각 10MB 이하), 다른 기기에서 내 문의 조회, 추가 문의 남기기 및 `문의 보내기` 버튼 여백 개선.
   - [`InquiriesTab.tsx`](frontend/src/components/admin/InquiriesTab.tsx), [`AdminPage.tsx`](frontend/src/pages/AdminPage.tsx), [`inquiry.py`](backend/app/api/inquiry.py): 사이드바 **`문의 내역`** 탭 및 우측 답변 대기 개수 상시 배지 추가, **촬영 · 수령 관리**와 동일한 2단 검색/상세 레이아웃 적용, `종료` 상태 제거 후 `답변 대기` / `답변 완료` 2단계 + 전체/대기/완료 건수 실시간 카운팅.
   - **`이메일 · 알림 설정` 모달**: 관리자 알림 수신 이메일(최대 2개, `알림 이메일 1` 필수)과 관리자 알림/학생 답변 알림 메일 제목·본문 양식 편집, 클릭 가능한 한글 변수 버튼, 실시간 미리보기, `기본값 복원` 기능 제공.
   - [`email_service.py`](backend/app/services/email_service.py), [`settings_service.py`](backend/app/services/settings_service.py): 학생 답변 메일 본문 상세화 및 설정 템플릿 기반 발송.
2. **필수 입력(`*`) 표시 전 페이지 통일**
   - [`InquiryPage.tsx`](frontend/src/pages/InquiryPage.tsx), [`SharePage.tsx`](frontend/src/pages/SharePage.tsx), [`KioskPage.tsx`](frontend/src/pages/KioskPage.tsx): `/admin` 외 모든 사용자 페이지 입력 폼(문의 작성, 다른 기기 문의 조회, 추가 문의, `/share` 수령인 조회, 키오스크 촬영 코드·대표 수령인·개인정보 동의)에 빨간 `*` 표시 및 `* 표시는 필수 입력 항목입니다.` 안내 적용.
3. **서버 자동 상태 점검 및 대시보드 미해결 오류 확장**
   - [`audit_service.py`](backend/app/services/audit_service.py), [`email_service.py`](backend/app/services/email_service.py), [`main.py`](backend/app/main.py), [`DashboardTab.tsx`](frontend/src/components/admin/DashboardTab.tsx):
     - 기존 시스템·프린터·인화 오류 외에 **인화지·카트리지 부족(`PAPER_LOW`, `CARTRIDGE_LOW`)**, **키오스크(`/photo`)·전광판(`/display`) 연결 끊김(`KIOSK_OFFLINE`, `DISPLAY_OFFLINE`)**, **Print Agent 미등록(`AGENT_MISSING`)**, **관리자 알림 이메일 미설정(`ADMIN_NOTIFY_EMAIL_MISSING`)**, **`.env` 개별 항목 미설정(`ENV_*`)**, **SMTP 발송 실패(`SMTP_SEND_FAILED`)**, **`/share`·`/inquiry`·`/admin` 웹 요청 오류(`HTTP_4xx`/`HTTP_5xx`)** 까지 대시보드 미해결 오류에 자동 반영되며, 상태가 정상으로 돌아오면 서버가 자동으로 해결 처리.
4. **브랜드명·브라우저 탭 제목 · 설정 저장 확인 및 관리자 UI 정리**
   - [`SystemOpsTab.tsx`](frontend/src/components/admin/SystemOpsTab.tsx), [`AdminPage.tsx`](frontend/src/pages/AdminPage.tsx), [`kiosk.py`](backend/app/api/kiosk.py), [`share.py`](backend/app/api/share.py), [`admin_ops.py`](backend/app/api/admin_ops.py):
     - `브라우저 탭 제목`(`site_tab_title`), `상단 영문 브랜드명`(`brand_en_name`), `상단 브랜드 제목`(`brand_ko_title`, `학교명+동아리명 자동` 체크박스 포함)을 설정에서 변경 가능하며 `/`, `/share`, `/inquiry`, `/display`, `/admin` 전체에 적용.
     - `기본 촬영 화면 방향` 라벨 정리 및 `기기 자동` 옵션 제거(`세로 (2:3)` / `가로 (3:2)`).
     - 주요 설정 수정 후 미저장 상태에서 다른 탭/메뉴 이동 시 **`변경 사항 저장 확인` 모달(`취소` / `저장`)** 및 브라우저 이탈 경고 추가.
     - Print Agent에서 미사용하던 `인화 여백 보정 X/Y (mm)` 제거 및 `/share 문의·소통 창구 설정`, 웹 `이메일 (Gmail SMTP)` 설정 카드 제거(`.env` 전용 관리로 일원화).
   - [`InventoryTab.tsx`](frontend/src/components/admin/InventoryTab.tsx), [`admin_ops.py`](backend/app/api/admin_ops.py): `초기 수량 설정` 입력칸·버튼 크기 확대, `불량 및 폐기 기록`·`사용량 & 잉크 카트리지` 카드 상하 정렬, 하단 **`인화 · 불량 · 재고 변동 이력 (최근 200건)`** 필터(`전체`/`인화 차감`/`불량/폐기`/`입고·조정`/`카트리지`) 및 한글 배지 적용.
5. **Windows Print Agent 인화 대기·용지 보충 처리 개선**
   - [`MainForm.cs`](print-agent/CodeonPrintAgent/MainForm.cs), [`PrinterService.cs`](print-agent/CodeonPrintAgent/PrinterService.cs): 인화 중 용지/카트리지 부족(`PAPEROUT`, `USER_INTERVENTION` 등) 시 최대 30분(`1800초`) 대기하며 보충 안내(`onWaitingNotice`)를 서버로 실시간 보고하도록 개선 *(새 `.exe` 반영 시 `dotnet publish` 재빌드 필요)*.
