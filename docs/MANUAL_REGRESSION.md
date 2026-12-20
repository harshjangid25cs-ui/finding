# Manual Regression Checklist

Run through this checklist locally **before release**, and **repeat the entire checklist once on the deployed staging environment** before opening to real users.

> **CSP reminder:** Keep `Content-Security-Policy-Report-Only` in `frontend/vercel.json` in **Report-Only** mode until you narrow the wildcards (`https://*.backblazeb2.com` in `img-src` and `wss://*.onrender.com` in `connect-src`) to your **exact** Backblaze B2 bucket endpoint hostname and your **exact** Render backend service hostname, and verify zero unexpected violations in browser DevTools across every page below (especially Admin ID photo previews and live chat).

## Checklist

- [ ] **Signup with Chrome autofill:** Open `/setup/1` → `/setup/2`, let Chrome autofill name/email/phone, verify the hidden honeypot field (`contact_pref_x1`) is not autofilled, request OTP, verify OTP, and finish signup.
- [ ] **Login via saved password + fast Enter:** Open `/login`, accept browser-saved credentials, immediately press `Enter` (under 1 second). Confirm login succeeds (no form-fill time rejection).
- [ ] **Admin login:** Open `/admin/login`, verify the Turnstile widget renders (when `VITE_TURNSTILE_SITE_KEY` is set), log in with a valid Admin/Super Admin account, and verify invalid passwords show an inline error without loops.
- [ ] **Public & tagged confessions (with Hindi + emoji):**
  - Post a public confession containing long Hindi (Devanagari) text and emojis (up to 5,000 UTF-16 code units). Confirm it saves and renders correctly with IST timestamps.
  - Post a tagged confession targeting a second verified test account and confirm only authorized participants see it.
- [ ] **Comments on tagged confessions (IDOR check):**
  - Comment on your **own** tagged confession → succeeds (`200`).
  - Attempt to read or comment on **someone else's** tagged confession using a third verified account → rejected (`403`).
- [ ] **Interaction respond:**
  - Respond to an eligible public confession → succeeds (`200`).
  - Attempt to call `POST /api/interaction/respond` for another user's private tagged confession → rejected (`403`).
- [ ] **Profile edit (Hindi + `avatarUrl`):**
  - Edit profile name/handle with Hindi text → succeeds and renders cleanly across Sidebar/Profile/Feed.
  - Attempt to submit an `http://` or `javascript:` `avatarUrl` → rejected (`400`). Submit a valid `https://` `avatarUrl` → succeeds.
- [ ] **Chat length & rate-limit UX:**
  - Send a 4,000-character message (including Hindi/emoji) → succeeds.
  - Attempt a 4,001-character message → rejected (`400`), unsent text remains in the input box, friendly inline message shown.
  - Send 61 chat messages rapidly inside 1 minute → 61st returns `429`, friendly inline banner appears with countdown, unsent text remains in input, send button is temporarily disabled and automatically re-enables when the retry timer expires.
  - Confirm WebSocket `HubError` states (`ROOM_INACTIVE` on a frozen room, `RATE_LIMIT_EXCEEDED`) show friendly inline messages (never raw server strings).
- [ ] **Admin guards:**
  - Attempt to delete your own admin account → refused (`400`).
  - Attempt to demote your own admin account → refused (`400`).
  - Attempt to delete or demote the last remaining `Super Admin` → refused (`400`).
  - Open an Admin ID photo preview → loads from Backblaze B2 presigned URL without CSP console violations (report-only).
- [ ] **Feed "Load more" & filter limitation:**
  - Seed/create >30 public confessions → confirm the feed initially loads 30 with pinned items first, `"Load more"` appends older items with no duplicates, and periodic refresh updates/prepends page 1 without resetting loaded older pages or scroll position.
  - Note: client-side search text and the college dropdown filter **only currently loaded posts** (use `"Load more"` to expand the local list; live user search queries `/api/confession/users/search`).
- [ ] **Chat order with >100 messages & catch-up:**
  - Open a room with >100 messages → confirm the **newest 50** messages render in chronological order at the bottom, `"Load older messages"` prepends older pages without duplicates, and switching tabs away/back (or reconnecting WS) catches up newer messages seamlessly via the `after` cursor.
- [ ] **Like notification coalescing:**
  - Like your own story → zero notifications created.
  - Have two different users like an unread story → confirm a single unread `StoryLiked` row updates in place (`"<latest> and 1 other liked your story..."`, no list of likers stored).
  - Mark the notification read and have a third user like → confirm a **new** notification row is created.
- [ ] **Browser Network tab poll/socket check (requests per minute):**
  - Open DevTools → Network (filter `Fetch/XHR`) and record requests/min on each screen while tab is **visible** vs **hidden** (expect `0` polls while hidden, and sharp drop vs prior 3–4s polling):
    - `/feed`: ~1–2 req/min (was ~20 req/min)
    - `/activity`: ~2 req/min (was ~20–40 req/min)
    - `/chats`: ~2 req/min (was ~17 req/min)
    - `/chat/:id`: ~1 req/min catch-up while WS connected / ~2 req/min when disconnected (was ~20 req/min)
    - `/profile`: ~1 req/min (was ~15 req/min)
    - `/admin`: ~2 req/min counts (was ~12 req/min); `/admin/verifications`: ~2 req/min (was ~20 req/min)
  - Confirm an **unverified** user does not spam WS reconnects after `403` and still receives updates via fallback polling.
