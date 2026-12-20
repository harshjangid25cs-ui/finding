/**
 * Post-deploy live smoke check script.
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/smoke-live.ts https://your-backend.onrender.com
 *
 * Does NOT create accounts, modify data, or send emails.
 * Prints ONLY pass/fail statuses (never secrets, tokens, or response bodies).
 */
async function main() {
  const rawBase = process.argv[2];
  if (!rawBase || !/^https?:\/\//i.test(rawBase)) {
    console.log("FAIL | Usage: npx tsx scripts/smoke-live.ts <https://backend-base-url>");
    process.exit(1);
  }
  const base = rawBase.replace(/\/+$/, "");

  let failures = 0;
  const check = (ok: boolean, label: string) => {
    if (ok) {
      console.log(`PASS | ${label}`);
    } else {
      failures += 1;
      console.log(`FAIL | ${label}`);
    }
  };

  const hasStackTrace = (text: string) =>
    /\bat\s+[A-Za-z0-9_$.<>]+\s+\(|node_modules|PrismaClient|SyntaxError:|TypeError:/i.test(text);

  // 1. Health check
  try {
    const res = await fetch(`${base}/api/health`);
    const body = await res.json().catch(() => ({}));
    check(res.status === 200 && body?.status === "healthy", "GET /api/health returns 200 healthy");
    check(!res.headers.get("x-powered-by"), "X-Powered-By header is absent");
    check(res.headers.get("x-content-type-options") === "nosniff", "X-Content-Type-Options: nosniff present");
    check(res.headers.get("referrer-policy") === "no-referrer", "Referrer-Policy: no-referrer present");
    check(Boolean(res.headers.get("x-request-id")), "X-Request-Id header present");
  } catch {
    check(false, "GET /api/health reachable");
  }

  // 2. Protected routes return 401 without token
  for (const route of ["/api/confession/feed", "/api/discover", "/api/chatroom", "/api/admin/stats"]) {
    try {
      const res = await fetch(`${base}${route}`);
      check(res.status === 401, `GET ${route} returns 401 without token`);
    } catch {
      check(false, `GET ${route} reachable`);
    }
  }

  // 3. Disallowed Origin rejected with no Access-Control-Allow-Origin header
  try {
    const res = await fetch(`${base}/api/health`, {
      headers: { Origin: "https://evil.example" },
    });
    check(
      res.status === 403 && !res.headers.get("access-control-allow-origin"),
      "Disallowed Origin gets 403 and no Access-Control-Allow-Origin header"
    );
  } catch {
    check(false, "CORS rejection check reachable");
  }

  // 4. API CSP header present
  try {
    const res = await fetch(`${base}/api/confession/feed`);
    const csp = res.headers.get("content-security-policy") || "";
    check(csp.includes("default-src 'none'"), "Strict /api Content-Security-Policy present");
  } catch {
    check(false, "CSP header check reachable");
  }

  // 5. Debug endpoint returns 401 (unauth) or 404 (disabled)
  try {
    const res = await fetch(`${base}/api/admin/debug/client-ip`);
    check(res.status === 401 || res.status === 404, "GET /api/admin/debug/client-ip returns 401 or 404");
  } catch {
    check(false, "Debug endpoint check reachable");
  }

  // 6. Rate-limit headers present + empty login returns 400 without stack trace
  try {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const text = await res.text();
    const hasRl =
      Boolean(res.headers.get("ratelimit")) ||
      Boolean(res.headers.get("ratelimit-limit")) ||
      Boolean(res.headers.get("x-ratelimit-limit"));
    check(hasRl, "Rate-limit header present on POST /api/auth/login");
    check(res.status === 400 && !hasStackTrace(text), "POST /api/auth/login empty body returns 400 with no stack trace");
  } catch {
    check(false, "Rate-limit & login error check reachable");
  }

  // 7. Unknown GET and POST /api/* return JSON 404 without stack trace
  for (const method of ["GET", "POST"] as const) {
    try {
      const res = await fetch(`${base}/api/nonexistent-smoke-route`, { method });
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      const text = await res.text();
      check(
        res.status === 404 && ct.includes("application/json") && !hasStackTrace(text),
        `${method} /api/nonexistent-smoke-route returns JSON 404 with no stack trace`
      );
    } catch {
      check(false, `${method} 404 check reachable`);
    }
  }

  // 8. Malformed JSON returns 400 without stack trace
  try {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json",
    });
    const text = await res.text();
    check(res.status === 400 && !hasStackTrace(text), "Malformed JSON returns 400 with no stack trace");
  } catch {
    check(false, "Malformed JSON check reachable");
  }

  if (failures > 0) {
    console.log(`Smoke check completed with ${failures} failure(s).`);
    process.exit(1);
  }
  console.log("All live smoke checks passed.");
}

main().catch(() => {
  console.log("FAIL | Unexpected smoke-live error");
  process.exit(1);
});
