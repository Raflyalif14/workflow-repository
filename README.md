# WorkflowHub — Workflow Repository System

Internal project and workflow repository built for the **R17 Group Solution Architect** unit. WorkflowHub tracks end-to-end presales and delivery execution from initial **Pra-Tender** setup through **On Submission Tender** outcomes, backed by Supabase PostgreSQL, Supabase Storage, and an Express REST API.

---

## 1. Overview & Key Features

- **4-Role RBAC (`SUPER_ADMIN`, `SALES`, `HEAD_SA`, `SA`)**:
  - `SUPER_ADMIN`: User management (create, edit, activate/deactivate, admin password resets), workflow/holiday configuration, operational health, and Telegram delivery-health monitoring.
  - `SALES`: Creates projects, drafts **Project Timeline Setup** start dates, submits Project Plans, proposes **Edit Outputs** scope changes, requests and reschedules project meetings, manages MoM on owned projects, completes `Tender Process` / final `WON` or `LOST` outcomes with evidence, and requests deadline/postpone actions.
  - `HEAD_SA`: Reviews Project Plans, assigns and reassigns SA PICs, reviews SA output documents and **Edit Outputs** scope requests, approves/rejects project meetings and reschedules, manages MoM, and executes Head SA stages.
  - `SA`: Executes assigned stages/milestones, uploads output deliverables and revisions, contributes files/notes, and records MoM on projects where assigned as active PIC.
  - Authorization is enforced in backend services/controllers and PostgreSQL `SECURITY DEFINER` RPCs; frontend `RoleGuard` provides UI routing only.
- **Pra-Tender & On Submission Tender Lifecycle**:
  - Sequential phase flow (`DRAFT` → **Project Timeline Setup** → **Project Plan** approval & PIC assignment → `ACTIVE` **Pra-Tender** → **On Submission Tender** → `COMPLETED` / `WON` / `LOST`).
  - 1-to-1 output-to-milestone mapping (`1 Output Document = 1 Milestone`), automatic ordering keeping `Tender Process` last in each phase, working-day validation rejecting weekends and configured holidays for planned `start_date` while preserving actual `started_at`, and approved **Edit Outputs** scope updates.
- **2-Tab Document Repository & Signed URLs**:
  - Role-scoped tabs (**All accessible** and **My projects** / **Assigned projects**), grouping official repository files and approved milestone outputs with version history, comments, ZIP archive export, in-browser previews (PDF, image, DOCX via `docx-preview`), and short-lived signed URLs from private Supabase Storage (`workflow-documents`).
- **Project Meetings, Rescheduling, MoM & Work Calendar**:
  - Sales meeting creation/reschedule requests (required location/meeting link, schedule conflict warnings against approved meetings, optional end time), Head SA review queue, 3-layer RBAC Minutes of Meeting (`notes`, `decisions`, `followUp`), and a consolidated calendar view (`/calendar`).
- **Google Calendar One-Way Sync**:
  - Per-user OAuth connection (`calendar.app.created`) for `SALES`, `HEAD_SA`, and `SA` with `login_hint` support, encrypted token storage, immediate sync on approvals/reschedules/cancellations/PIC changes, and a background sync worker.
- **Notifications (In-App, SMTP Email & Telegram)**:
  - In-app notifications plus non-blocking SMTP delivery via `nodemailer` (onboarding passwords, password reset, H-1 deadline reminders, plan/output/scope/meeting updates) and optional Telegram linking (`polling`, `webhook`, or `auto` mode) with delivery retry tracking.
- **Reporting & Internationalization (EN / ID)**:
  - Project report and MoM exports to **Excel** (`write-excel-file`) and **PDF** (`pdfmake`), light/dark theme toggle, and full English / Bahasa Indonesia i18n with dynamic client chunk loading for Indonesian strings.

---

## 2. Tech Stack & Repository Structure

| Layer | Technologies |
| --- | --- |
| **Frontend** | Next.js `15.5.27` (App Router, `standalone` output), React `19`, TypeScript `5.7.3`, Tailwind CSS `3.4.17`, TanStack Query, React Hook Form + Zod, Recharts, Lucide React, `pdfmake`, `write-excel-file`, `docx-preview`, Playwright (`@playwright/test`) |
| **Backend** | Node.js `22`, Express `4.22.3`, TypeScript `5.7.3`, `@supabase/supabase-js`, Zod, `bcryptjs`, `nodemailer`, `multer`, `helmet`, `cors`, `express-rate-limit` |
| **Database & Storage** | Supabase PostgreSQL (RPC transactions + indexes), Supabase Auth, Private Supabase Storage (`workflow-documents`) |

```text
.
├── .env.example                 # Combined reference template for backend & frontend env vars
├── .gitignore
├── docker-compose.yml           # Production container setup (backend:5000, frontend:3000)
├── package.json                 # Root monorepo convenience scripts
├── README.md                    # This handover guide
├── docs/                        # Feature guides, architecture notes, and audit reports
│   └── README.md                # Documentation index
├── scripts/                     # Ops helpers (manual-backup.cjs, check-backup-database.cjs, prepare-face-login.cjs)
├── services/                    # Optional local face-verification Python runtime
├── backend/
│   ├── .env.example             # Backend environment variable template
│   ├── Dockerfile
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── config/              # Env parsing (env.ts), Supabase clients
│   │   ├── constants/           # Domain/workflow constants
│   │   ├── controllers/         # Express route handlers
│   │   ├── middlewares/         # Auth, rate limiting, multipart uploads, error handling
│   │   ├── routes/              # API route definitions (/api/*)
│   │   ├── services/            # Business logic, workers (Google Calendar, Telegram, reminders), & *.test.ts
│   │   ├── utils/               # Response, date, crypto/face helpers
│   │   ├── validators/          # Zod input validators
│   │   ├── app.ts               # Express app wiring & middleware
│   │   └── server.ts            # Server entry point (port 5000)
│   ├── supabase/                # 115 incremental SQL migrations, diagnostics, & README.md
│   └── tests/                   # Isolated backend CI harness (run-ci.cjs, ci-exclusions.cjs)
└── frontend/
    ├── .env.example             # Frontend environment variable template
    ├── Dockerfile
    ├── next.config.ts           # Next.js config (.next-dev vs .next, inlineCss, optimizePackageImports)
    ├── package.json
    ├── playwright.config.ts     # Playwright E2E configuration (Chromium, http://localhost:3000)
    ├── tailwind.config.ts
    ├── tsconfig.json
    ├── e2e/                     # Playwright E2E specs (excluded from unit test runner)
    │   └── core-flow.spec.ts
    ├── public/                  # Static assets (vendor scripts/models where present)
    ├── src/
    │   ├── app/                 # App Router pages (/, /login, /projects, /documents, /calendar, /settings, etc.)
    │   ├── components/          # UI & domain components (dashboard, projects, documents, settings, auth)
    │   ├── constants/           # Scenario keys & static definitions
    │   ├── hooks/               # TanStack Query hooks
    │   ├── i18n/                # EN/ID dictionaries (en.ts, id.ts), translator helpers, & i18n.test.ts
    │   ├── lib/                 # API client, auth session utils, UX helpers, & unit *.test.ts(x)
    │   ├── schemas/             # Client-side Zod form schemas
    │   └── types/               # Shared TypeScript interfaces
    └── tests/                   # Node unit test runner (run.cjs) & legacy browser CDP scripts (tests/browser/)
```

---

## 3. Prerequisites & Environment Setup

### Prerequisites
- **Node.js 22+** and **npm** (Dockerfiles target `node:22-alpine`)
- **Supabase project** with PostgreSQL migrations applied, Authentication enabled, and private Storage bucket (`workflow-documents`) created
- **Optional integrations**: SMTP relay (emails), Google Cloud OAuth credentials (`calendar.app.created`), Telegram Bot token, and Playwright Chromium binary (for E2E)

### Environment Files
Create local `.env` files from the provided templates (never commit `.env` files):

```powershell
Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env
```

#### Backend Variables (`backend/.env` — from [`backend/.env.example`](backend/.env.example))

| Variable | Example / Default | Description |
| --- | --- | --- |
| `PORT` | `5000` | Express API listening port |
| `NODE_ENV` | `development` | Runtime mode (`development`, `production`, or `test`) |
| `TRUST_PROXY` | `false` | Express `trust proxy` (`false`, `loopback`/`linklocal`/`uniquelocal`, hop count `0-10`, or IP/CIDR list) |
| `CORS_ORIGIN` | `http://localhost:3000` | Allowed frontend origin(s), comma-separated |
| `SUPABASE_URL` | `https://your-project.supabase.co` | Supabase project URL |
| `SUPABASE_ANON_KEY` | `your-supabase-anon-key` | Supabase anonymous/public key |
| `SUPABASE_SERVICE_ROLE_KEY` | `your-supabase-service-role-key` | **Backend-only** privileged Supabase key |
| `SUPABASE_DOCUMENT_BUCKET` | `workflow-documents` | Private Supabase Storage bucket for documents & evidence |
| `APP_BASE_URL` | `http://localhost:3000` | Base web URL used in links and callbacks |
| `SMTP_ENABLED` | `false` | Set `true` to enable real SMTP email sending via `nodemailer` |
| `SMTP_HOST` | `smtp.example.internal` | SMTP server hostname |
| `SMTP_PORT` | `587` | SMTP server port (`587` STARTTLS, `465` TLS) |
| `SMTP_SECURE` | `false` | Set `true` for implicit TLS (`465`) |
| `SMTP_USER` | *(empty)* | **Backend-only** SMTP username |
| `SMTP_PASS` | *(empty)* | **Backend-only** SMTP password |
| `SMTP_FROM` | `"Workflow Repository <no-reply@example.com>"` | Sender header for outgoing emails |
| `PASSWORD_RESET_URL` | `http://localhost:3000/reset-password` | Frontend reset-password URL included in recovery emails |
| `INTERNAL_EMAIL_DOMAIN` | `example.co.id` | Allowed registration email domain(s), comma-separated or `*` |
| `DEFAULT_REGISTER_ROLE` | `SA` | Role assigned on public self-registration (`env.ts` requires `SA`) |
| `TELEGRAM_BOT_USERNAME` | *(empty)* | Telegram bot handle (without `@`) used for account link URLs |
| `TELEGRAM_BOT_TOKEN` | *(empty)* | **Backend-only** Telegram Bot API token |
| `TELEGRAM_WEBHOOK_SECRET` | *(empty)* | **Backend-only** secret token validating Telegram webhook calls |
| `TELEGRAM_MODE` | `auto` | `auto` (long polling in non-production, webhook in production), `polling`, or `webhook` |
| `GOOGLE_CALENDAR_CLIENT_ID` | *(empty)* | Google OAuth client ID (optional integration; see [docs/google-calendar.md](docs/google-calendar.md)) |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | *(empty)* | **Backend-only** Google OAuth client secret |
| `GOOGLE_CALENDAR_REDIRECT_URI` | `http://localhost:3000/settings/google-calendar/callback` | Registered Google OAuth callback URL |
| `GOOGLE_CALENDAR_APP_URL` | `http://localhost:3000` | Frontend origin returned after OAuth completion |
| `GOOGLE_CALENDAR_TOKEN_KEY` | *(empty)* | **Backend-only** 64-char hex key (32 bytes) encrypting stored OAuth tokens |

#### Frontend Variables (`frontend/.env` — from [`frontend/.env.example`](frontend/.env.example))

| Variable | Example / Default | Description |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | `http://localhost:5000/api` | Public backend API base URL (note: baked into `next build` bundles) |

> **Security**: Never place `SUPABASE_SERVICE_ROLE_KEY`, SMTP credentials, Google OAuth secrets/keys, or Telegram secrets in `frontend/.env` or any `NEXT_PUBLIC_*` variable.

---

## 4. Running Locally (Windows PowerShell)

All commands below avoid `&&` chaining so they run directly in Windows PowerShell 5.1+.

### Install Dependencies

```powershell
npm --prefix backend install
npm --prefix frontend install
```

*(For Playwright E2E, install the Chromium browser binary once: `npx --prefix frontend playwright install chromium`.)*

### Development Mode

Run backend and frontend in two separate terminals:

```powershell
# Terminal 1 — Backend API at http://127.0.0.1:5000 (health: /api/health)
npm --prefix backend run dev
```

```powershell
# Terminal 2 — Frontend app at http://localhost:3000
npm --prefix frontend run dev
```

*(Equivalent root aliases: `npm run dev:backend` and `npm run dev:frontend`. Note that `frontend/next.config.ts` compiles dev builds into `.next-dev` and production builds into `.next` so they do not overwrite each other.)*

### Production Mode (Local Build & Start)

```powershell
# Terminal 1 — Build & start backend on port 5000
npm --prefix backend run build
npm --prefix backend run start
```

```powershell
# Terminal 2 — Build & start frontend on port 3000
npm --prefix frontend run build
npm --prefix frontend run start
```

### Docker Compose (Production Containers)

After configuring `backend/.env` and `frontend/.env`, run:

```powershell
docker compose up --build
```

Services listen on `http://localhost:5000` (`workflow-backend`) and `http://localhost:3000` (`workflow-frontend`). Because `NEXT_PUBLIC_API_URL` is passed as a build `ARG` in `docker-compose.yml`, rebuild the `frontend` image whenever changing the API URL.

---

## 5. Testing & Verification

Ensure backend (`127.0.0.1:5000`) and frontend (`localhost:3000`) are running before executing Playwright E2E tests.

### Monorepo Checks (Root)

```powershell
npm run check         # Runs typecheck (backend & frontend), lint (frontend), and unit tests
npm run typecheck     # Typecheck backend & frontend
npm run lint          # ESLint check on frontend/src
npm run test          # Backend test:ci + Frontend unit tests
npm run build         # Production build for backend & frontend
```

### Backend & Frontend Individual Commands

```powershell
# Backend
npm --prefix backend run typecheck
npm --prefix backend run test:ci     # Isolated CI runner; excludes 8 local Python/face-model suites

# Frontend
npm --prefix frontend run typecheck
npm --prefix frontend run lint
npm --prefix frontend run test       # Runs src/**/*.test.ts(x) + face-detection-assets.cjs (excludes e2e/)
npm --prefix frontend run check      # typecheck + lint + test (Note: chains with && inside package.json)
```

### Playwright E2E Smoke Suite

[`frontend/e2e/core-flow.spec.ts`](frontend/e2e/core-flow.spec.ts) signs in via `/login`, verifies Dashboard (`/`), navigates `/projects` → `/projects/[id]`, checks `/documents` and `/calendar`, and asserts zero console/page runtime errors. It reads credentials strictly from environment variables and skips cleanly when unset.

```powershell
$env:E2E_EMAIL="user@example.com"
$env:E2E_PASSWORD="your-test-password"
npm --prefix frontend run test:e2e
```

Interactive Playwright UI mode:

```powershell
$env:E2E_EMAIL="user@example.com"
$env:E2E_PASSWORD="your-test-password"
npm --prefix frontend run test:e2e:ui
```

*(Optional legacy CDP scripts also live under `frontend/tests/browser/` for targeted isolated fixture checks.)*

---

## 6. Handover & Maintenance Notes

- **Database Migrations (`backend/supabase/`)**: Contains 115 incremental `.sql` scripts (`phase1.sql` through `phase54-performance-indexes.sql`, plus `*-preflight.sql`, `*-verify.sql`, transaction tests, and diagnostics). Migrations are **not** executed automatically on backend start. **Never sort and run files alphabetically** (`phase10...` precedes `phase2...`); follow the phase sequence and safety notes in [`backend/supabase/README.md`](backend/supabase/README.md). Use [`backend/supabase/workflow-healthcheck.sql`](backend/supabase/workflow-healthcheck.sql) to audit workflow consistency.
- **Database Seeds**: There is no standalone automated database seed script in the repository. Initial accounts, workflow templates/scenarios, and holidays are managed via the SQL migration phases in `backend/supabase/` and in-app administration (`SUPER_ADMIN` User Management and Settings → Workflows / Registration).
- **Telegram Mode (`polling` vs `webhook`)**: Keep `TELEGRAM_MODE=polling` (or `auto`, which resolves to polling when `NODE_ENV !== "production"`) for local development. In production (`NODE_ENV=production`), `auto` expects `webhook` alongside a configured `TELEGRAM_WEBHOOK_SECRET` and public HTTPS webhook URL. Notice `docker-compose.yml` sets `NODE_ENV=production` inside containers.
- **Google Calendar Sync**: Requires `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET`, `GOOGLE_CALENDAR_REDIRECT_URI`, `GOOGLE_CALENDAR_APP_URL`, and a stable 64-character hex `GOOGLE_CALENDAR_TOKEN_KEY`. See [`docs/google-calendar.md`](docs/google-calendar.md) for OAuth setup and troubleshooting.
- **Key Configuration & Operational Files**:
  - Backend env/CORS/trust-proxy rules: [`backend/src/config/env.ts`](backend/src/config/env.ts), [`backend/src/app.ts`](backend/src/app.ts), [`backend/src/routes/index.ts`](backend/src/routes/index.ts)
  - Frontend build, CSS inline, & package import optimization: [`frontend/next.config.ts`](frontend/next.config.ts), [`frontend/src/app/layout.tsx`](frontend/src/app/layout.tsx)
  - Translation dictionaries (`en` default + dynamic `id` chunk): [`frontend/src/i18n/index.ts`](frontend/src/i18n/index.ts), [`frontend/src/i18n/en.ts`](frontend/src/i18n/en.ts), [`frontend/src/i18n/id.ts`](frontend/src/i18n/id.ts)
  - Manual database backup & verification utilities: [`scripts/manual-backup.cjs`](scripts/manual-backup.cjs), [`scripts/check-backup-database.cjs`](scripts/check-backup-database.cjs), [`docs/manual-backup.md`](docs/manual-backup.md)
  - Local camera/face sign-in runtime (development/local Python model files): [`scripts/prepare-face-login.cjs`](scripts/prepare-face-login.cjs), [`docs/README.md`](docs/README.md)
