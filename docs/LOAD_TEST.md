# Load-Testing Runbook (`finding-app`)

> **Safety rules (read before running):**
> - **Run load tests only before launch, when no real users exist.** The seed and cleanup scripts refuse to run if any user without the `@loadtest.invalid` marker exists in the database (unless you explicitly override on a disposable staging copy with `LOADTEST_ALLOW_REAL_USERS=YES`).
> - Never run against production with real users.
> - Never load-test email/OTP sending, Cloudflare Turnstile, or Backblaze B2 uploads at scale.
> - **Mandatory post-test steps:**
>   1. Run `cleanup-users.ts` (dry-run first, then `--apply`).
>   2. **Rotate `JWT_SECRET`** on the target environment so all generated fixture tokens are invalidated immediately.
>   3. **Check your Neon compute usage** (CU-hours and storage) in the Neon console.

## Targets & Pass/Fail Criteria

| Metric | Launch Target (150 concurrent) | Stress Goal (300+) | Fail Threshold |
| --- | --- | --- | --- |
| HTTP `p95` latency | `< 800 ms` | `< 1,500 ms` | `>= 2,000 ms` |
| HTTP error rate (non-`429`) | `< 1%` | `< 2%` | `>= 5%` |
| HTTP `5xx` responses | **`0`** | **`0`** | `> 0` |
| WebSocket connect success | `>= 99%` | `>= 95%` | `< 95%` |
| WebSocket delivery `p95` | `< 500 ms` | `< 1,000 ms` | `>= 2,000 ms` |
| Backend memory (RSS) | `< 400 MB` (512 MB limit) | Flat over soak | Monotonic growth or OOM restart |
| Neon active connections | Below pool limit | No pool timeout errors | `P2024` / connection exhaustion |

## Prerequisites

- **Install k6** (optional; `http-load.ts` works without k6):
  - Windows: `winget install k6` or `choco install k6`
  - macOS: `brew install k6`
- Generated fixtures live strictly in `backend/scripts/load/.generated/fixtures.json` (**git-ignored**). Never commit or paste token values into issues/logs.

## Step-by-Step: Local Run (e.g. 20 Users)

1. Start your local backend against your **development** database (PowerShell example):
   ```powershell
   npm --prefix backend run dev
   ```
2. Seed 20 fake verified users (explicit confirmation + DB host allowlist required):
   ```powershell
   $env:LOADTEST_CONFIRM='YES_STAGING_ONLY'
   $env:LOADTEST_ALLOWED_DB_HOSTS='127.0.0.1'   # or your exact Neon dev/staging host
   npx --prefix backend tsx backend/scripts/load/seed-users.ts --count 20
   ```
3. Run HTTP load for **both** polling profiles:
   - With **k6**:
     ```powershell
     k6 run -e LOADTEST_CONFIRM=YES_STAGING_ONLY -e BASE_URL=http://127.0.0.1:5000/api -e FIXTURES_PATH=./backend/scripts/load/.generated/fixtures.json -e PROFILE=current -e MAX_VUS=20 backend/scripts/load/k6-mixed.js
     k6 run -e LOADTEST_CONFIRM=YES_STAGING_ONLY -e BASE_URL=http://127.0.0.1:5000/api -e FIXTURES_PATH=./backend/scripts/load/.generated/fixtures.json -e PROFILE=optimized -e MAX_VUS=20 backend/scripts/load/k6-mixed.js
     ```
   - Or with the built-in **Node HTTP runner** (includes local RSS monotonic-growth check):
     ```powershell
     $env:LOADTEST_CONFIRM='YES_STAGING_ONLY'
     npx --prefix backend tsx backend/scripts/load/http-load.ts --url http://127.0.0.1:5000/api --profile current --vus 20 --duration 20
     npx --prefix backend tsx backend/scripts/load/http-load.ts --url http://127.0.0.1:5000/api --profile optimized --vus 20 --duration 20
     ```
4. Run WebSocket chat load (10 rooms = 20 connections):
   ```powershell
   $env:LOADTEST_CONFIRM='YES_STAGING_ONLY'
   npx --prefix backend tsx backend/scripts/load/ws-load.ts --url ws://127.0.0.1:5000/hubs/chat --rooms 10 --duration 20 --pace-ms 5000
   ```
5. Run the local CPU/memory hotspot benchmark (`bcryptjs` + `sharp`):
   ```powershell
   npx --prefix backend tsx backend/scripts/load/bench-hotspots.ts 5
   ```
6. Optional login/bcrypt spike (local/staging without Turnstile):
   ```powershell
   k6 run -e LOADTEST_CONFIRM=YES_STAGING_ONLY -e BASE_URL=http://127.0.0.1:5000/api -e FIXTURES_PATH=./backend/scripts/load/.generated/fixtures.json backend/scripts/load/k6-login-spike.js
   ```
7. Optional tiny Backblaze upload check (writes 4 tiny `<1 KB` PNG objects — **manual only**):
   ```powershell
   k6 run -e LOADTEST_CONFIRM=YES_STAGING_ONLY -e ALLOW_B2_UPLOAD_TEST=YES -e BASE_URL=http://127.0.0.1:5000/api -e FIXTURES_PATH=./backend/scripts/load/.generated/fixtures.json backend/scripts/load/k6-upload-optional.js
   ```
8. **Cleanup (dry-run first, then `--apply`):**
   ```powershell
   npx --prefix backend tsx backend/scripts/load/cleanup-users.ts
   npx --prefix backend tsx backend/scripts/load/cleanup-users.ts --apply
   ```
9. **Rotate `JWT_SECRET`** so fixture tokens are permanently invalid, and **check Neon compute usage**.

## Step-by-Step: Render Staging Run (150 → 300 Users)

1. Point `seed-users.ts` at your **staging** DB host only:
   - Set `LOADTEST_CONFIRM=YES_STAGING_ONLY`
   - Set `LOADTEST_ALLOW_STAGING_PROD_ENV=true` (only if `NODE_ENV=production` on Render staging)
   - Set `LOADTEST_ALLOWED_DB_HOSTS=<exact-neon-staging-host>`
   - Set `LOADTEST_ALLOWED_TARGET_HOSTS=<exact-render-staging-host>`
2. Run `k6-mixed.js` with `MAX_VUS=150` (then `300`) for both `PROFILE=current` and `PROFILE=optimized`.
3. Run `ws-load.ts` with `--rooms 75` (150 concurrent chat sockets).
4. **Watch the Render and Neon dashboards live during the soak:**
   - **Render:** Memory graph (watch for **monotonic RSS increase** that never plateaus or drops after GC — indicates a leak; 512 MB hard limit), CPU saturation, HTTP `429` / `5xx` counts, unexpected restarts.
   - **Neon:** Active connections vs. pool limit, query duration spikes, compute wake/autoscaling events, CU-hours consumed.
5. Run `cleanup-users.ts` (dry-run, then `--apply`), **rotate `JWT_SECRET`**, and verify Neon compute usage returned to idle.

## How to Read Results

- **High `p95` with low `429` and high Render CPU:** likely `bcryptjs` main-thread blocking (check login spike) or heavy feed/notification queries.
- **High `429` from one IP:** IP-keyed rate limiter saturating under NAT (check `authIpSafetyLimiter` / `otpSendIpLimiter` / `registerIpLimiter`).
- **High `p95` with Neon connection errors:** Prisma pool exhaustion or slow unindexed queries (check `DATABASE_URL` `connection_limit` & `pgbouncer=true`).
- **Monotonic RSS growth over a 10+ min soak:** potential leak in in-memory Maps (`MemoryStore`, socket sets) or retained buffers; inspect `runnerRssMonotonicGrowth` locally and the Render memory graph on staging.

## Results Template

| Date | Env | Tool | Profile | Users | Duration | RPS | p50 (ms) | p95 (ms) | p99 (ms) | 429 | 5xx | Peak RSS (MB) | Monotonic? | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| YYYY-MM-DD | local | http-load | current | 20 | 20s | | | | | | | | | |
| YYYY-MM-DD | local | http-load | optimized | 20 | 20s | | | | | | | | | |
| YYYY-MM-DD | local | ws-load | chat | 20 (10 rooms) | 20s | — | | | | — | — | | | |
| YYYY-MM-DD | staging | k6 | current | 150 | 5m | | | | | | | | | |
| YYYY-MM-DD | staging | k6 | optimized | 150 | 5m | | | | | | | | | |
