<p align="center">
  <img src="docs/assets/guardian-banner.svg" alt="Guardian AI - an AI duty officer for phone theft response" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/Abir7109/GUARDIAN-FINAL"><img alt="Repository" src="https://img.shields.io/badge/GitHub-GUARDIAN--FINAL-181717?logo=github&logoColor=white" /></a>
  <img alt="Android 7.0+" src="https://img.shields.io/badge/Android-7.0%2B-3DDC84?logo=android&logoColor=white" />
  <img alt="Kotlin" src="https://img.shields.io/badge/Kotlin-Jetpack%20Compose-7F52FF?logo=kotlin&logoColor=white" />
  <img alt="FastAPI" src="https://img.shields.io/badge/FastAPI-1.0-009688?logo=fastapi&logoColor=white" />
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white" />
  <img alt="Python" src="https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white" />
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white" />
  <img alt="Docker" src="https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white" />
</p>

<h1 align="center">Guardian AI</h1>

<p align="center">
  <strong>An offline-first AI duty officer that turns a chaotic phone theft into verified, bilingual, safe next actions.</strong><br />
  Android app + FastAPI backend + Next.js operations dashboard + grounded RAG + on-device ML, built for Bangladesh.
</p>

> [!IMPORTANT]
> **Guardian AI is an independent response companion and evidence-preparation tool.**
> It does **not** replace Bangladesh Police, the National Emergency Service **999**, the Online GD portal, or BTRC/NEIR. It never files a General Diary automatically, never shares your location without consent, and never performs an external action without your confirmation.

---

## Contents

- [Why Guardian AI](#why-guardian-ai)
- [What is inside](#what-is-inside)
- [Feature tour](#feature-tour)
- [Architecture](#architecture)
- [User guide: Android app](#user-guide-android-app)
- [User guide: admin dashboard](#user-guide-admin-dashboard)
- [Run it locally](#run-it-locally)
- [Configuration](#configuration)
- [Demo data and verification](#demo-data-and-verification)
- [Project structure](#project-structure)
- [Security, privacy and responsible AI](#security-privacy-and-responsible-ai)
- [Verified knowledge base](#verified-knowledge-base)
- [Machine learning](#machine-learning)
- [Limitations and roadmap](#limitations-and-roadmap)
- [Documentation](#documentation)
- [FAQ](#faq)

---

## Why Guardian AI

A stolen phone is not just a phone. It is the SIM that receives your OTPs, the mobile wallet that holds your balance, the email account that resets everything else, and the identity you use to recover it all. The first hour is a race against the attacker.

Most people do not know what to do first, which helpline to call, what a police General Diary needs, or which online portal is real. Existing advice is scattered across operator pages, bank notices, and social media posts. In a panic, that gap becomes dangerous.

Guardian AI closes the gap:

- **It acts on the phone**, where the theft is detected and where the victim is.
- **It prepares a response dossier**, not just an alert, for the person helping.
- **It verifies before it advises**, so a fabricated helpline or URL is flagged instead of followed.
- **It works offline**, because a stolen phone often means a lost network, a dead battery, or a locked screen.
- **It is bilingual**, because the first language of the response should be the victim's language.

### The promise

> Guardian AI is not an AI that replaces authorities. It is an AI duty officer that turns a chaotic phone theft into verified, bilingual, safe next actions - on the phone, in the operations room, and offline when it matters.

---

## What is inside

| Component | Path | Stack | Role |
|---|---|---|---|
| **Android app** | `app/` | Kotlin, Jetpack Compose, Material 3, Room, WorkManager, DataStore, Retrofit/OkHttp, ML Kit | On-device theft response, Guard alarm, Evidence Lens, bilingual Assistant, draft GD |
| **Backend API** | `backend/` | Python 3.11+, FastAPI, SQLAlchemy 2, Alembic, Pydantic v2, JWT/RBAC, Fernet | Auth, incidents, Guard telemetry, case files, AI orchestration, trust verification, audit |
| **Admin dashboard** | `dashboard/` | Next.js 15, React 19, TypeScript, Tailwind CSS, Leaflet | Operations overview, Sentinel, incident review, live map, case files, users, AI monitoring |
| **AI and RAG** | `backend/app/ai/`, `backend/app/rag/` | Groq, Gemini, deterministic fallback, BM25 + hashed dense vectors | Grounded briefs, dossiers, action plans, bilingual Q&A, claim verification |
| **ML pipeline** | `ml/` | scikit-learn, NumPy, pandas, joblib | Device activity classification, motion anomaly detection, XAI |
| **Knowledge base** | `knowledge_base/` | Curated JSON + processed documents | Seven verified Bangladesh and global sources |
| **Deployment** | `docker-compose.yml`, `render.yaml`, `infrastructure/` | Docker, Render Blueprint | Reproducible local and hosted deployment |

### At a glance

| | |
|---|---|
| **Platforms** | Android 7.0+ (API 24), responsive web dashboard |
| **Languages** | English and বাংলা (Bangla), including Banglish-friendly input |
| **Offline behaviour** | Core reporting, Guard alarm, first-response steps, draft GD, deterministic AI fallbacks |
| **AI providers** | Groq `llama-3.3-70b-versatile` (primary), Gemini `gemini-2.5-flash` (fallback), deterministic grounded fallback |
| **Retrieval** | Hybrid BM25 + 128-dimensional hashed embeddings + reciprocal-rank fusion over verified sources |
| **Database** | SQLite for local development, PostgreSQL 16 + pgvector for production |
| **Deployment** | Docker Compose, Render Blueprint, signed Android release APK |
| **Current release** | `com.aistudio.guardianai.bdrxmk` v1.2.0 (versionCode 3) |

---

## Feature tour

### 1. Guard: the phone protects itself

Guard is the on-device early-warning layer. When armed, it watches for signals that commonly accompany a snatch or an unauthorized SIM swap:

- SIM state changes against a persisted baseline.
- Notification keywords configured by the owner.
- A remote SMS command phrase.
- Proximity, charger, and USB events while the screen is locked.
- An explicit emergency trigger from the app or a trusted contact.

When a trigger fires, Guardian AI can raise a full-screen alarm, require a PIN to dismiss it, lock out repeated attempts, and keep the alarm alive across task removal and reboot where the platform permits it. While the alarm is active, Guard also re-wakes the alarm screen after a power-button screen-off, dismisses detectable power menus, shows a fake shutdown screen during detected power-off attempts, and restores a recent alarm after reboot. The alarm screen includes a bilingual **First Response** card with the five actions that matter most while the siren is running.

The siren is routed to the built-in speaker, and volume keys are consumed through the accessibility service. As a fallback, Guard keeps the alarm and music streams at maximum every 10 ms and registers a remote `MediaSession` volume provider; on ROMs that route volume keys through the active media session, those adjustments are discarded. The original volumes are restored when the alarm stops.

> Guard is a deterrent and a response aid. It is not a guarantee against a determined attacker, and Android OEM battery policies can affect background reliability. Android does not let a normal app absolutely block the hardware power key; the fake shutdown screen is a decoy, not a hardware block. Android also permits only one accessibility service at a time to filter hardware keys, and some OEMs handle volume keys below the app layer, so volume-key blocking can vary by ROM. A device that actually powers off can still be restarted, at which point Guard restores a recent alarm. Full global-action and volume-policy suppression requires device-owner or kiosk provisioning.

### 2. Emergency reporting without panic

The Emergency tab turns a victim's account into a structured incident in under a minute:

- Choose a category such as snatching, theft, lost phone, or suspicious activity.
- Add the device model, last known location, and optional consent-based GPS.
- Record the incident locally first, then sync through a durable outbox.
- Immediately generate a prefilled **DRAFT ONLY** General Diary.
- Keep working if the network drops; the outbox retries later.

### 3. The AI Incident Agent

Every incident can carry a response dossier built from the incident record and verified knowledge:

- **Readiness score** with a visible rule trace (for example, 85/100) instead of an unexplained number.
- **Timeline** of the incident, Guard signals, evidence, and case-file events.
- **Missing information** such as NID copy, purchase invoice, or police station name.
- **Prioritized action plan** for SIM blocking, MFS suspension, device lock, and account recovery.
- **Draft case file** with a permanent `DRAFT ONLY` watermark.
- **Citations and trust badges** for every helpline and URL that can be checked.
- **Deterministic fallback** when no LLM is configured, so the dossier never disappears.

On the phone, the Home screen surfaces an **AI Duty Officer** card. If an incident is active, it opens the dossier; otherwise it opens the Assistant. The dossier is built automatically when the incident detail screen opens.

### 4. Evidence Lens

Evidence Lens uses Android's zero-permission Photo Picker and on-device ML Kit OCR:

- Extract IMEI candidates from a photo of a receipt, box, or settings screen.
- Validate the 15-digit IMEI with the Luhn checksum.
- Match extracted values against the incident's stored IMEI.
- Attach the evidence note without requesting storage access.
- Keep the photo and raw identifiers on the device unless the owner explicitly syncs.

### 5. Bilingual, grounded Assistant

The Assistant is a first-class tab, not a chat bolted onto a form:

- Ask in English or Bangla about SIM blocking, MFS freezes, Online GD, IMEI checks, or device lock.
- Answers are grounded in the verified knowledge base and carry source citations.
- Incident-aware mode uses the current incident context.
- Out-of-scope questions receive an explicit uncertainty refusal instead of an invented procedure.
- The same deterministic fallback keeps the Assistant useful with no cloud key.

### 6. Trust Layer

The Trust Layer checks the exact phone number or URL in a generated answer against the verified knowledge base:

- A real source such as **999** or **gd.police.gov.bd** is marked as verified.
- A fabricated helpline or lookalike URL is marked as unsupported.
- Unsupported claims never silently become instructions.
- The dashboard shows the same badges next to the dossier, so a reviewer sees what was checked.

### 7. Case files that stay drafts

Guardian AI prepares the victim; it does not impersonate the police:

- Every generated case file is watermarked `DRAFT ONLY - NOT AN OFFICIALLY SUBMITTED GENERAL DIARY`.
- The app shows the filing checklist: NID, purchase invoice, IMEI, receipt, police station.
- The dashboard can copy the GD, download a client-side PDF, or open the official Online GD portal.
- Nothing is filed, signed, or sent to an authority automatically.

### 8. Operations dashboard

The Next.js dashboard is the reviewer's workspace:

| Tab | What it is for |
|---|---|
| **Overview** | Live emergency state, fleet health, review funnel, incident visuals |
| **AI Command Center** | Manual operations briefing, triage, anomaly and SLA guidance |
| **Incident Review** | Incident queue, response dossier, timeline, readiness, citations |
| **Guard Devices** | Device status, arm state, telemetry, remote commands with a recorded reason |
| **Live Guard Map** | Consent-based emergency locations, latest point only |
| **Case Files** | Review, copy, download PDF, and open the official Online GD portal |
| **Users** | Account and role administration |
| **Knowledge** | Verified source inventory and retrieval health |
| **AI & ML Monitor** | Request count, fallback rate, latency, token usage, model status |
| **Audit** | Administrative and AI interaction history |

### 9. Explainable ML, not a theft detector

The ML pipeline classifies **device motion context** and detects **motion anomalies**. It does not label a person as a thief, identify a suspect, or claim that a phone was stolen. Metrics and limitations are documented in `ml/reports/model_card.md`.

---

## Architecture

```mermaid
flowchart LR
  subgraph Phone["Android app - Kotlin + Compose"]
    A["Guard sensors and emergency trigger"] --> B["Local incident and DRAFT GD"]
    B --> C["Evidence Lens - on-device OCR"]
    C --> D["Durable outbox sync"]
    B --> E["Bilingual Assistant"]
    E --> F["On-device fallback plan"]
  end

  subgraph API["FastAPI backend"]
    G["JWT auth and RBAC"] --> H["Incident, Guard, Case File APIs"]
    H --> I["Sentinel brief"]
    H --> J["Incident Agent dossier"]
    J --> K["Hybrid RAG"]
    J --> L["Trust Layer"]
    J --> M["LLM router"]
    M --> N["Groq primary"]
    M --> O["Gemini fallback"]
    M --> P["Deterministic fallback"]
    K --> Q[("Verified knowledge base")]
  end

  subgraph Web["Next.js operations dashboard"]
    R["Overview and Command Center"]
    S["Incident Review and dossier"]
    T["Live Guard map"]
    U["Case Files, users, audit"]
  end

  D --> H
  I --> R
  J --> S
  H --> T
  H --> U
```

### Request path

1. The Android app records an incident locally and writes a sync event to its outbox.
2. When online and consented, the backend receives the incident, device metadata, and draft case file.
3. The Sentinel brief is derived from fresh Guard signals and incident severity.
4. The Incident Agent combines the incident, timeline, readiness rules, and retrieved knowledge.
5. The LLM router uses Groq first, Gemini second, and a deterministic grounded fallback when neither is available.
6. The Trust Layer checks phone numbers and URLs before they are presented as verified.
7. The dashboard renders the brief and dossier with citations, fallback labels, and audit logging.

### Backend surface

- `auth` - registration, login, refresh, logout, session handling
- `users` - profile, device vault, trusted contacts, consent
- `incidents` - incident lifecycle, evidence, timeline, drafts, sync
- `protection` - checklists, emergency resources, readiness
- `guard` - device registration, telemetry, live location, commands
- `ai` - assistant, action plan, dossier, Sentinel, trust verification, monitoring
- `admin` - operations, users, knowledge, AI logs, audit

All routers are mounted under `/api/v1`. Interactive API documentation is available at `/docs` when the backend is running.

---

## User guide: Android app

### Before you start

- Android 7.0 (API 24) or newer.
- A physical device is recommended for Guard testing; the emulator is fine for the UI.
- For the backend, use the hosted demo URL or run it locally.
- The release APK points at HTTPS by default. Debug builds allow cleartext to `10.0.2.2`, `localhost`, `127.0.0.1`, and a configured LAN address.

### 1. Install and open

```powershell
git clone https://github.com/Abir7109/GUARDIAN-FINAL.git
cd GUARDIAN
.\gradlew.bat :app:assembleDebug
adb install -r app\build\outputs\apk\debug\app-debug.apk
```

Or build a release APK:

```powershell
.\gradlew.bat :app:assembleRelease
adb install -r app\build\outputs\apk\release\app-release.apk
```

Ready-to-install builds are kept in `apk/`.

Release signing reads `guardian.keystore.*` from `local.properties`. The keystore and `local.properties` are gitignored and must never be committed.

### 2. Onboarding

1. Choose **English** or **বাংলা**.
2. Complete the three onboarding slides.
3. Sign in, create an account, or continue in **Offline-First Mode**.
4. Offline mode keeps incidents and drafts on the device; online mode adds sync, the dashboard, and incident-scoped AI.

### 3. Set up Guard

Open **Guard** and complete the two-stage setup:

1. **ACCESS** - grant the permission categories the device needs:
   - essential: notifications, SMS, phone state
   - background: location and foreground service
   - fullscreen: alarm over the lock screen
   - overlay: alarm and emergency UI above other apps
2. **PIN** - choose a PIN that dismisses the alarm. The PIN is stored securely and is never shown in plaintext.

Follow the OEM guidance for Xiaomi/MIUI, Oppo/ColorOS, vivo/Funtouch, and similar skins: enable autostart, disable battery optimization for Guardian AI, and allow background activity. Without those settings, Android may stop Guard when the screen sleeps.

### 4. Arm Guard

1. Confirm the Guard status card says **Armed**.
2. Keep location sharing on if you want the dashboard to receive a consent-based emergency location.
3. Test the alarm with the preview button before relying on it.
4. Verify that the emergency contact can receive an alert.

> Guard does not silently share your location. Location sharing is a separate, explicit consent.

### 5. Trigger and respond

Guard can be triggered by a SIM change, a configured notification keyword, an SMS command, or the in-app emergency action. When the alarm opens:

1. Read the **First Response** card.
2. Enter the PIN to dismiss the alarm if this is a false alarm.
3. If the phone was actually taken, move to a safe place and use another device to call **999** if there is immediate danger.
4. Follow the on-screen steps: block the SIM, suspend MFS wallets, lock the device, and prepare the GD.
5. Open the incident from Home or the Emergency tab to see the full AI response plan.

### 6. Report a theft

1. Open the **Emergency** tab.
2. Choose the category that matches what happened.
3. Add the device model and any known details.
4. Enable location consent only if you want to attach coordinates.
5. Confirm the report.
6. Guardian AI saves the incident locally and creates a `DRAFT ONLY` GD immediately.
7. When online, the outbox syncs the incident and draft to the dashboard.

### 7. Use the AI response plan

- On **Home**, tap the **AI Duty Officer** card.
- On an active incident, the card opens the dossier directly.
- If there is no active incident, the card opens the Assistant.
- The dossier shows readiness, timeline, missing information, next actions, citations, and the draft.
- A fallback badge means the result came from the deterministic engine, not a live model call. That is expected and safe.

### 8. Attach evidence

1. Open the incident detail.
2. Choose **Add evidence** and pick a photo with the Android Photo Picker.
3. Evidence Lens extracts IMEI candidates on-device.
4. A valid IMEI is Luhn-checked and compared with the incident's IMEI.
5. Save the evidence note. No storage permission is requested.

### 9. Prepare the GD

1. Open the draft case file from the incident.
2. Review the `DRAFT ONLY` notice and the missing-fields checklist.
3. Copy the text or export a PDF.
4. Open the official Online GD portal only when you are ready to file.
5. Bring the NID, purchase invoice, IMEI, and receipt to the police station if required.

### 10. Ask the Assistant

1. Open the **Assistant** tab.
2. Ask in English or Bangla, for example:
   - "How do I block my SIM?"
   - "সিম কীভাবে ব্লক করব?"
   - "What do I need for Online GD?"
   - "My bKash account is linked to the stolen SIM."
3. Read the cited answer and check the verified/unsupported badges.
4. If the Assistant refuses an out-of-scope question, treat that as a safety feature, not a failure.

### The first-hour checklist

- Move to safety and call **999** if there is immediate danger.
- Block the SIM with the operator.
- Freeze bKash, Nagad, and Rocket.
- Lock the device with Google Find Hub or Apple Find My.
- Change the Google/Apple account password and revoke sessions.
- Log out of social and messaging accounts.
- Prepare the GD with NID, invoice, IMEI, and receipt.
- Keep the incident updated in Guardian AI so the reviewer sees the latest state.

---

## User guide: admin dashboard

### Start the stack

The fastest path is Docker Compose:

```bash
cp backend/.env.example backend/.env
# Set JWT_SECRET, FIELD_ENCRYPTION_KEY, and BOOTSTRAP_ADMIN_PASSWORD in backend/.env
docker compose up --build -d
```

Open:

- Dashboard: `http://localhost:3000`
- Backend health: `http://localhost:8000/health`
- API docs: `http://localhost:8000/docs`

### Sign in

Use the bootstrap admin email and the password you set in `BOOTSTRAP_ADMIN_PASSWORD`. In development, the seed script can create a documented demo admin; never use the development defaults in a public deployment.

### Review an incident

1. Open **Overview** and check the live emergency card.
2. Read the Sentinel brief: severity, confidence, freshness, and recommended actions.
3. Open **Why this brief?** to see the evidence and sources behind it.
4. Go to **Incident Review** and select the incident.
5. Choose **Build response dossier**.
6. Review the summary, readiness score, timeline, missing information, action plan, draft, citations, and trust badges.
7. Use **Case Files** to copy the GD, download a PDF, or open the official Online GD portal.
8. Record the outcome in the audit trail.

### Guard devices

- Inspect arm state, battery, connectivity, and latest telemetry.
- Request a location ping only with a recorded reason.
- Send a command and cancel it while it is still pending.
- Remember that remote commands are reviewed actions, not silent surveillance.

### AI and ML monitoring

- **AI & ML Monitor** shows request counts, fallback rate, latency, and token usage.
- **Knowledge** shows the verified source inventory and retrieval health.
- **Audit** shows administrative and AI interaction history.
- Fallback and saved-fixture results are labelled; the UI never presents them as live model output.

### Hosted demo

The repository includes a Render Blueprint for a hosted deployment. A previously deployed demo is available at:

- Dashboard: `https://guardian-dashboard-e7b6.onrender.com`
- Backend health: `https://guardian-api-edy8.onrender.com/health`
- API docs: `https://guardian-api-edy8.onrender.com/docs`

Render free services sleep after inactivity, so the first request can take 30-60 seconds. The Android release client uses longer timeouts to tolerate cold starts. Do not use the hosted demo for real incidents.

---

## Run it locally

### Prerequisites

| Tool | Version |
|---|---|
| JDK | 17 |
| Android Studio / Android SDK | API 36 compile, API 24 minimum |
| Python | 3.11+ |
| Node.js | 20+ |
| Docker Desktop | Optional but recommended for PostgreSQL, Redis, and the full stack |

### Option A: Docker Compose

```bash
cp backend/.env.example backend/.env
```

Set at least:

```dotenv
APP_ENV=development
JWT_SECRET=replace-with-a-random-32-plus-character-secret
FIELD_ENCRYPTION_KEY=replace-with-a-generated-fernet-key
BOOTSTRAP_ADMIN_EMAIL=admin@example.com
BOOTSTRAP_ADMIN_PASSWORD=replace-with-a-strong-password
```

Generate the Fernet key:

```bash
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

Start:

```bash
docker compose up --build -d
docker compose logs -f backend
```

### Option B: Backend manually

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt
Copy-Item backend\.env.example backend\.env
alembic -c backend\alembic.ini upgrade head
$env:PYTHONPATH="backend"
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

On macOS/Linux:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
cp backend/.env.example backend/.env
alembic -c backend/alembic.ini upgrade head
PYTHONPATH=backend uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

### Option C: Dashboard manually

```bash
npm --prefix dashboard install
npm --prefix dashboard run dev
```

Create `dashboard/.env.local`:

```dotenv
NEXT_PUBLIC_API_URL=http://localhost:8000/api/v1
BACKEND_URL=http://127.0.0.1:8000/api/v1
```

For local-only auto-login, you may add `NEXT_PUBLIC_DEV_AUTO_LOGIN=true` plus a development email and password. Never set these in production. `.env.local` is gitignored.

Production build:

```bash
npm --prefix dashboard run build
npm --prefix dashboard run start
```

### Option D: Android against a local backend

For the emulator, the debug default is `http://10.0.2.2:8000`. For a physical device on the same Wi-Fi, set the LAN address in `local.properties`:

```properties
guardian.backend.url.debug=http://192.168.1.10:8000
```

For release builds, use an HTTPS URL:

```properties
guardian.backend.url.release=https://your-api.example.com
```

Then rebuild and install.

### Build and test commands

```powershell
.\gradlew.bat :app:compileDebugKotlin --console=plain
.\gradlew.bat :app:testDebugUnitTest
.\gradlew.bat :app:assembleRelease
```

```bash
python -m pytest backend/app/tests/test_guardian_backend.py -q
npm --prefix dashboard run build
```

The backend suite is currently **12 passed**. The dashboard production build compiles and passes its lint and type checks. The Android release build succeeds with R8 shrinking and resource shrinking.

---

## Configuration

### Backend environment

| Variable | Required | Purpose |
|---|---|---|
| `APP_ENV` | Yes | `development`, `test`, or `production`. Production refuses insecure defaults. |
| `DATABASE_URL` | Yes | SQLite for local work; PostgreSQL for production. |
| `REDIS_URL` | Optional | Rate limiting and cache backend; in-memory fallbacks exist. |
| `JWT_SECRET` | Production | HS256 signing secret, at least 32 random characters. |
| `FIELD_ENCRYPTION_KEY` | Production | Fernet key for server-side IMEI and trusted-contact encryption. |
| `BOOTSTRAP_ADMIN_EMAIL` | Optional | Email for the first admin account. |
| `BOOTSTRAP_ADMIN_PASSWORD` | Production | Password for the first admin. Required in production. |
| `GROQ_API_KEY` | Optional | Primary LLM provider. |
| `GEMINI_API_KEY` | Optional | Secondary LLM provider. |
| `ALLOWED_ORIGINS` | Optional | Comma-separated CORS origins for the dashboard. |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | Optional | JWT access-token lifetime. |

If no LLM key is configured, Guardian AI uses the deterministic grounded fallback. This is a supported mode, not an error.

### Dashboard environment

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_API_URL` | Browser-visible API base URL. |
| `BACKEND_URL` | Server-side proxy target for `/api/backend/*`. |
| `NEXT_PUBLIC_DEV_AUTO_LOGIN` | Local development only. |
| `NEXT_PUBLIC_DEV_ADMIN_EMAIL` | Local development only. |
| `NEXT_PUBLIC_DEV_ADMIN_PASSWORD` | Local development only; never use in production. |

### Android build properties

| Property | Purpose |
|---|---|
| `guardian.backend.url.debug` | Debug backend URL. |
| `guardian.backend.url.release` | Release backend URL; use HTTPS. |
| `guardian.keystore.path` | Path to the upload keystore. Gitignored. |
| `guardian.keystore.storePassword` | Keystore password. Never commit. |
| `guardian.keystore.keyAlias` | Upload key alias. |
| `guardian.keystore.keyPassword` | Key password. Never commit. |

### Production checklist

- Set `APP_ENV=production`.
- Set a unique `JWT_SECRET` of 32+ characters.
- Set a valid `FIELD_ENCRYPTION_KEY`.
- Use PostgreSQL, not SQLite.
- Set `BOOTSTRAP_ADMIN_PASSWORD` before the first startup.
- Remove all `NEXT_PUBLIC_DEV_*` variables from the dashboard deployment.
- Keep `backend/.env`, `dashboard/.env.local`, `local.properties`, and keystores out of Git.
- Point the Android release build at HTTPS.

---

## Demo data and verification

The repository includes a deterministic demo seed and a readiness checker:

```powershell
$env:PYTHONPATH="backend"
$env:DEMO_OWNER_PASSWORD="choose-a-local-demo-password"
$env:BOOTSTRAP_ADMIN_PASSWORD="choose-a-local-admin-password"
python backend\scripts\seed_demo.py
```

With the backend running:

```powershell
python backend\scripts\demo_check.py
```

The seed is idempotent and refreshes timestamps so the live-map and Sentinel windows stay active. It creates a demo owner, a Guard device, a snatching incident near Mirpur 10, Guard telemetry, a case-file draft, and supporting events.

The readiness check verifies:

- backend health
- admin login
- live-map emergency freshness
- Sentinel brief and sources
- incident-agent dossier readiness and citations
- operations briefing
- Trust Layer rejection of a fake helpline
- Trust Layer verification of a real source
- AI monitoring

The documented result in `docs/DEMO_SCRIPT.md` is **9/9 checks passed**. Re-run the seed immediately before a live demo; stale Guard signals are intentionally downgraded.

---

## Project structure

```text
GUARDIAN/
├── app/                         Android app (Kotlin + Jetpack Compose)
│   ├── src/main/java/com/example/
│   │   ├── data/                API, local storage, repository, sync outbox
│   │   ├── domain/              Incident, dossier, Evidence Lens models
│   │   ├── guard/               Guard service, sensors, SMS, commands, OEM compat
│   │   └── ui/                  Screens, navigation, theme, view models
│   └── src/test/                JVM and Compose tests
├── backend/
│   ├── app/
│   │   ├── ai/                  Provider router, safety, trust verification
│   │   ├── api/v1/              Auth, users, incidents, protection, Guard, AI, admin
│   │   ├── core/                Config, database, security, rate limits, cache
│   │   ├── models/              SQLAlchemy entities
│   │   ├── rag/                 Hybrid retrieval pipeline
│   │   ├── schemas/             Pydantic DTOs
│   │   ├── services/            Case files, seeding, Guard logic
│   │   └── tests/               Backend regression suite
│   ├── alembic/                 Database migrations
│   └── scripts/                 Demo seed and readiness check
├── dashboard/
│   ├── src/app/                 Next.js app router and global styles
│   ├── src/components/          Overview, Command Center, Sentinel, dossier, map, trust
│   └── src/lib/                 API client, navigation, fixtures, utilities
├── ml/                          Training, evaluation, models, reports
├── knowledge_base/              Verified sources and processed documents
├── docs/                        Architecture, API, deployment, demo, prompt library
│   └── assets/                  Logo and README banner
├── infrastructure/docker/       Backend and dashboard Dockerfiles
├── docker-compose.yml           PostgreSQL + Redis + backend + dashboard
├── render.yaml                  Render Blueprint
└── README.md
```

---

## Security, privacy and responsible AI

### On the device

- Raw IMEIs and trusted-contact numbers are encrypted with Android Keystore AES-256-GCM and masked in the UI.
- Access and refresh tokens are encrypted before being written to DataStore; legacy plaintext values are migrated on startup.
- Encryption fails closed if the Keystore is unavailable.
- Evidence uses the Android Photo Picker, so no broad storage permission is requested.
- Location is used only for Guard and incident consent flows; the dashboard shows the latest point, not a movement history.
- Dialing 999, opening external portals, and sharing with trusted contacts require explicit confirmation.

### On the server

- JWT authentication with role-based access control.
- Fernet field encryption for IMEI and trusted-contact phone numbers.
- PII redaction before prompts leave for an external LLM.
- Production configuration validation rejects the default JWT secret, weak secrets, SQLite, and a missing Fernet key.
- Rate limiting on auth and AI endpoints.
- TTL caching for Sentinel briefs.
- Audit logs for administrative and AI interactions.
- AI output safety checks before a response is returned.

### Responsible AI

- The system never declares a phone stolen, identifies a suspect, or accuses a person.
- ML outputs describe motion context and anomalies only.
- The model is told to refuse when verified evidence is absent.
- Every generated case file is a draft with a visible watermark and missing-field checklist.
- Fallback and saved-fixture results are labelled; they are never presented as live model output.
- The Trust Layer marks unsupported phone numbers and URLs instead of letting them become instructions.
- 999 and the police GD remain the official path. Guardian AI prepares the victim; it does not replace the authorities.

### Secrets and repository hygiene

The following are intentionally excluded from Git:

- `backend/.env`, `dashboard/.env.local`, `.env`
- `local.properties`
- `*.jks`, `*.keystore`
- build outputs, `.gradle`, `.idea`, `.kotlin`
- `node_modules`, `dashboard/.next`
- SQLite databases and ML raw datasets

Development seed scripts contain documented demo defaults for local use. Set strong `BOOTSTRAP_ADMIN_PASSWORD` and `DEMO_OWNER_PASSWORD` values before any shared or public deployment. Never reuse demo credentials in production.

---

## Verified knowledge base

The Trust Layer and RAG pipeline are grounded in seven sources verified on **2026-11-16**:

| Source | Publisher | URL |
|---|---|---|
| Online GD lost and theft filing guide | Bangladesh Police | [gd.police.gov.bd](https://gd.police.gov.bd/) |
| National Emergency Service 999 | Bangladesh Police / NHD | [nhd.gov.bd/999](https://nhd.gov.bd/999) |
| IMEI verification and handset registration | BTRC / NEIR | [btrc.gov.bd](https://www.btrc.gov.bd/) |
| Android Find Hub lock and erase | Google | [google.com/android/find](https://www.google.com/android/find/) |
| Apple Find My and Lost Mode | Apple | [support.apple.com](https://support.apple.com/en-us/101593) |
| SIM blocking and replacement | GP / Robi / Banglalink / Teletalk | [grameenphone.com](https://www.grameenphone.com/personal/customer-service) |
| MFS account suspension | bKash / Nagad / Rocket | [bkash.com](https://www.bkash.com/en/help) |

Each document carries a publisher, retrieval date, last-verified date, language, jurisdiction, version, and trust level. Source metadata lives in `knowledge_base/metadata/sources.json`.

Helplines and portal requirements can change. Re-verify a source before relying on it in a real emergency.

---

## Machine learning

The ML pipeline is deliberately narrow and honest about its scope.

### Task A: device activity and context

- Dataset: UCI Human Activity Recognition Using Smartphones (10,299 windows, 30 participants, 561 features).
- Split: participant-aware, 21 train / 9 held-out test subjects.
- Model: `LinearSVC`.
- Result: **96.03% held-out accuracy**, **0.9608 macro F1**.
- Baselines: logistic regression, random forest, decision tree.

### Task B: motion anomaly detection

- Model: `OneClassSVM` trained on stationary baseline data.
- Result: **1.0000 ROC-AUC**, **0.9655 F1** on the reported evaluation.
- Purpose: flag sudden non-stationary motion, not identify theft.

### Explainability

Permutation importance exposes the sensor features that influenced a prediction. The reports and model card are in:

- `ml/reports/evaluation_report.md`
- `ml/reports/model_card.md`

### Important limitation

The UCI HAR dataset contains **no phone-theft labels**. The models classify activity context and motion anomalies. They must never be presented as a theft detector, a suspect identifier, or evidence that a crime occurred.

---

## Limitations and roadmap

### Known limitations

- Guard reliability depends on Android OEM battery policy and the permissions the owner grants.
- Hardware volume suppression depends on the accessibility service retaining key-filter access; another accessibility service with key filtering or an OEM routing the keys below the app layer can override it. The 10 ms volume cap and `MediaSession` fallback reduce this, but device-owner provisioning is the only absolute block.
- SMS and notification triggers require the relevant permissions and a working default messaging setup.
- GPS accuracy varies; the dashboard shows the latest point, not a guaranteed live trail.
- The LLM can still be wrong. Citations, fallback labels, and the Trust Layer reduce the risk; they do not eliminate it.
- The knowledge base is Bangladesh-focused and was verified on a specific date.
- The ML models are trained on public activity data, not real theft data.
- Render free services sleep after inactivity, so the hosted demo can be slow on the first request.
- Guardian AI does not integrate with police or BTRC systems and does not file a GD.

### Roadmap

- On-device Bangla voice intake.
- Stronger `READ_PHONE_STATE` and SIM-change verification on newer Android versions.
- Reviewer feedback loop and outcome tracking.
- More verified local sources and scheduled freshness checks.
- Optional evidence integrity hashing and chain-of-custody notes.
- Production hardening for multi-tenant deployments and key rotation.

---

## Documentation

| Document | Contents |
|---|---|
| [`docs/AI_HACKATHON_PLAN.md`](docs/AI_HACKATHON_PLAN.md) | Master build plan, AI design decisions, verification log |
| [`docs/API.md`](docs/API.md) | API surface and request/response notes |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Environment variables, Docker, Render, Android release |
| [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md) | Four-minute demo run of show and judge Q&A |
| [`docs/PROMPT_LIBRARY.md`](docs/PROMPT_LIBRARY.md) | Prompt and evaluation patterns |
| [`docs/ADMIN_PANEL_PLAN.md`](docs/ADMIN_PANEL_PLAN.md) | Dashboard design and operations plan |
| [`docs/SUBMISSION_FORM_ANSWERS.md`](docs/SUBMISSION_FORM_ANSWERS.md) | Data provenance, tooling, and responsible AI answers |
| [`ACTIVE_DEFENSE_PLAN.md`](ACTIVE_DEFENSE_PLAN.md) | Guard alarm and active-defense design |
| [`features-plan.md`](features-plan.md) | Feature inventory and delivery notes |

---

## FAQ

### Is Guardian AI an official police or government app?

No. It is an independent response companion. It prepares a draft and helps the victim take safe next actions. It does not file a GD, dispatch police, or replace 999.

### Does the AI decide whether my phone was stolen?

No. The AI summarizes evidence, retrieves verified procedures, and prepares a draft. It never declares a theft or identifies a suspect. The owner and the authorities make those decisions.

### What happens if the AI provider is down?

The deterministic grounded fallback produces the brief, dossier, action plan, and draft from the incident and verified knowledge. The UI labels the fallback so no one mistakes it for a live model response.

### Does it work without internet?

Core reporting, the Guard alarm, the first-response card, the draft GD, and the deterministic plan work offline. Cloud AI, dashboard sync, and the live map need connectivity.

### Does it share my location?

Only with explicit consent. Location sharing is a separate choice. The dashboard shows the latest emergency point, not a continuous movement history.

### Can I use it outside Bangladesh?

The workflow and knowledge base are tuned for Bangladesh: 999, Online GD, BTRC/NEIR, local operators, and local MFS providers. The app can run elsewhere, but the guidance may not match local procedures.

### Why is the case file marked DRAFT ONLY?

Because Guardian AI must never impersonate an official filing. The draft helps the victim prepare the facts, checklist, and wording before visiting the police or the official portal.

### How do I reset the local demo data?

Re-run `backend/scripts/seed_demo.py`. It is idempotent and refreshes timestamps. For a clean database, remove the local SQLite file and run the migrations and seed again.

---

## Credits

Guardian AI combines an Android app, a FastAPI backend, a Next.js operations dashboard, a grounded RAG pipeline, and a scikit-learn ML pipeline. It was built as a hackathon project for the Bangladesh phone-theft response context.

Built with:

- Kotlin, Jetpack Compose, Android Keystore, Room, WorkManager, ML Kit
- FastAPI, SQLAlchemy, Alembic, Pydantic, PostgreSQL, Redis
- Next.js, React, TypeScript, Tailwind CSS, Leaflet
- scikit-learn, NumPy, pandas, joblib
- Groq and Google Gemini, with a deterministic offline fallback

> **Guardian AI prepares the next safe action. It does not replace 999, the police, or your own judgment.**
