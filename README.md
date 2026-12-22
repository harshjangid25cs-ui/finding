# Finding — Anonymous Campus Story & Real-Time Connection Platform

> A full-stack, real-time campus social platform where students anonymously share stories, discover peers, request 1-on-1 connections, and chat in real time — backed by verified student ID onboarding, private object storage, and an admin moderation console.

---

## Table of Contents

- [Overview](#overview)
- [Tech Stack](#tech-stack)
- [System Architecture](#system-architecture)
- [Security & Privacy Highlights](#security--privacy-highlights)
- [Project Structure](#project-structure)
- [Getting Started (Local Development)](#getting-started-local-development)
- [Environment Configuration](#environment-configuration)
- [Testing & Verification](#testing--verification)
- [Deployment & Operations Docs](#deployment--operations-docs)

---

## Overview

1. **Anonymous Identity**: Students choose a mystery handle (e.g., `Anon_...`) and animated meme-cat avatar. Public feeds, comments, search, and discover endpoints never expose real names, emails, phone numbers, or student ID photos to other students.
2. **Student ID Verification**: New accounts upload a college ID photo (`POST /api/auth/upload-id` or `/api/verification/upload`). Images are validated by magic bytes, stripped of EXIF/GPS metadata with `sharp`, stored in a private Backblaze B2 bucket under random UUID keys, and viewed by admins only via short-lived (5-minute) presigned URLs. Unverified accounts are gated (`403 VERIFICATION_REQUIRED`) from identity-sensitive routes.
3. **1-on-1 Connection & Real-Time Chat**: Students can respond to a story; if the author accepts, a private chat room unlocks with live WebSocket updates (`/hubs/chat`) and cursor-paginated history.
4. **Admin Moderation Console**: Accessible at `/admin/login`. Uses DB-backed admin accounts (`Admin` / `Super Admin`), live session hydration via `GET /api/admin/me`, verification review, confession/report moderation, user suspension/promotion, and a PII-free `AuditLog`.
5. **IST Time Formatting**: The backend stores and returns UTC ISO-8601 (`Z`) timestamps; the frontend formats all relative and absolute timestamps in India Standard Time (`Asia/Kolkata`, `en-IN`).

---

## Tech Stack

### Frontend (`frontend/`)
- **Framework**: React 19 + TypeScript + Vite 6
- **Styling & Icons**: Tailwind CSS v4 + Lucide React
- **Real-Time Client**: `@microsoft/signalr` (WebSockets transport + `/hubs/chat/negotiate`)
- **Bot Protection**: Cloudflare Turnstile (`VITE_TURNSTILE_SITE_KEY`)
- **Smart Polling**: `useSmartPoll` (jittered fallback polling, visibility pause, exponential backoff, `AbortController`)

### Backend (`backend/`)
- **Runtime**: Node.js 22 LTS (`>=20 <23`) + Express 4 + TypeScript
- **Database**: PostgreSQL (Neon) via Prisma 6.12.0 (`DATABASE_URL` pooled + `DIRECT_URL` direct)
- **Real-Time Hub**: `ws` WebSocket server with SignalR negotiation (`/hubs/chat/negotiate` & `/hubs/chat`)
- **Object Storage**: Backblaze B2 (S3-compatible via `@aws-sdk/client-s3` & `@aws-sdk/s3-request-presigner`) + `sharp`
- **Email Delivery**: Brevo (primary) and Mailjet (secondary) HTTPS APIs with daily budget & circuit breaker (`EMAIL_SINK=console` in local dev/test only)
- **Security**: `helmet`, strict `FRONTEND_ORIGINS` CORS allowlist, `zod` schema validation, `bcryptjs`, `jsonwebtoken` (`HS256`), `express-rate-limit`, Cloudflare Turnstile

---

## System Architecture

```text
┌──────────────────────────────────┐
│  React 19 + Vite SPA (Vercel)    │
│  Port 5173 (dev)                 │
└───────────┬──────────────▲───────┘
            │              │
  REST API  │              │ WebSocket (/hubs/chat)
  (Bearer   │              │ + /hubs/chat/negotiate
   JWT)     ▼              │
┌──────────────────────────┴───────┐
│  Express + ws Backend (Render)   │
│  Port 5000 (dev)                 │
└───┬───────────┬──────────────┬───┘
    │           │              │
    ▼           ▼              ▼
┌────────┐ ┌──────────┐ ┌──────────────┐
│  Neon  │ │ Backblaze│ │ Brevo/Mailjet│
│Postgres│ │    B2    │ │ + Turnstile  │
└────────┘ └──────────┘ └──────────────┘
```

---

## Security & Privacy Highlights

- **Fail-Fast Configuration (`backend/src/config/env.ts`)**: The backend refuses to boot if required secrets (`DATABASE_URL`, `JWT_SECRET` >= 32 chars, `ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD` >= 12 chars) or production settings (`FRONTEND_ORIGINS`, `TURNSTILE_SECRET_KEY`, `S3_*`, email provider) are missing.
- **Zero Hardcoded Secrets**: Admin accounts are seeded idempotently from env and authenticated against bcrypt hashes; no credentials ship in the frontend bundle or persisted `localStorage`.
- **OTP & Auth Hardening**: 6-digit OTPs generated with `node:crypto` `randomInt`, stored as salted HMAC-SHA256 hashes, 10-minute expiry, 5-attempt lockout, single-use signed verification proof (`jti` replay protection), uniform login/OTP responses, and `tokenVersion` session revocation.
- **WebSocket Authorization**: Handshake verifies JWT, live `isActive`, `isVerifiedBadge`/`Admin`, and `tokenVersion`; `JoinRoom`, `SendMessage`, and `SendTyping` verify room membership and `room.isActive` against the DB with per-socket caching and invalidation.
- **Perimeter & Abuse Controls**: `helmet`, disabled `X-Powered-By`, exact-origin CORS (`credentials: false`), `100kb` global JSON limit (`6mb` only on ID uploads), NAT-safe per-IP and per-user rate limiters, and Turnstile verification.
- **PII-Free Audit Trail & Retention**: Admin mutations write PII-free `AuditLog` entries (`actorId`, role label, action, `type:id`, timestamp). Reviewed student ID photos are purged after `ID_PHOTO_RETENTION_DAYS` (default `7`) via `.github/workflows/purge-id-photos.yml`.

---

## Project Structure

```text
├── .github/workflows/
│   ├── gitleaks.yml                 # Secret scanning on push / PR
│   └── purge-id-photos.yml          # Scheduled B2 ID photo retention purge
├── backend/
│   ├── prisma/schema.prisma         # Prisma models & indexes
│   ├── scripts/                     # Security, storage, load, and smoke test suites
│   ├── src/
│   │   ├── config/env.ts            # Validated environment loader
│   │   ├── db/userSelects.ts        # Explicit Prisma select allowlists
│   │   ├── middleware/              # JWT auth, rate limiters
│   │   ├── routes/                  # auth, confession, interaction, chatroom,
│   │   │                            # discover, profile, notification, verification, admin
│   │   ├── services/                # OTP, email providers, B2 storage, auditLog,
│   │   │                            # authUserCache, turnstile
│   │   ├── utils/                   # CORS, clientIp, errorHandler, idPhoto
│   │   ├── validation/schemas.ts    # Zod request schemas
│   │   ├── websocket/chatHub.ts     # WebSocket chat hub & room authorization
│   │   ├── index.ts                 # Express + HTTP/WS server & graceful shutdown
│   │   ├── prisma.ts                # Prisma client singleton
│   │   └── seed.ts                  # Idempotent Super Admin seeder
│   ├── .env.example
│   └── package.json
├── frontend/
│   ├── scripts/                     # API config, session, time, poll, W-01, admin-auth checks
│   ├── src/
│   │   ├── admin/                   # Admin Console (/admin/*)
│   │   ├── components/              # Shared UI & TurnstileWidget
│   │   ├── config/api.ts            # Single validated VITE_API_URL & WS URL config
│   │   ├── hooks/useSmartPoll.ts    # Jittered, visibility-aware polling hook
│   │   ├── pages/                   # Student onboarding, feed, chat, activity, profile
│   │   ├── services/apiClient.ts    # REST + SignalR client
│   │   ├── store/AppContext.tsx     # App state (sensitive fields stripped on save/load)
│   │   └── utils/                   # IST time formatting, session/storage helpers
│   ├── .env.example
│   ├── vercel.json                  # SPA rewrite + security headers
│   └── package.json
├── docs/
│   ├── DEPLOY.md                    # Step-by-step Render/Vercel/Neon/B2 deploy runbook
│   ├── LOAD_TEST.md                 # k6 & WebSocket load-testing guide
│   └── MANUAL_REGRESSION.md         # Manual QA & regression checklist
└── README.md
```

---

## Getting Started (Local Development)

### Prerequisites
- **Node.js**: `22 LTS` (`>=20 <23` required by `engines`)
- **PostgreSQL**: Neon dev database (or local Postgres)

### 1. Backend Setup

```bash
cd backend
npm ci
cp .env.example .env
# Fill in DATABASE_URL, DIRECT_URL, JWT_SECRET (32+ chars), ADMIN_SEED_EMAIL,
# ADMIN_SEED_PASSWORD (12+ chars), and optionally EMAIL_SINK=console for local OTPs.

npx prisma generate
npx prisma db push
npm run dev
```

Backend listens on `http://localhost:5000` (health check: `GET /api/health`).

### 2. Frontend Setup

```bash
cd frontend
npm ci
cp .env.example .env
# Ensure VITE_API_URL=http://localhost:5000/api

npm run dev
```

Frontend listens on `http://localhost:5173`. Admin Console is at `http://localhost:5173/admin/login` (sign in with your seeded `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD`).

---

## Environment Configuration

Never commit `.env` files. Reference templates:
- **Backend**: [`backend/.env.example`](backend/.env.example) — `DATABASE_URL`, `DIRECT_URL`, `JWT_SECRET`, `ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD`, `FRONTEND_ORIGINS`, `TRUST_PROXY_HOPS`, `TURNSTILE_SECRET_KEY`, `BREVO_API_KEY`, `MAILJET_API_KEY`, `MAILJET_API_SECRET`, `EMAIL_FROM`, `EMAIL_FROM_NAME`, `EMAIL_SINK` (dev/test only), `S3_*`, `ID_PHOTO_RETENTION_DAYS`, `ENABLE_DEBUG_ENDPOINTS`.
- **Frontend**: [`frontend/.env.example`](frontend/.env.example) — `VITE_API_URL`, `VITE_TURNSTILE_SITE_KEY`.

---

## Testing & Verification

### Backend (`cd backend`)
```bash
npm run build
npm run test:env
npm run test:ws
npm run test:perimeter
npm run test:phase6
npx tsx scripts/api-leak-check.ts
npx tsx scripts/auth-flow-check.ts
npx tsx scripts/test-hardening-phase7.ts
npx tsx scripts/test-hardening-phase8.ts
npx tsx scripts/test-hardening-phase9.ts
npx tsx scripts/test-query-token.ts
npx tsx scripts/test-audit-log.ts
npx tsx scripts/test-admin-stubs-stats.ts
npx tsx scripts/test-admin-me.ts
```

Optional live storage / post-deploy checks:
- `npx tsx scripts/test-storage.ts` — verifies Backblaze B2 upload, presigned GET, fetch, and delete.
- `npx tsx scripts/smoke-live.ts https://<your-backend-host>` — non-destructive post-deploy smoke checks.

### Frontend (`cd frontend`)
```bash
npm run lint
npm run test:api-config
npm run test:session
npm run test:time
npm run test:poll
npm run test:w01
npm run test:admin-auth
npm run build
```

---

## Deployment & Operations Docs

- [`docs/DEPLOY.md`](docs/DEPLOY.md) — First-time production deployment on Neon, Backblaze B2, Render, Vercel, Brevo/Mailjet, Cloudflare Turnstile, and UptimeRobot.
- [`docs/LOAD_TEST.md`](docs/LOAD_TEST.md) — Pre-launch HTTP (`k6`) and WebSocket load testing with staging-only safety guards.
- [`docs/MANUAL_REGRESSION.md`](docs/MANUAL_REGRESSION.md) — End-to-end manual verification checklist.
