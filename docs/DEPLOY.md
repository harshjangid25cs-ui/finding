# Finding — First Production Deployment Runbook

Target free-tier stack (no credit card required):
- **Database:** Neon Postgres (separate `dev` and `prod` projects)
- **Backend:** Render Free Web Service (Node 22 LTS, Singapore)
- **Frontend:** Vercel (Vite SPA)
- **ID Photo Storage:** Backblaze B2 (private S3-compatible bucket)
- **OTP Email:** Brevo (primary) + Mailjet (secondary), HTTPS APIs only
- **Bot Protection:** Cloudflare Turnstile
- **Uptime:** UptimeRobot pinging `/api/health` every 5 minutes
- **Scheduled Retention Purge:** GitHub Actions (`.github/workflows/purge-id-photos.yml`)

> Never commit real secrets, tokens, API keys, or connection strings to Git.

---

## Step 1 — Reserve Names & URLs First

Choose both project/service names **before** setting any environment variable, because each platform references the other's URL:

1. **Vercel project name** (e.g. `finding-campus`) → determines `https://<vercel-project>.vercel.app` (used in `FRONTEND_ORIGINS` on Render and Cloudflare Turnstile hostnames).
2. **Render service name** (e.g. `finding-api`) → determines `https://<render-service>.onrender.com` (used in `VITE_API_URL` on Vercel as `https://<render-service>.onrender.com/api`).

---

## Step 2 — Create Neon Postgres Projects (`dev` and `prod`)

Create two separate Neon projects (one for local/dev testing, one for production) in the region closest to Render Singapore (e.g. AWS `ap-southeast-1`).

`backend/prisma/schema.prisma` already configures both URLs:
```prisma
datasource db {
  provider  = "postgresql"
  url       = env("DATABASE_URL")
  directUrl = env("DIRECT_URL")
}
```

### Exact Connection String Parameters
- **`DATABASE_URL` (pooled — hostname contains `-pooler`, used at runtime):**
  ```text
  postgresql://USER:PASSWORD@ep-EXAMPLE-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&pgbouncer=true&connect_timeout=15&pool_timeout=15&connection_limit=5
  ```
  - `sslmode=require`: enforces TLS to Neon.
  - `pgbouncer=true`: required by Prisma when connecting through Neon's PgBouncer transaction pooler (disables prepared-statement assumptions that break under transaction pooling).
  - `connect_timeout=15`: gives Neon's serverless compute time to wake from scale-to-zero (default `5s` can fail with `P1001` during cold starts).
  - `pool_timeout=15`: slightly raises Prisma's local pool acquisition wait.
  - `connection_limit=5`: keeps Prisma's pool small and friendly on Neon's free tier for a single Render instance.
- **`DIRECT_URL` (unpooled — hostname has NO `-pooler`, used only by Prisma CLI):**
  ```text
  postgresql://USER:PASSWORD@ep-EXAMPLE.ap-southeast-1.aws.neon.tech/neondb?sslmode=require
  ```

Official documentation references:
- Neon — Connect from Prisma: https://neon.com/docs/guides/prisma
- Neon — Connection pooling (PgBouncer): https://neon.com/docs/connect/connection-pooling
- Prisma — Connection pool & URL parameters: https://www.prisma.io/docs/orm/prisma-client/setup-and-configuration/databases-connections/connection-pool
- Prisma — Database connection troubleshooting (`connect_timeout` / `P1001`): https://www.prisma.io/docs/orm/prisma-client/setup-and-configuration/databases-connections/connection-management

---

## Step 3 — Push Schema from Your Machine (`DIRECT_URL`)

With `DATABASE_URL` and `DIRECT_URL` exported in your local shell (or temporary `backend/.env`), push the schema to **prod**:

```bash
cd backend
npx prisma db push
```

Confirm tables were created in Neon Console. (Because there is no existing data, do **not** run `migrate-id-photos-to-s3.ts` or `harden-guest-accounts.ts`.)

---

## Step 4 — Set Up Backblaze B2 (Private Bucket + Scoped Keys)

1. Create a **Private** bucket (no public read access) in Backblaze B2 (e.g. `finding-id-photos-prod`).
2. Note the S3-compatible **Endpoint** (`https://s3.<region>.backblazeb2.com`) and **Region** (e.g. `us-west-004` or `eu-central-003`).
3. **Never use your Master Application Key** with the S3-compatible API. Create **two** scoped Application Keys restricted to this single bucket:
   - **Runtime Backend Key (Render):** `readFiles`, `writeFiles`, `deleteFiles`, `listAllBucketNames`
   - **Dedicated Purge Key (GitHub Actions):** `writeFiles`, `deleteFiles`, `listAllBucketNames`
     - *Why both `writeFiles` and `deleteFiles`?* Per Backblaze B2's official S3-compatible documentation (https://www.backblaze.com/docs/cloud-storage-s3-compatible-api and https://www.backblaze.com/docs/cloud-storage-application-keys), S3 `DeleteObject` **by key name** (without `versionId`) requires **`writeFiles`**, while deleting a specific version requires **`deleteFiles`**. `listAllBucketNames` is needed when single-bucket keys interact with AWS SDK S3 clients.
4. Keep bucket lifecycle rules clean (do **not** rely solely on lifecycle rules — the purge workflow also clears the DB key and stamps `studentIdPhotoDeletedAt`).

---

## Step 5 — Set Up Brevo & Mailjet (HTTPS OTP Email)

Render's free tier blocks outbound SMTP (`25`, `465`, `587`), so all email uses HTTPS APIs.
1. **Brevo (primary, 280/day soft cap):** verify your sender address (`EMAIL_FROM`), generate an API key (`BREVO_API_KEY`).
2. **Mailjet (secondary fallback, 180/day soft cap):** verify the same sender address, generate `MAILJET_API_KEY` and `MAILJET_API_SECRET`.

---

## Step 6 — Create Cloudflare Turnstile Widget

1. Create a Turnstile widget (Managed mode).
2. Add hostnames:
   - `<vercel-project>.vercel.app`
   - `localhost` (only if testing Turnstile locally)
3. Copy the **Site Key** (`VITE_TURNSTILE_SITE_KEY`, public) and **Secret Key** (`TURNSTILE_SECRET_KEY`, backend only).

---

## Step 7 — Create & Configure Render Free Web Service (`backend`)

- **Region:** Singapore
- **Root Directory:** `backend`
- **Runtime:** Node (set `NODE_VERSION=22` to match `engines: ">=20 <23"`)
- **Build Command:** `npm ci && npm run build` (runs `prisma generate && tsc`)
- **Start Command:** `npm start` (`node dist/index.js`)
- **Health Check Path:** `/api/health`
- **Instances:** `1` (OTP store, rate limits, WS room cache, and daily email budget are in-memory)

### Render Environment Variables
| Variable | Value / Notes |
| --- | --- |
| `NODE_ENV` | `production` |
| `NODE_VERSION` | `22` |
| `DATABASE_URL` | Neon **pooled** URI with `?sslmode=require&pgbouncer=true&connect_timeout=15&pool_timeout=15&connection_limit=5` |
| `DIRECT_URL` | Optional on Render (Neon direct URI, used only by Prisma CLI) |
| `JWT_SECRET` | Random CSPRNG string, min 32 chars (e.g. `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`) |
| `ADMIN_SEED_EMAIL` | Your Super Admin login email |
| `ADMIN_SEED_PASSWORD` | Strong password, min 12 chars |
| `TRUST_PROXY_HOPS` | `1` (verify in Step 10) |
| `FRONTEND_ORIGINS` | `https://<vercel-project>.vercel.app` (bare origin, no trailing slash) |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret key |
| `ENABLE_DEBUG_ENDPOINTS` | `false` |
| `BREVO_API_KEY` | Brevo HTTPS API key (or omit temporarily if only Mailjet is active) |
| `MAILJET_API_KEY` | Mailjet API key (must be paired with secret) |
| `MAILJET_API_SECRET` | Mailjet API secret |
| `EMAIL_FROM` | Verified sender email |
| `EMAIL_FROM_NAME` | `Finding` |
| `EMAIL_SINK` | **NEVER set on Render** (dev/test only; backend refuses to boot if set on hosted platforms or in production) |
| `S3_ENDPOINT` | `https://s3.<region>.backblazeb2.com` |
| `S3_REGION` | B2 region |
| `S3_BUCKET` | Private bucket name |
| `S3_ACCESS_KEY_ID` | Runtime B2 key ID |
| `S3_SECRET_ACCESS_KEY` | Runtime B2 application key |
| `ID_PHOTO_RETENTION_DAYS` | `7` |

Deploy and wait until `/api/health` returns `200 {"status":"healthy",...}`.

---

## Step 8 — Deploy Vercel Frontend (`frontend`)

- **Root Directory:** `frontend`
- **Framework Preset:** Vite
- **Build Command:** `npm run build` (fails loudly if `VITE_API_URL` or `VITE_TURNSTILE_SITE_KEY` is missing or not `https://`)
- **Output Directory:** `dist`
- **Environment Variables (Production):**
  - `VITE_API_URL`: `https://<render-service>.onrender.com/api`
  - `VITE_TURNSTILE_SITE_KEY`: Cloudflare Turnstile public site key
- [`frontend/vercel.json`](../frontend/vercel.json) already configures SPA rewrites and security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`).

---

## Step 9 — Configure UptimeRobot

Add an HTTP(s) monitor pointing to `https://<render-service>.onrender.com/api/health`:
- Interval: **5 minutes**
- Note: `/api/health` is excluded from all rate limiters and Turnstile.

---

## Step 10 — Verify `TRUST_PROXY_HOPS` (Then Disable Debug Endpoint)

1. Temporarily set `ENABLE_DEBUG_ENDPOINTS=true` on Render and redeploy.
2. Sign in to `/admin/login` to obtain an admin JWT.
3. Call `GET https://<render-service>.onrender.com/api/admin/debug/client-ip` with `Authorization: Bearer <admin-token>` from **two different networks** (e.g. campus/home WiFi and mobile data).
4. Confirm `resolvedIp` matches each device's real public IP and is **not** Render's internal proxy IP. Adjust `TRUST_PROXY_HOPS` if needed.
5. **Immediately set `ENABLE_DEBUG_ENDPOINTS=false` on Render and redeploy.**

---

## Step 11 — Configure GitHub Actions Purge Workflow

In GitHub → **Settings → Secrets and variables → Actions**, add:
- **Secrets:** `DATABASE_URL`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` (dedicated purge key), `S3_SECRET_ACCESS_KEY`
- **Variable (optional):** `ID_PHOTO_RETENTION_DAYS` = `7`

Notice the workflow uses `getPurgeEnv()` so it does **not** need `JWT_SECRET`, admin credentials, Turnstile, or email API keys.

### Empirical Purge Key Test (Do This Before Relying on the Schedule)
1. Upload a small dummy JPEG to your B2 bucket (e.g. `id-photos/purge-smoke.jpg`).
2. Create a matching test `StudentVerification` row with `status = 'Rejected'`, `reviewedAt = NOW() - INTERVAL '10 days'`, `studentIdPhotoKey = 'id-photos/purge-smoke.jpg'`, `studentIdPhotoDeletedAt = NULL`.
3. Trigger **Actions → Purge Expired ID Photos → Run workflow** with `dry_run: true` and verify `Expired matched : 1`.
4. Re-run with `dry_run: false` and verify `Expired deleted : 1` and `Expired failed : 0`.
5. Confirm `id-photos/purge-smoke.jpg` is gone from Backblaze B2 and `studentIdPhotoKey` is `NULL` in Neon, then delete the test row.

### Optional Hardening: Restricted Postgres Role
You may optionally create a separate Neon Postgres role for the purge job with only `SELECT` on `"StudentVerification"` and `UPDATE` on the photo-key columns of `"StudentVerification"` and `"User"`.
> **Warning:** Prisma queries can fail unexpectedly under strict column-level `UPDATE`/`SELECT` privileges if a future query selects or updates an additional column (such as `updatedAt`). Test empirically after any schema change; if it causes failures, use a standard app-scoped role instead.

---

## Step 12 — Local Node 22 CI Check & Live Verification Scripts

Run all local suites under **Node 22 LTS** (matching Render):
```bash
node -v # confirm v22.x
cd backend
npm run build
npm run test:env
npm run test:ws
npm run test:perimeter
npm run test:phase6
npx tsx scripts/api-leak-check.ts
npx tsx scripts/auth-flow-check.ts
```

Run live verification against production:
```bash
cd backend
npx tsx scripts/test-storage.ts
npx tsx scripts/send-test-email.ts you@example.com
npx tsx scripts/smoke-live.ts https://<render-service>.onrender.com
```

---

## Step 13 — Soft Launch Checklist

- [ ] Admin login works at `https://<vercel-project>.vercel.app/admin/login` (and invalid creds fail with generic error).
- [ ] Register test student → receive OTP email (check spam folder) → verify → complete setup → upload student ID photo.
- [ ] Confirm ID upload stores `studentIdPhotoKey` (`id-photos/*.jpg`) in Neon and `studentIdPhotoUrl` is `NULL`.
- [ ] Confirm unverified test account sees `Verification Pending` banner, can read/like public stories, and gets `403 VERIFICATION_REQUIRED` on gated actions.
- [ ] Open Admin → Verifications → view 5-minute presigned ID preview → approve test student.
- [ ] Confirm test student clears banner within ~60s (or on window focus) without page reload and can connect/chat over WebSocket.
- [ ] Test **Log Out of All Devices** from Profile → confirm old token returns `401`.
- [ ] Delete the test account from Admin → confirm B2 object is deleted first, then DB row.
- [ ] Confirm `ENABLE_DEBUG_ENDPOINTS=false` on Render and `smoke-live.ts` passes all checks.

---

## Operational Playbooks

### When the Free Render Service Sleeps
- Render free web services spin down after ~15 minutes of inactivity; cold start takes ~30–60 seconds.
- UptimeRobot pinging `/api/health` every 5 minutes keeps the service awake during normal operation.
- After any restart/sleep, in-memory state resets (pending OTPs, verification proofs, rate-limit counters, WS room caches, `authUserCache`, daily email counters). Users simply request a new OTP or reconnect automatically.
- **Single-instance constraint:** `authUserCache` (30 s TTL, bounded to 2,000 entries in `backend/src/services/authUserCache.ts`), rate-limit counters, OTP stores, and WS room state are **valid only for a single backend instance**. Before scaling horizontally to 2+ instances, move them to shared storage (e.g. Redis) or disable `authUserCache`.

### When Brevo Approval / Sender Verification Is Pending
- You can launch on **Mailjet only**: leave `BREVO_API_KEY` empty on Render and set `MAILJET_API_KEY`, `MAILJET_API_SECRET`, and verified `EMAIL_FROM`.
- Once Brevo approves your account/sender, add `BREVO_API_KEY` and redeploy — Brevo automatically becomes primary (280/day soft cap) with Mailjet as fallback (180/day soft cap).
- Ask early soft-launch testers to check their spam folder.
