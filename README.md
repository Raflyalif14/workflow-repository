# Workflow Repository Management System (WorkflowHub)

## Overview

Workflow Repository Management System (**WorkflowHub**) is an internal project and workflow repository for `SUPER_ADMIN`, `SALES`, `HEAD_SA`, and `SA` users. It manages the full project lifecycle (`Pra-Tender` and `On Submission Tender`), 1-to-1 workflow stages and milestones, Project Plan approval and scope changes, PIC assignment, deadline management and approvals, postpone/resume actions, Project Meetings and Minutes of Meeting (MoM), Google Calendar synchronization, a 2-tab document repository, dashboard reporting, in-app notifications, SMTP email notifications, and Telegram notifications.

## Where to start

- [Documentation index](docs/README.md): current feature guides, Google Calendar & deadline reminder setup, and historical reports.
- [Database guide](backend/supabase/README.md): tables grouped by purpose and migration phases through `phase54-performance-indexes.sql`.
- [Latest workspace audit](docs/workspace-cleanup-2026-10-20.md): unused packages, retained source files, and verification results.

| Folder | Purpose |
| --- | --- |
| `frontend/src` | Pages, UI components, and frontend tests. |
| `backend/src` | API routes, business rules, workers, and backend tests. |
| `backend/supabase` | Incremental SQL migrations, preflight/verify checks, and diagnostic SQL. |
| `services`, `scripts` | Local inference services and supporting tools; includes local camera/face verification. |
| `docs` | Feature guides, rollout notes, and verification evidence. |
| `.cache`, `.private` | Local runtime/model files and sensitive local data; do not bulk-delete. |
| `node_modules`, `.next`, `.next-dev`, `dist` | Installed dependencies and generated build output. |

## Runtime architecture

| Layer | Current runtime |
| --- | --- |
| Frontend | Next.js 15, TypeScript, Tailwind CSS, TanStack Query, React Hook Form, Zod |
| Backend | Node.js, Express, TypeScript, Zod |
| Database | Supabase PostgreSQL (with RPC transactions & performance indexes) |
| Authentication | Supabase Auth (with optional local camera sign-in in development) |
| File storage | Private Supabase Storage (`workflow-documents` bucket) |
| Email | Nodemailer over SMTP (non-blocking workflow & account emails) |
| Calendar Sync | Google Calendar API (`calendar.app.created` per-user OAuth + instant & background sync) |
| Telegram | Telegram Bot API + background retry worker |

The frontend uses the authenticated backend API. Privileged Supabase access (`SUPABASE_SERVICE_ROLE_KEY`), SMTP credentials, Google OAuth secrets, and Telegram bot tokens remain backend-only and must never be exposed through `NEXT_PUBLIC_*` variables or browser code.

## Roles

- `SUPER_ADMIN`: manages user accounts (create, edit, activate/deactivate, and **admin password reset** for other users), workflow templates/holidays, operational health, and Telegram delivery-health monitoring.
- `SALES`: creates and owns projects, drafts `Project Timeline Setup`, submits Project Plans, proposes **Edit Outputs** scope changes, requests/reschedules meetings, manages **Add/Edit MoM** on owned projects, completes Sales-owned stages (`Tender Process`, final outcomes), requests deadline changes, and postpones/resumes permitted projects.
- `HEAD_SA`: reviews Project Plans, assigns or reassigns SA PICs, reviews SA output documents and **Edit Outputs** requests, reviews/approves meetings and reschedules, manages **Add/Edit MoM**, and performs `HEAD_SA` workflow stages.
- `SA`: works on assigned stages/milestones and projects, submits output documents and revisions for review, and manages **Add/Edit MoM** on projects where assigned as active PIC.

Server-side authorization (and PostgreSQL RPC checks for transactional mutations) is the source of truth for these permissions.

## Core Features & Project Workflow

### Project Lifecycle & Sequential Phases

```text
DRAFT
-> Project Timeline Setup (working-day start dates & scope selection)
-> Project Plan submission
-> HEAD_SA approval (+ SA PIC assignment)
-> ACTIVE (Pra-Tender -> On Submission Tender)
-> Ordered 1-to-1 stage/milestone progression (with Tender Process last)
-> COMPLETED / WON / LOST
```

- **1-to-1 Milestone Mapping (`Pra-Tender` & `On Submission Tender`)**: Each selected/required output document maps to its own dedicated milestone (`1 Output Document = 1 Milestone`), enforced across project creation, **Edit Outputs** scope changes, and existing active projects (`phase48`–`phase53`).
- **`Tender Process` Ordering**: `SALES` / `TENDER_PROCESS` milestones are consistently ordered at the end of a phase after `SA` output milestones (`phase52`).
- **Working-Day Start Date Validation (`Project Timeline Setup`)**: Both frontend validation and backend validators/services reject weekend (`Saturday`/`Sunday`) and active holiday dates as milestone `start_date` values. Planned `start_date` is preserved when a milestone auto-starts, while the actual execution start timestamp is recorded separately in `started_at` (`phase53`).
- **`Edit Outputs` (Approved Scope Changes)**: Sales owners can request adding or removing non-started optional outputs on active approved phases (`Edit outputs` / `Ubah output`), subject to `HEAD_SA` approval, atomic scope synchronization, and milestone updates (`phase46`, `phase48`, `phase49`, `phase53`).
- **Completed / Outcome Semantics**: Completing the final stage finishes the project; historical `APPROVED` milestone statuses are treated as completed-equivalent alongside `COMPLETED`. Retired initiation endpoints return HTTP `410`.

### Project Meetings, Minutes of Meeting (MoM) & Instant Google Calendar Sync

- **Meetings & Rescheduling**: Sales owners can request project meetings (with optional end time) and propose reschedules on approved upcoming meetings; `HEAD_SA` reviews and approves/rejects requests (`phase37`–`phase40`).
- **3-Layer RBAC for Add/Edit MoM**: Saving/editing meeting minutes (`notes`, `decisions`, `followUp`) plus PDF export is enforced across three layers—UI controls, backend service (`saveMeetingMinutes` restricted to `SALES`, `SA`, `HEAD_SA`), and PostgreSQL RPC `save_project_meeting_minutes` (`HEAD_SA`, project-owning `SALES`, or currently assigned `SA` PIC) (`phase41`).
- **Google Calendar Sync (Instant + Polling)**: Connected `SALES`, `SA`, and `HEAD_SA` users sync approved meetings one-way to a dedicated **WorkflowHub** calendar (`calendar.app.created`). Meeting approvals, reschedules, cancellations, deletions, PIC changes, and new OAuth connections trigger `GoogleCalendarWorker.triggerNow` for immediate synchronization alongside the 15-second fallback worker (`phase47`; see [docs/google-calendar.md](docs/google-calendar.md)).

### Authentication, User Management & Reset Password

- **Registration & Onboarding**: Public/internal registration validates `INTERNAL_EMAIL_DOMAIN` (supporting comma-separated domains or `*`). The backend generates a secure initial password, emails it via SMTP, and enforces `must_change_password = true` on first login.
- **Super Admin User Creation & Admin Password Reset**: `SUPER_ADMIN` can create users (backend generates and emails the initial password) and **Reset Password** for other users from User Management (`POST /api/users/:id/reset-password`). Self-reset is blocked (redirected to Settings). The backend verifies SMTP transport before mutating Supabase Auth, updates the password, sets `must_change_password = true`, invalidates the user's auth cache, records an audit log entry, and emails the temporary password.
- **Password Policy & Recovery**: Passwords require at least 12 characters with uppercase, lowercase, digit, and special character, without leading/trailing whitespace. Forgot-password responses are enumeration-safe. User Management relies on status activation/deactivation rather than legacy user deletion UI paths.

### Document Repository (2-Tab Access & `Shared internally`)

- **2-Tab Repository & Output Grouping**: Role-scoped repository tabs separate **All accessible** documents from **My projects** (`SALES`) or **Assigned projects** (`SA`/`HEAD_SA`), grouping official repository documents and approved milestone outputs with private version history, comments, ZIP archive export, and short-lived signed URLs (`phase10a5`, `phase29`, `phase32`).
- **Project Name Resolution for `Shared internally`**: Items shared across projects (`SHARED_INTERNAL`) resolve and display their original source project name and customer metadata cleanly rather than falling back to placeholder text.

### Notifications & SMTP Email (`nodemailer`)

- **In-App, SMTP Email & Telegram**: In-app notifications (`phase10c1`) are paired with non-blocking, fail-safe SMTP email delivery via `nodemailer` (`email.service.ts` and `email-notification.service.ts`) and opt-in Telegram Bot notifications.
- **Email Triggers**: Account onboarding, self-service password recovery, admin password resets, H-1 deadline reminders, Project Plan submissions/approvals/rejections (+ PIC assignment), output document submissions/approvals/revision requests, scope changes, and meeting/MoM events.
- **Telegram Reliability**: Uses one-time hashed link tokens, delivery state tracking (`RETRYABLE`, `AMBIGUOUS`, `TERMINAL`), bounded automatic retries for safe retryable failures, and `SUPER_ADMIN` delivery-health visibility (`phase10c4a`–`phase10c7b`).

## Database Migrations

SQL files under `backend/supabase/` are incremental schema-history and operational scripts. They are **not** applied automatically on startup.

Do not sort filenames lexicographically and execute them blindly (`phase10...` sorts before `phase2...`). Always follow the phase order and check `*-preflight.sql` / `*-verify.sql` where provided. See [the database guide](backend/supabase/README.md) for the full phase breakdown through **Phase 54**.

| Capability / Milestone | Migration file(s) |
| --- | --- |
| Project Plan approvals & Documents repository | `phase10a-project-plan-approvals.sql`, `phase10a5-documents.sql` |
| In-app notifications & Telegram delivery | `phase10c1-notifications.sql` through `phase10c7b-telegram-retry-claim.sql` |
| Auth hardening, output documents, scope & sequential phases | `phase11a-auth-user-hardening.sql` through `phase35-parallel-work-and-outcome-evidence.sql` |
| Output timeline, Project Meetings & MoM (3-layer RBAC) | `phase36-output-document-timeline.sql` through `phase41-meeting-minutes.sql` |
| PIC carry-forward, stage evidence & direct tender results | `phase42-carry-phase-pic.sql` through `phase44-record-tender-result-directly.sql` |
| H-1 deadline reminders & Edit Outputs scope changes | `phase45-deadline-reminders.sql`, `phase46-approved-scope-changes.sql` |
| Google Calendar integration | `phase47-google-calendar.sql` |
| 1-to-1 milestone mapping, `Tender Process` last order & `started_at` | `phase48-1to1-milestones.sql` through `phase53-pra-tender-1to1-and-started-at.sql` |
| Composite & partial performance indexes | `phase54-performance-indexes.sql` |

## Environment Configuration

Copy the templates and replace placeholders with values appropriate to your environment. Never commit `.env` files.

### Backend

```powershell
Copy-Item backend/.env.example backend/.env
```

Must stay synchronized with [`backend/.env.example`](backend/.env.example):

```env
PORT=5000
NODE_ENV=development
# false (default), loopback/linklocal/uniquelocal, hop count 0-10, or trusted IP/CIDR entries
TRUST_PROXY=false
CORS_ORIGIN=http://localhost:3000

SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-supabase-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key
SUPABASE_DOCUMENT_BUCKET=workflow-documents

APP_BASE_URL=http://localhost:3000
# Set SMTP_ENABLED=true to enable real SMTP email delivery via nodemailer
SMTP_ENABLED=false
SMTP_HOST=smtp.example.internal
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
SMTP_FROM="Workflow Repository <no-reply@example.com>"
PASSWORD_RESET_URL=http://localhost:3000/reset-password
# Supports comma-separated domains (e.g. example.co.id,gmail.com) or * for any domain
INTERNAL_EMAIL_DOMAIN=example.co.id
DEFAULT_REGISTER_ROLE=SA

TELEGRAM_BOT_USERNAME=
TELEGRAM_BOT_TOKEN=
TELEGRAM_WEBHOOK_SECRET=

# Optional Google Calendar integration (backend only; see docs/google-calendar.md)
GOOGLE_CALENDAR_CLIENT_ID=
GOOGLE_CALENDAR_CLIENT_SECRET=
GOOGLE_CALENDAR_REDIRECT_URI=http://localhost:3000/settings/google-calendar/callback
GOOGLE_CALENDAR_APP_URL=http://localhost:3000
# Generate 32 random bytes encoded as 64 hex characters. Keep stable and private.
GOOGLE_CALENDAR_TOKEN_KEY=
```

`SUPABASE_SERVICE_ROLE_KEY`, SMTP credentials (`SMTP_USER`, `SMTP_PASS`), Google OAuth credentials (`GOOGLE_CALENDAR_CLIENT_SECRET`, `GOOGLE_CALENDAR_TOKEN_KEY`), `TELEGRAM_BOT_TOKEN`, and `TELEGRAM_WEBHOOK_SECRET` are **backend-only secrets**.

### Frontend

```powershell
Copy-Item frontend/.env.example frontend/.env
```

Must stay synchronized with [`frontend/.env.example`](frontend/.env.example):

```env
NEXT_PUBLIC_API_URL=http://localhost:5000/api
```

Never add Supabase service-role keys, SMTP secrets, Google OAuth secrets, or Telegram tokens to frontend environment files.

## Local Development

### Option 1: Root Scripts (Recommended)

From the repository root:

```powershell
# In terminal 1:
npm.cmd run dev:backend

# In terminal 2:
npm.cmd run dev:frontend
```

Frontend development uses `.next-dev`, while production builds use `.next`. Keeping these folders separate prevents a build from replacing chunks used by the running development server.

### Option 2: Docker Compose

Ensure `backend/.env` and `frontend/.env` are configured, then run:

```powershell
docker compose up --build
```

The images use Node.js 22 and run both services in production mode on ports `5000` and `3000`. The frontend API address is embedded at build time through `NEXT_PUBLIC_API_URL` in `docker-compose.yml` (rebuild the frontend image after changing it). Camera sign-in requires development mode and the local Python/model runtime via Option 1.

Default local addresses:

- Frontend: `http://localhost:3000`
- Backend API: `http://localhost:5000/api`
- Health check: `http://localhost:5000/api/health`

## Verification

Run the full monorepo check from the repository root:

```powershell
npm.cmd run check
```

Or run individual root and per-package scripts:

```powershell
npm.cmd run typecheck                 # Typecheck backend & frontend
npm.cmd run lint                      # Lint frontend code (eslint src)
npm.cmd run test                      # Run backend test:ci & frontend test suite
npm.cmd run build                     # Build backend & frontend bundles

npm.cmd --prefix backend run typecheck
npm.cmd --prefix backend run test:ci  # Isolated CI suite (excludes 8 local Python/model tests)
npm.cmd --prefix frontend run typecheck
npm.cmd --prefix frontend run lint
npm.cmd --prefix frontend run test
npm.cmd --prefix frontend run check   # typecheck + lint + test
git diff --check                      # Whitespace and conflict check
```

## Security Notes

- Never commit `.env` files, credentials, tokens, passwords, or webhook secrets.
- Keep `SUPABASE_SERVICE_ROLE_KEY`, SMTP secrets, Google Calendar OAuth secrets/keys, Telegram bot tokens, and webhook secrets backend-only.
- Do not log credentials, temporary passwords, tokens, or signed document URLs.
- Supabase document storage is private; signed download URLs are short-lived and issued only after backend access verification.
- Password reset responses avoid account enumeration, and admin password reset preflights SMTP before changing user credentials.
- Server-side role checks and PostgreSQL RPC guards enforce authorization; frontend `RoleGuard` is UI guidance, not the security boundary.
- Telegram identity linking prevents silent reassignment to another application user, and ambiguous Telegram deliveries are not retried automatically.

## Production Readiness

Core application functionality is implemented. Production deployment, fresh-database bootstrap verification, final security review, and full multi-role UAT remain separate finalization work and are not represented as completed by this repository.
