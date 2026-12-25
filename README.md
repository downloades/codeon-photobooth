# 📸 코드온 포토부스 (CODEON PHOTOBOOTH)

![FastAPI](https://img.shields.io/badge/Backend-FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/Frontend-React%2018%20%2B%20Vite%206-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/Language-TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![DotNet](https://img.shields.io/badge/Print%20Agent-.NET%208%20WinForms-512BD4?style=flat-square&logo=dotnet&logoColor=white)
![SQLite](https://img.shields.io/badge/Database-SQLite%20WAL-003B57?style=flat-square&logo=sqlite&logoColor=white)
![Nginx](https://img.shields.io/badge/Proxy-Nginx%20%2B%20systemd-009639?style=flat-square&logo=nginx&logoColor=white)

치동고등학교 코딩 동아리 **코드온(CODEON)** 2026년 동아리 발표회(2026.12.24) 실운영을 위해 제작된 풀스택 포토부스 시스템입니다.  
티켓 발급(QR/코드) → 태블릿 키오스크 4컷 촬영 → 1200×1800 이미지 합성 → Windows 인쇄 에이전트 무음 출력 → 전광판 실시간 안내 → 사진 다운로드(`/share`) → 관리자 수령·재고·백업 관리까지 하나의 파이프라인으로 동작합니다.

> [!NOTE]
> **실운영 기준 기기 및 개발 PC 검증 환경**
> - **실운영 기준 기기**: **Windows 11** (인화 PC · 개발 PC) + **Android — Samsung Galaxy Tab S6 Lite** (촬영 태블릿)
> - **검증된 개발/빌드 환경 버전**: `Windows 11 Pro (10.0.26200)` · `Node.js v24.15.0` · `npm 11.12.1` · `Python 3.13.9` · `.NET SDK 8.0.425`

---

## 1. 전체 시스템 아키텍처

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

---

## 2. 실제 현장 연결 방식 및 운영 구조

### 1) 여러 가지 연결·구성 방법

#### 방법 A. 클라우드 서버 + 현장 기기 분산 연결 (실운영 표준)
- **구성**: Ubuntu 클라우드 서버(`https://photo.cdoeroom.cloud`)에 웹과 백엔드를 띄워두고, 현장의 모든 기기가 각자 인터넷(학교 Wi-Fi 또는 핫스팟)으로 접속합니다.
  - **촬영 태블릿**: Samsung Galaxy Tab S6 Lite 브라우저/PWA로 `https://photo.cdoeroom.cloud` 접속
    - 태블릿을 **가로/세로로 자유롭게 돌려도** 화면 회전 상태가 유지되며, PC 웹캠에서도 동일하게 촬영할 수 있습니다.
    - 단, **기본 촬영 및 합성 비율은 세로 3:4(`510×680`, 전체 `1200×1800` 세로 4컷)** 기준으로 설계되어 있습니다.
  - **전광판 모니터/노트북**: `https://photo.cdoeroom.cloud/display` 접속 후 `DISPLAY_DEVICE_TOKEN` 입력
  - **운영자 PC/태블릿**: `https://photo.cdoeroom.cloud/admin` 접속
  - **인화 전용 Windows PC**: **Canon SELPHY CP1500**을 USB로 연결하고 `CodeonPrintAgent.exe` 실행 (서버 주소 `https://photo.cdoeroom.cloud`)

#### 방법 B. 로컬 PC 단독 연결 (개발·사전 테스트·오프라인 비상용)
- **구성**: Windows 노트북 1대에서 루트의 [`run.bat`](run.bat)을 실행해 백엔드(`:8000`)와 프론트엔드(`:5173`)를 동시에 띄우고, 같은 PC에서 `CodeonPrintAgent.exe`(서버 주소 `http://localhost:8000`)를 실행합니다.

> [!WARNING]
> **HTTPS가 아니면 카메라(사진 촬영)가 안 켜지는 이유**  
> 브라우저는 보안 정책(`Secure Context`)상 **`https://` 또는 `http://localhost`**에서만 `navigator.mediaDevices.getUserMedia()`(카메라 접근)를 허용합니다. 로컬 PC에 외부 태블릿을 사설 IP(`http://192.168.x.x:5173`)로 직접 연결하면 카메라가 차단되므로, 외부 태블릿 연결 시에는 반드시 HTTPS(Nginx + SSL 또는 터널)를 거쳐야 합니다.

#### 방법 C. 인화 PC 교체 / 다중 운영 비상 연결
- 현장 인화 노트북이나 USB 드라이버에 문제가 생길 경우, 미리 드라이버가 잡힌 다른 Windows PC에서 `print-agent-dist.zip`을 풀어 실행한 뒤 `/admin` → **인화 관리**에서 새 에이전트 토큰을 발급받아 입력하면 대기열에 쌓여 있던 작업을 그대로 이어서 인쇄할 수 있습니다.

---

### 2) 실제 현장 운영 흐름 (End-to-End 구조)

1. **사전 준비 (행사 시작 전)**
   - `/admin` → **프레임 관리**에서 `1200×1800` PNG 프레임(배경/오버레이)을 등록합니다.
   - **재고 관리**에서 보유 중인 인화지 수량을 입력합니다.
   - **티켓 관리**에서 참가 인원만큼 티켓을 일괄 발급하고 **A4 양면 티켓 PDF**(4/6/10매)로 출력·재단합니다. (`정렬 테스트 PDF`로 앞뒷면 X/Y mm 오차 보정)
   - 인화 PC에 `CodeonPrintAgent.exe`를 연결해 온라인 상태를 확인하고, 전광판 모니터에 `/display`를 띄워둡니다.
2. **부스 촬영 (태블릿 `/`)**
   - 방문객이 티켓 앞면의 QR 코드를 스캔하거나 촬영 코드를 입력합니다.
   - 대표 수령인 정보와 개인정보 동의를 입력하고 프레임을 고른 뒤 4컷을 촬영합니다(최대 1회 재촬영 가능).
   - 인화 매수를 선택해 확정하면 백엔드(`image_service.py`)가 `1200×1800` 합성 이미지를 생성하고, 인화지 재고를 예약·차감한 뒤 인화 대기열에 작업을 넣습니다.
3. **무음 자동 인화 & 전광판 안내**
   - `CodeonPrintAgent.exe`가 `/api/agent/heartbeat` · `/api/agent/poll`로 주기적 폴링을 수행해 대기 중인 합성 이미지와 매수만 받아옵니다(개인정보는 에이전트로 전송되지 않음).
   - Windows Print Spooler를 통해 확인 창 없이(`StandardPrintController`) Canon SELPHY CP1500으로 인쇄하고, 결과를 `/api/agent/jobs/{jobId}/report`로 보고하면 `/display` 전광판 대기번호 상태가 실시간으로 갱신됩니다.
4. **수령 및 사진 파일 다운로드 (`/share`)**
   - 운영자가 `/admin`에서 대기번호·수령인을 확인해 인화지를 전달하고 **수령 완료** 처리합니다(중복 수령 차단).
   - 방문객은 티켓 뒷면이나 전광판에 안내된 `/share` 페이지에서 본인 코드로 완성본 사진 파일을 저장할 수 있습니다.

### 3) 주요 화면 미리보기 (로컬 실구동 캡처)

| 키오스크 메인 (`/`) | 사진 다운로드 (`/share`) |
| :---: | :---: |
| ![키오스크 메인](docs/images/kiosk.png) | ![사진 다운로드](docs/images/share.png) |

| 실시간 전광판 인증 (`/display`) | 관리자 로그인 (`/admin`) |
| :---: | :---: |
| ![전광판 인증](docs/images/display.png) | ![관리자 로그인](docs/images/admin-login.png) |

---

## 3. 부스 프레임 제작 규정 및 자동 인식 가이드

### 1) 프레임 이미지 규격 및 레이어 구조
- **권장 해상도**: **`1200 × 1800 px`** PNG (300DPI, 4×6 인치 Postcard 비율 — 다른 크기를 올려도 업로드·합성 시 `1200×1800`으로 자동 리사이즈됨)
- **레이어 합성 순서 (아래 → 위)**:
  1. **배경 PNG (필수)**: 사진 4장 **뒤(맨 아래)**에 깔리는 바탕 이미지 (테두리, 배경색, 패턴 등)
  2. **4컷 사진 슬롯 (`slots`, `X / Y / W / H`)**: 배경 위에 1~4컷 사진이 배치될 4개의 사각형 영역
  3. **오버레이 PNG (선택)**: 사진 4장 **위(맨 앞)**에 겹쳐지는 투명 PNG (로고, 날짜, 스티커, 테두리 장식 등)

#### 📐 1200×1800px 기준 기본 4컷 좌표 배치 (`DEFAULT_SLOTS`)
좌표 원점 `(0, 0)`은 **좌측 상단**이며, `X`는 오른쪽(`0~1200`), `Y`는 아래쪽(`0~1800`) 방향입니다. 포토샵/피그마/캔바 등에서 직접 프레임을 제작할 때는 아래 기본 좌표([`bootstrap_service.py`](backend/app/services/bootstrap_service.py))를 기준으로 뚫거나 배치하면 가장 깔끔합니다.

| 컷 위치 | X (시작) | Y (시작) | W (너비) | H (높이) | 끝 좌표 (`X+W`, `Y+H`) | 비율 |
| --- | ---: | ---: | ---: | ---: | :---: | :---: |
| **1컷 (좌상단)** | `66` | `140` | `510` | `680` | `(576, 820)` | 3 : 4 |
| **2컷 (우상단)** | `624` | `140` | `510` | `680` | `(1134, 820)` | 3 : 4 |
| **3컷 (좌하단)** | `66` | `850` | `510` | `680` | `(576, 1530)` | 3 : 4 |
| **4컷 (우하단)** | `624` | `850` | `510` | `680` | `(1134, 1530)` | 3 : 4 |

```text
(0,0) ──────────────────────── 1200 px ──────────────────────── (1200,0)
  │   상단 헤더 여백: 140px (y = 0 ~ 140)
  │   ┌──────────────────┐          ┌──────────────────┐
  │   │ 1컷 (66, 140)    │  ←48px→  │ 2컷 (624, 140)   │  (w=510, h=680)
  │   └──────────────────┘          └──────────────────┘
  │                    ↕ 상하 간격 30px (y = 820 ~ 850)
  │   ┌──────────────────┐          ┌──────────────────┐
  │   │ 3컷 (66, 850)    │  ←48px→  │ 4컷 (624, 850)   │  (w=510, h=680)
  │   └──────────────────┘          └──────────────────┘
  │←66→                                            ←66→
  │   하단 푸터 영역: y = 1530 ~ 1800 (270px)
  │   ※ 로고/문구는 인쇄 잘림 방지를 위해 y = 1600 ~ 1700 부근 배치 권장
(0,1800) ──────────────────────────────────────────────────── (1200,1800)
```

### 2) 자동 슬롯 인식(`영역 자동 맞추기`) 및 미리보기 확인 방법
관리자 페이지(`/admin` → **시스템 · 운영 → 프레임 관리**)에서는 사진 4컷이 들어갈 좌표를 일일이 계산하지 않아도 되도록 자동 인식 기능을 제공합니다.

> [!TIP]
> **프레임 자동 인식 & 상단 미리보기 팁**
> - **지원하는 2가지 이미지 제작 방식**:
>   1. **투명 구멍 방식**: 배경 PNG 또는 오버레이 PNG에서 4개의 사진 자리를 투명하게 뚫어 둔 경우
>   2. **단색 채우기 방식**: 무늬·패턴이 있는 배경 위에 사진이 들어갈 4개의 사각형을 단색(예: 회색 등)으로 칠해 둔 경우
> - **사용 순서**: 새 프레임 등록 또는 편집 창에서 **`영역 자동 맞추기`** 클릭 → **`저장 및 미리보기`** 클릭 → **페이지 맨 위로 스크롤**하면 상단 프레임 카드 썸네일에서 **1~4컷 사진이 실제로 프레임 안에 어떻게 들어가는지** 바로 확인할 수 있습니다. (오차가 있으면 `X / Y / W / H` 수동 미세 조정)

| 기본 심플 프레임 | 학교 동아리 프레임 | 크리스마스 프레임 |
| :---: | :---: | :---: |
| ![심플 프레임](backend/data/storage/frames/simple_thumb.png) | ![코드온 학교 프레임](backend/data/storage/frames/codeon-school_thumb.png) | ![크리스마스 프레임](backend/data/storage/frames/christmas_thumb.png) |

---

## 4. 유지보수 치트시트 (어디를 고치면 뭐가 바뀌는가?)

기존 코드를 수정하거나 내년 행사에 맞게 커스터마이징할 때 바로 찾아갈 수 있는 핵심 파일 맵입니다.

| 수정하고 싶은 기능 | 수정할 파일 (핵심 위치) | 비고 |
| --- | --- | --- |
| **촬영 컷수 / 카운트다운 / 재촬영 제한** | [`frontend/src/pages/KioskPage.tsx`](frontend/src/pages/KioskPage.tsx), [`backend/app/api/kiosk.py`](backend/app/api/kiosk.py) | 현재 6컷 촬영 중 4컷 선택, 재촬영 최대 1회 |
| **1200×1800 이미지 합성 / 필터 / 리사이즈** | [`backend/app/services/image_service.py`](backend/app/services/image_service.py) | Pillow 기반 `bg → 4컷 슬롯 → overlay` 합성 |
| **프레임 자동 슬롯 인식 알고리즘** | [`backend/app/api/frames.py`](backend/app/api/frames.py) (`_detect_four_slots`) | 투명 영역 / 단색 placeholder 탐색 로직 |
| **A4 양면 티켓 PDF 레이아웃 / 문구** | [`backend/app/services/pdf_service.py`](backend/app/services/pdf_service.py) | 4/6/10매 배치, QR, 뒷면 `/share` 안내 문구 |
| **재고 예약·차감·초과 차단 규칙** | [`backend/app/services/inventory_service.py`](backend/app/services/inventory_service.py) | 인화 요청 시 예약, 완료 시 차감 |
| **관리자 권한 / 재인증 TTL / 쿠키 보안** | [`backend/app/core/deps.py`](backend/app/core/deps.py), [`backend/app/api/auth.py`](backend/app/api/auth.py) | `super_admin` / `operator`, `DEFAULT_REAUTH_TTL_SECONDS=60` |
| **Print Agent 폴링 / 무음 인쇄 / 용지** | [`print-agent/CodeonPrintAgent/ApiClient.cs`](print-agent/CodeonPrintAgent/ApiClient.cs), [`PrinterService.cs`](print-agent/CodeonPrintAgent/PrinterService.cs) | `StandardPrintController`, `Postcard` 용지 설정 |

---

## 5. 도메인·URL·포트 지정 위치 (이전/재사용 시 필수 확인)

> [!NOTE]
> 현재 코드와 배포 설정에는 운영 도메인 **`photo.cdoeroom.cloud`** 및 백엔드 포트 **`8010`**이 아래 파일들에 지정되어 있습니다. 다른 도메인이나 서버 경로로 이전할 경우 아래 목록을 일괄 수정하세요.

| 구분 | 파일 경로 | 지정된 값 / 용도 |
| --- | --- | --- |
| 백엔드 기본 설정 | [`backend/app/core/config.py`](backend/app/core/config.py) | `BASE_URL` (`https://photo.cdoeroom.cloud`), `CORS_ORIGINS` 기본값 |
| 백엔드 환경 예시 | [`backend/.env.example`](backend/.env.example) | `BASE_URL`, `CORS_ORIGINS` 템플릿 |
| 운영 환경변수 | [`deploy/env/backend.ubuntu.env`](deploy/env/backend.ubuntu.env) | `BASE_URL`, `CORS_ORIGINS`, `/home/ubuntu/codeon-photobooth/data/...` 경로 |
| 티켓 PDF 문구 | [`backend/app/services/pdf_service.py`](backend/app/services/pdf_service.py) | 티켓 뒷면 안내 문구 (`photo.cdoeroom.cloud/share`) |
| 전광판 안내 문구 | [`frontend/src/pages/DisplayBoardPage.tsx`](frontend/src/pages/DisplayBoardPage.tsx) | 하단 사진 다운로드 안내 (`photo.cdoeroom.cloud/share`) |
| 인쇄 에이전트 | [`print-agent/CodeonPrintAgent/AgentConfig.cs`](print-agent/CodeonPrintAgent/AgentConfig.cs) | `ServerUrl` 기본값 (`https://photo.cdoeroom.cloud`) |
| 인쇄 에이전트 UI | [`print-agent/CodeonPrintAgent/MainForm.cs`](print-agent/CodeonPrintAgent/MainForm.cs) | 서버 주소 입력란 툴팁 예시 URL |
| Nginx 설정 | [`deploy/nginx/photo.cdoeroom.cloud.conf`](deploy/nginx/photo.cdoeroom.cloud.conf) | `server_name`, Let's Encrypt 인증서 경로, `frontend/dist` 경로, `/api/` → `127.0.0.1:8010` |
| systemd 서비스 | [`deploy/systemd/codeon-photobooth.service`](deploy/systemd/codeon-photobooth.service) | `WorkingDirectory`, `EnvironmentFile`, `uvicorn ... --port 8010 --workers 1` |
| 배포 스크립트 | [`deploy/scripts/deploy.sh`](deploy/scripts/deploy.sh) | Nginx 설정 파일명(`photo.cdoeroom.cloud.conf`) 및 `/home/ubuntu/codeon-photobooth` 경로 |

---

## 6. 기술 스택 및 주요 구성 요소

### 1) Frontend (`frontend/`)
- **스택**: React 18, TypeScript, Vite 6, Tailwind CSS v4, React Router v7, `jsqr`, `lucide-react`
- **PWA**: `public/sw.js`, `public/manifest.webmanifest` (Nginx에서 `sw.js`, `index.html`은 `no-store` 캐시 비활성화)
- **라우트 구성** ([`frontend/src/main.tsx`](frontend/src/main.tsx)):
  - `/` (`KioskPage.tsx`): Samsung Galaxy Tab S6 Lite 가로·세로 반응형 키오스크, QR 스캔(`jsQR`) 및 촬영 코드 정규화 입력, 대표 수령인 정보·개인정보 동의, 프레임 선택, 촬영/재촬영, 인화 매수 선택
  - `/share` (`SharePage.tsx`): 촬영 완료된 4컷 합성본 사진 조회 및 다운로드
  - `/display` (`DisplayBoardPage.tsx`): 운영 기기 토큰(`X-Display-Token`) 인증 기반 실시간 인화 현황 전광판 (개인정보 없이 공개 대기번호만 표시)
  - `/admin/*` (`AdminPage.tsx` + `components/admin/*`):
    - `DashboardTab`: 전체 현황 요약
    - `TicketsTab`: 티켓 일괄 발급, A4 4/6/10매 양면 PDF 생성 및 X/Y(mm) 정렬 보정, 재발급/영구삭제
    - `PrintQueueTab`: 인화 대기열 관리 및 Print Agent 상태·토큰 관리
    - `ClaimAndRecordsTab`: 수령 처리, 개인정보 기본 마스킹 및 비밀번호 재인증(60초 TTL) + 열람 감사 로그
    - `InventoryTab`: 인화지 재고 예약·차감·관리
    - `StatsTab`: 통계 및 Excel/CSV 내보내기
    - `SystemOpsTab`: 프레임 PNG 업로드/교체, SQLite DB 백업 및 시스템 초기화

### 2) Backend (`backend/`)
- **스택**: Python 3.11+, FastAPI, SQLAlchemy, Alembic, SQLite (WAL 모드), Pillow, ReportLab
- **API 라우터** ([`backend/app/main.py`](backend/app/main.py) 기준):
  - `auth.py`: 관리자 로그인/로그아웃, HttpOnly 쿠키 + CSRF 보호, 비밀번호 재인증
  - `kiosk.py`: 티켓 검증, 촬영 세션(`X-Capture-Session`), 4컷 업로드/재촬영/합성, 인화 요청
  - `tickets.py`: 티켓 일괄 생성, 양면 PDF 생성, 재발급, 수령 처리, 내보내기
  - `frames.py`: `1200×1800` PNG 프레임(배경/오버레이/썸네일) 및 자동 슬롯 관리
  - `print_agent.py`: Print Agent 폴링, 인화 작업 할당/완료/실패 보고(개인정보 비노출)
  - `admin_ops.py`: 재고, 통계, 활동/열람 감사 로그, DB 백업, 시스템 초기화(`/api/admin/system/reset`)
  - `share.py`: 완성본 사진 공유/다운로드
  - 공용 헬스체크: `GET /api/health`, `GET /api/system/reset-status`
- **보안 미들웨어**: `SecurityHeadersMiddleware` (`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `/api/` `Cache-Control: no-store`, DB 초기화 중 503 잠금 처리)

### 3) Windows 인쇄 전용 에이전트 (`print-agent/`)
- **스택**: C# / .NET 8.0 (`net8.0-windows`, WinForms System Tray + `System.Drawing.Printing` + `System.Printing.LocalPrintServer`)
- **특징**:
  - Windows Print Spooler 및 **Canon SELPHY CP1500** 드라이버 네이티브 연동
  - 확인 창 없는 무음 인쇄 (`StandardPrintController`), 용지 크기 `Postcard` (100×148mm)
  - Windows DPAPI를 이용한 에이전트 토큰 암호화 저장
  - 관리자 권한 없이 레지스트리(`HKCU\...\Run`) 시작프로그램 등록 지원

---

## 7. 디렉토리 구조

```text
codeon-photobooth/
├── backend/
│   ├── app/
│   │   ├── api/            # FastAPI 라우터 (auth, kiosk, tickets, frames, print_agent, admin_ops, share)
│   │   ├── core/           # 설정(config.py), DB(database.py), 보안(security.py), deps, reset_lock
│   │   ├── models/         # SQLAlchemy ORM 모델 (entities.py)
│   │   ├── schemas/        # Pydantic 요청/응답 스키마
│   │   ├── services/       # 이미지 합성, PDF 생성, 재고, 감사 로그, 부트스트랩, 설정 서비스
│   │   ├── cli.py          # DB 초기화 및 관리자 생성 CLI
│   │   └── main.py         # FastAPI 앱 엔트리포인트
│   ├── tests/              # E2E 통합 테스트 (test_photobooth_e2e.py)
│   ├── .env.example        # 환경변수 템플릿
│   └── requirements.txt
├── frontend/
│   ├── public/             # PWA manifest, sw.js, 아이콘
│   ├── src/
│   │   ├── api/            # 백엔드 API 클라이언트 (client.ts)
│   │   ├── components/     # 관리자 탭 컴포넌트 및 공용 UI
│   │   ├── pages/          # KioskPage, SharePage, DisplayBoardPage, AdminPage
│   │   ├── utils/          # 수령인 유효성 검증 등
│   │   └── main.tsx        # 라우터 및 Service Worker 등록
│   └── package.json
├── print-agent/
│   ├── CodeonPrintAgent/   # .NET 8 C# 소스 (MainForm, ApiClient, PrinterService, AgentConfig 등)
│   └── dist/               # 빌드된 .exe 출력 폴더 (.gitignore 제외, Releases에 별도 보관)
├── deploy/
│   ├── env/                # Ubuntu 운영용 .env 템플릿 (backend.ubuntu.env)
│   ├── logrotate/          # 로그 순환 설정
│   ├── nginx/              # Nginx 사이트 설정 (photo.cdoeroom.cloud.conf)
│   ├── scripts/            # deploy.sh, backup_restore.sh
│   └── systemd/            # codeon-photobooth.service (포트 8010, --workers 1)
├── docs/                   # 운영 매뉴얼, 배포 가이드, 하드웨어 체크리스트, QA/감사 보고서, images/
├── run.bat                 # Windows 로컬 통합 실행 스크립트
├── start.sh / stop.sh / restart.sh  # Ubuntu 서버 관리 스크립트
└── README.md
```

---

## 8. 로컬 개발 환경 실행, 빌드 및 배포

### 1) Backend (FastAPI + SQLite WAL)
```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate  |  Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
alembic upgrade head
python -m app.cli init-db
python -m app.cli create-admin --username admin --display-name "총괄관리자" --role super_admin
uvicorn app.main:app --reload --port 8000
```
- 개발 환경(`APP_ENV=development`)에서는 `http://localhost:8000/api/docs`에서 Swagger UI 확인 가능.

### 2) Frontend (React + Vite)
```bash
cd frontend
npm install
npm run dev
```
- Windows에서는 루트의 [`run.bat`](run.bat)을 실행하면 백엔드(`:8000`)와 프론트엔드(`:5173`)를 한 번에 띄울 수 있습니다:
  - Kiosk: `http://localhost:5173` · Admin: `http://localhost:5173/admin` · Display: `http://localhost:5173/display`

### 3) 테스트 및 프론트엔드 빌드 검증
```bash
# Backend E2E 통합 테스트
cd backend && pytest

# Frontend 타입 체크 + 프로덕션 빌드
cd frontend && npm run build
```

### 4) Windows Print Agent 빌드 및 릴리즈 연동
```powershell
cd print-agent/CodeonPrintAgent

# .NET 8 런타임이 설치된 PC용 (소용량)
dotnet publish -c Release -r win-x64 --no-self-contained -p:PublishSingleFile=true -o ../dist

# .NET 미설치 PC에서도 바로 실행되는 단독 실행 파일 (약 146MB)
dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o ../dist/self-contained
```

> [!CAUTION]
> **GitHub 100MB 제한 및 운영 `.env` 주의**
> - `self-contained/CodeonPrintAgent.exe`(약 146MB)는 GitHub 단일 파일 100MB 제한을 넘기 때문에 일반 `git push`가 아닌 **GitHub Releases(`print-agent-dist.zip`)**로 보관합니다.
> - 운영 서버의 `/home/ubuntu/codeon-photobooth/backend/.env`는 반드시 `APP_ENV=production`, `SESSION_COOKIE_SECURE=true`, 강력한 `SECRET_KEY`를 사용하고 공개 저장소에 올리지 마세요.

#### 릴리즈(`print-agent-dist.zip`) 압축 해제 후 서버 연동 방법
1. **프린터 드라이버 설치**: 인쇄용 Windows PC에 **Canon SELPHY CP1500**을 USB로 연결하고 공식 Windows 드라이버를 설치합니다.
2. **ZIP 다운로드 및 압축 해제**: GitHub 저장소 우측 **Releases**에서 `print-agent-dist.zip`을 내려받아 원하는 폴더에 압축을 풉니다.
   - `.NET 8`이 없는 일반 PC: `self-contained\CodeonPrintAgent.exe` 실행 (같은 폴더의 `.dll` 파일들과 함께 유지)
   - `.NET 8`이 이미 설치된 PC: 루트의 `CodeonPrintAgent.exe` 실행
3. **Windows SmartScreen(PC 보호) 경고창 통과 방법**:
   - 처음 실행 시 코드 서명 인증서가 없는 자체 빌드 `.exe`이기 때문에 아래와 같은 **"Windows의 PC 보호"** 파란 창이 뜹니다.
   - 창 왼쪽의 **`추가 정보`** 글자를 누른 뒤 아래에 나타나는 **`실행`** 버튼을 클릭하면 정상 실행됩니다.

   | Windows SmartScreen 차단 화면 (`추가 정보` → `실행` 클릭) |
   | :---: |
   | ![Windows SmartScreen 경고창](docs/images/smartscreen-warning.png) |

4. **서버(관리자 웹)에서 에이전트 토큰 발급**:
   - 관리자 페이지(`https://<도메인>/admin`) 로그인 → **인화 관리** 탭에서 새 Print Agent 등록 후 **에이전트 토큰** 복사
5. **에이전트 설정·버튼 사용법 및 서버 송수신 구조**:
   - 트레이 아이콘(또는 설정 창)에서 아래 항목을 입력하고 **`설정 저장`**을 누릅니다:
     - **서버 주소**: `https://photo.cdoeroom.cloud` (또는 변경한 `https://<새 도메인>`)
     - **에이전트 토큰**: 4번에서 복사한 토큰 (Windows DPAPI로 암호화 저장됨)
     - **프린터**: **`새로고침`** 클릭 후 `Canon SELPHY CP1500` 선택 → **`드라이버 설정(여백없음)`**으로 `Postcard (100×148mm)` / 여백없음 확인
   - **주요 버튼 설명**:
     - **`로컬 테스트 인화`**: 서버 연결 없이 프린터 드라이버가 정상 출력되는지 테스트 인쇄
     - **`수동 인화(파일)`**: 로컬에 저장된 이미지 파일을 직접 선택해 즉시 인쇄
     - **`일시정지`** / **`완전 종료`**: 대기열 폴링 일시 중단 또는 트레이 앱 종료
   - **서버 ↔ 에이전트 송수신 구조**:
     - `POST /api/agent/heartbeat` (에이전트 온라인/프린터 상태 보고)
     - `POST /api/agent/poll` (대기 중인 인쇄 작업 조회 → 완성본 이미지 `GET` 다운로드)
     - Windows Print Spooler 무음 인쇄 완료 후 `POST /api/agent/jobs/{jobId}/report`로 성공/실패 보고

### 5) 프로덕션 배포 (Ubuntu + Nginx + systemd)
- **서버 요구사항**: Ubuntu, Python 3.11+, Node.js 20+, Nginx, Certbot, `fonts-nanum`, `sqlite3`
- **배포 전 확인**: `ss -tulnp`로 `8010` 포트 미사용 확인, `free -h`, `df -h`로 리소스 여유 확인
- **최초 배포**: [`deploy/scripts/deploy.sh`](deploy/scripts/deploy.sh) 및 [`docs/UBUNTU_DEPLOY_GUIDE.md`](docs/UBUNTU_DEPLOY_GUIDE.md)
- **코드 수정 후 서버 반영**:
  ```bash
  cd /home/ubuntu/codeon-photobooth
  git pull
  cd frontend && npm run build && cd ..
  ./restart.sh
  ```

---

## 9. 관리자 제어 범위 · 비밀번호 변경 · 오류 트러블슈팅

### 1) `/admin`에서 수정 가능한 항목과 적용 범위
| 탭 | 수정/제어 가능한 항목 | 반영 시점 및 범위 |
| --- | --- | --- |
| **대시보드 / 티켓 관리** | 티켓 일괄 발급, A4 양면 PDF X/Y(mm) 보정, 티켓 재발급·영구삭제 | DB 즉시 반영 (재발급 시 기존 촬영본 연결 유지 가능) |
| **인화 관리** | 인화 대기열 재인쇄·취소, Print Agent 등록·토큰 재발급 | 에이전트 다음 폴링 주기에 즉시 반영 |
| **수령 · 기록** | 개인정보 마스킹 해제(비밀번호 재인증 60초 TTL), 수령 완료 처리, Excel/CSV 내보내기 | 즉시 반영 (열람 내역은 감사 로그에 기록) |
| **재고 관리** | 인화지 보유 수량 설정·증감 | 키오스크 매수 선택 및 접수 가능 여부 즉시 반영 |
| **시스템 · 운영** | 프레임 추가/활성·비활성/슬롯 좌표 수정/삭제, 부스 일시정지·안내문구, 행사명·보관일수, DB 백업·초기화 | 키오스크·전광판·공유 페이지에 즉시 반영 |

### 2) 관리자 비밀번호 변경 / 재설정 방법
현재 UI 상 비밀번호 변경 메뉴 대신 서버 CLI([`backend/app/cli.py`](backend/app/cli.py))로 **기존 계정의 비밀번호를 즉시 덮어쓰거나** 새 계정을 만들 수 있습니다 (최소 8자 이상):
```bash
cd backend
# Windows: .venv\Scripts\python.exe  |  Ubuntu: .venv/bin/python
python -m app.cli create-admin --username admin --role super_admin
# 실행 후 프롬프트에 새 비밀번호 입력 (기존 admin 계정의 비밀번호가 즉시 변경됨)
```

### 3) 오류 발생 시 트러블슈팅 (어디서 무엇을 볼 것인가)

| 증상 / 오류 | 확인할 위치 (로그 & 화면) | 원인 및 해결 방법 |
| --- | --- | --- |
| **웹 `500 Internal Server Error`** | 1. Ubuntu: `sudo journalctl -u codeon-photobooth.service -n 100 --no-pager`<br/>2. 로그 파일: `data/logs/`<br/>3. `/admin` → `시스템 · 운영` → **오류 로그** | 백엔드 예외(DB 잠금, 디스크 부족, 잘못된 이미지 파일 등). 로그의 Traceback 확인 후 조치 및 `./restart.sh` |
| **웹 `502 Bad Gateway` / 접속 불가** | `sudo systemctl status codeon-photobooth.service`<br/>`/var/log/nginx/error.log` | `8010` 포트 백엔드가 꺼진 상태. `./restart.sh`로 백엔드 재시작 및 Nginx reload |
| **웹 `413 Request Entity Too Large`** | `/var/log/nginx/error.log` | 업로드 이미지가 Nginx 제한(`client_max_body_size 15M`) 초과. 용량 축소 또는 Nginx 설정 상향 |
| **프린트가 안 될 때 (대기열에만 쌓임)** | 1. Windows **프린터 대기열**(`제어판 → 장치 및 프린터`)<br/>2. `CodeonPrintAgent.exe` 창 로그<br/>3. `/admin` → **인화 관리** | ① Windows 대기열에 걸려 출력 안 될 때: **대기열 모두 취소** 후 Canon SELPHY CP1500 공식 드라이버·`Postcard` 용지 재확인<br/>② 에이전트 오프라인/`401` 오류: `/admin`에서 토큰 재발급 후 에이전트에 다시 저장<br/>③ 다른 노트북에서 드라이버 호환이 안 될 때: 미리 검증된 PC에 `print-agent-dist.zip`을 옮겨 실행 |
| **태블릿 카메라가 안 켜질 때** | 브라우저 주소창(`https://` 여부) 및 사이트 카메라 권한 | `http://192.168.x.x` 같은 비암호화 주소에서는 브라우저가 카메라를 차단함 → 반드시 `https://` 또는 `localhost`로 접속 |
| **키오스크에 "점검 중" 배너가 뜰 때** | `/admin` → `시스템 · 운영` → 부스 접수 상태 / 재고 수량 | 운영자가 부스를 일시정지했거나 인화지 재고가 `0`일 때 발생. 재고 충전 및 일시정지 해제 |

---

## 10. 상세 문서 목록 (`docs/`)

- [`docs/OPERATION_MANUAL.md`](docs/OPERATION_MANUAL.md): 현장 운영 매뉴얼 (태블릿·전광판·프린터 세팅, 티켓 PDF 인쇄, 백업/개인정보 파기)
- [`docs/UBUNTU_DEPLOY_GUIDE.md`](docs/UBUNTU_DEPLOY_GUIDE.md): Ubuntu + Nginx + Certbot + systemd 배포 상세 가이드
- [`docs/HARDWARE_TEST_CHECKLIST.md`](docs/HARDWARE_TEST_CHECKLIST.md): Galaxy Tab S6 Lite 및 Canon SELPHY CP1500 실기기 테스트 체크리스트
- [`docs/AUDIT_REPORT.md`](docs/AUDIT_REPORT.md) / [`docs/FINAL_QA_REPORT.md`](docs/FINAL_QA_REPORT.md): 보안 감사 및 최종 QA 결과
