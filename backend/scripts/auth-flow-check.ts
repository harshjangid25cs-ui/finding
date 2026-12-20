import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

async function main() {
  process.env.DATABASE_URL = "postgresql://placeholder:placeholder@127.0.0.1:5432/testdb";
  process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  process.env.ADMIN_SEED_EMAIL = "auth-check-admin@example.com";
  process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
  process.env.NODE_ENV = "production";
  process.env.EMAIL_SINK = "";
  process.env.BREVO_API_KEY = "stub-brevo-key-not-real";
  process.env.MAILJET_API_KEY = "stub-mailjet-key-not-real";
  process.env.MAILJET_API_SECRET = "stub-mailjet-secret-not-real";
  process.env.EMAIL_FROM = "no-reply@example.com";
  process.env.EMAIL_FROM_NAME = "Finding";
  process.env.FRONTEND_ORIGINS = "https://app.example.com";
  process.env.TURNSTILE_SECRET_KEY = "stub-turnstile-secret";
  process.env.S3_ENDPOINT = "https://s3.us-west-004.backblazeb2.com";
  process.env.S3_REGION = "us-west-004";
  process.env.S3_BUCKET = "stub-bucket";
  process.env.S3_ACCESS_KEY_ID = "stub-key-id";
  process.env.S3_SECRET_ACCESS_KEY = "stub-secret-key";

  const { prisma } = await import("../src/prisma");
  const { JWT_SECRET, authenticateJwt, verifyJwtToken } = await import("../src/middleware/auth");
  const { authRouter } = await import("../src/routes/auth.routes");
  const { adminRouter } = await import("../src/routes/admin.routes");
  const { confessionRouter } = await import("../src/routes/confession.routes");
  const { EmailService } = await import("../src/services/email/emailService");
  const { BrevoProvider, MailjetProvider } = await import("../src/services/email/providers");
  const { defaultEmailService } = await import("../src/services/email/emailService");
  const { defaultTurnstileService } = await import("../src/services/turnstile");
  defaultTurnstileService.setFetchImpl(async () => new Response('{"success":true}', { status: 200 }));
  const { OtpService, buildOtpEmail } = await import("../src/services/otpService");
  const {
    normalizeEmailForUniqueness,
    normalizeEmailForDelivery,
    isDisposableEmailDomain,
  } = await import("../src/utils/email");

  // ---------- Unit checks: normalization & disposable blocklist ----------
  assert.equal(normalizeEmailForUniqueness("A.B+tag@googlemail.com"), "ab@gmail.com");
  assert.equal(normalizeEmailForUniqueness("a.b@gmail.com"), "ab@gmail.com");
  assert.equal(normalizeEmailForDelivery("  A.B+Tag@Googlemail.com "), "a.b+tag@googlemail.com");
  assert.equal(normalizeEmailForUniqueness("user.name+tag@outlook.com"), "user.name+tag@outlook.com");
  assert.equal(isDisposableEmailDomain("abc@mailinator.com"), true);
  assert.equal(isDisposableEmailDomain("abc@sub.yopmail.com"), true);
  assert.equal(isDisposableEmailDomain("student@gmail.com"), false);
  console.log("PASS | Email Gmail-alias normalization & disposable blocklist");

  // ---------- Unit checks: OTP email content (no links, no images) ----------
  const sampleEmail = buildOtpEmail("123456", "email_verified");
  assert.ok(sampleEmail.subject.startsWith("123456"));
  assert.ok(sampleEmail.text.includes("10 minutes"));
  assert.ok(/ignore/i.test(sampleEmail.text));
  assert.ok(!/https?:\/\/|<a\s|<img\s/i.test(sampleEmail.html));
  assert.ok(!/https?:\/\//i.test(sampleEmail.text));
  console.log("PASS | OTP email template (code in subject, text+HTML, no links/images)");

  // ---------- Unit checks: stubbed Brevo/Mailjet fallback, circuit breaker, budget ----------
  const makeFetchStub = (status: number, body: string, throwErr = false): typeof fetch =>
    (async () => {
      if (throwErr) throw new Error("timeout");
      return new Response(body, { status });
    }) as typeof fetch;

  {
    let mailjetCalls = 0;
    const brevo429 = new BrevoProvider("k", "from@example.com", "Finding", makeFetchStub(429, '{"message":"quota"}'));
    const mjOk = new MailjetProvider("k", "s", "from@example.com", "Finding", async () => {
      mailjetCalls += 1;
      return new Response('{"Messages":[{"To":[{"MessageID":42}]}]}', { status: 200 });
    });
    const svc = new EmailService([brevo429, mjOk]);
    const r = await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    assert.equal(r.ok, true);
    assert.equal(r.provider, "mailjet");
    assert.equal(mailjetCalls, 1);
  }
  {
    let mailjetCalls = 0;
    const brevo500 = new BrevoProvider("k", "from@example.com", "Finding", makeFetchStub(500, "err"));
    const mjOk = new MailjetProvider("k", "s", "from@example.com", "Finding", async () => {
      mailjetCalls += 1;
      return new Response('{"Messages":[{"To":[{"MessageID":43}]}]}', { status: 200 });
    });
    const svc = new EmailService([brevo500, mjOk]);
    const r = await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    assert.equal(r.ok, true);
    assert.equal(r.provider, "mailjet");
    assert.equal(mailjetCalls, 1);
  }
  {
    let mailjetCalls = 0;
    const brevoTimeout = new BrevoProvider("k", "from@example.com", "Finding", makeFetchStub(0, "", true));
    const mjOk = new MailjetProvider("k", "s", "from@example.com", "Finding", async () => {
      mailjetCalls += 1;
      return new Response('{"Messages":[{"To":[{"MessageID":44}]}]}', { status: 200 });
    });
    const svc = new EmailService([brevoTimeout, mjOk]);
    const r = await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    assert.equal(r.ok, true);
    assert.equal(r.provider, "mailjet");
    assert.equal(mailjetCalls, 1);
  }
  {
    let mailjetCalls = 0;
    const brevo400 = new BrevoProvider("k", "from@example.com", "Finding", makeFetchStub(400, "bad"));
    const mjOk = new MailjetProvider("k", "s", "from@example.com", "Finding", async () => {
      mailjetCalls += 1;
      return new Response("{}", { status: 200 });
    });
    const svc = new EmailService([brevo400, mjOk]);
    const r = await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.equal(mailjetCalls, 0, "4xx validation error must NOT fall back");
  }
  {
    // Circuit breaker: 3 consecutive failures open primary for 5 minutes
    let brevoCalls = 0;
    let fakeNow = 1_000_000;
    const brevoFail = new BrevoProvider("k", "from@example.com", "Finding", async () => {
      brevoCalls += 1;
      return new Response("err", { status: 502 });
    });
    const mjOk = new MailjetProvider("k", "s", "from@example.com", "Finding", makeFetchStub(200, '{"Messages":[{"To":[{"MessageID":1}]}]}'));
    const svc = new EmailService([brevoFail, mjOk], () => fakeNow);
    await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    assert.equal(brevoCalls, 3);
    await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    assert.equal(brevoCalls, 3, "Open circuit breaker must skip primary during 5m cooldown");
    fakeNow += 5 * 60 * 1000 + 1;
    await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    assert.equal(brevoCalls, 4, "Circuit breaker should retry primary after 5m cooldown");
  }
  {
    // Daily soft cap switch: Brevo (280) -> Mailjet (180) -> budgetExhausted
    let b = 0;
    let m = 0;
    const p1 = new BrevoProvider("k", "from@example.com", "Finding", async () => {
      b += 1;
      return new Response('{"messageId":"b"}', { status: 201 });
    });
    const p2 = new MailjetProvider("k", "s", "from@example.com", "Finding", async () => {
      m += 1;
      return new Response('{"Messages":[{"To":[{"MessageID":2}]}]}', { status: 200 });
    });
    let fakeNow = Date.UTC(2026, 0, 1, 12, 0, 0);
    const svc = new EmailService([p1, p2], () => fakeNow);
    for (let i = 0; i < 280; i++) {
      const r = await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
      assert.equal(r.provider, "brevo");
    }
    for (let i = 0; i < 180; i++) {
      const r = await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
      assert.equal(r.provider, "mailjet");
    }
    const over = await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    assert.equal(over.ok, false);
    assert.equal(over.budgetExhausted, true);
    assert.equal(b, 280);
    assert.equal(m, 180);
    // Reset on next UTC day
    fakeNow = Date.UTC(2026, 0, 2, 0, 0, 1);
    const nextDay = await svc.sendOtpEmail({ to: "t@example.com", ...sampleEmail });
    assert.equal(nextDay.ok, true);
    assert.equal(nextDay.provider, "brevo");
  }
  console.log("PASS | Provider fallback (429/5xx/timeout, no 4xx), circuit breaker, UTC daily budget");

  // ---------- Unit checks: OTP send limits (cooldown, 3/hr, 6/day, 10/hr per IP) ----------
  {
    let t = Date.UTC(2026, 0, 1, 0, 0, 0);
    const otpSvc = new OtpService(() => t);
    const email = "limit@example.com";
    assert.equal(otpSvc.checkSendLimits("email_verified", email, "1.1.1.1").allowed, true);
    otpSvc.recordSendAttempt("email_verified", email, "1.1.1.1");
    assert.equal(otpSvc.checkSendLimits("email_verified", email, "1.1.1.1").allowed, false); // cooldown
    t += 61_000;
    otpSvc.recordSendAttempt("email_verified", email, "1.1.1.1");
    t += 61_000;
    otpSvc.recordSendAttempt("email_verified", email, "1.1.1.1");
    t += 61_000;
    assert.equal(otpSvc.checkSendLimits("email_verified", email, "1.1.1.1").allowed, false); // 3/hr
    t += 61 * 60 * 1000;
    for (let i = 0; i < 3; i++) {
      assert.equal(otpSvc.checkSendLimits("email_verified", email, "1.1.1.1").allowed, true);
      otpSvc.recordSendAttempt("email_verified", email, "1.1.1.1");
      t += 61_000;
    }
    t += 61 * 60 * 1000;
    assert.equal(otpSvc.checkSendLimits("email_verified", email, "1.1.1.1").allowed, false); // 6/day

    // Per-IP 400/hr (campus WiFi NAT-safe)
    const t2 = Date.UTC(2026, 0, 5, 0, 0, 0);
    const ipSvc = new OtpService(() => t2);
    for (let i = 0; i < 400; i++) {
      assert.equal(ipSvc.checkSendLimits("email_verified", `u${i}@example.com`, "9.9.9.9").allowed, true);
      ipSvc.recordSendAttempt("email_verified", `u${i}@example.com`, "9.9.9.9");
    }
    assert.equal(ipSvc.checkSendLimits("email_verified", "u999@example.com", "9.9.9.9").allowed, false);
    console.log("PASS | OTP send limits (60s cooldown, 3/hr & 6/day per email, 400/hr per IP)");
  }

  // ---------- Integration checks against Express routes ----------
  const activePassword = crypto.randomBytes(12).toString("base64url");
  const adminPassword = crypto.randomBytes(12).toString("base64url");
  const activeHash = await bcrypt.hash(activePassword, 10);
  const adminHash = await bcrypt.hash(adminPassword, 10);

  const users: any[] = [
    {
      id: "user-active",
      anonymousUsername: "ActiveUser",
      email: "active@example.com",
      passwordHash: activeHash,
      realName: "Synthetic Active",
      role: "User",
      isActive: true,
      isVerifiedBadge: true,
      collegeName: "Test College",
      branch: "CS",
      yearSemester: "4",
      mobileNumber: "0000000001",
      gender: "Other",
      studentIdPhotoUrl: null,
      createdAt: new Date(),
    },
    {
      id: "user-inactive",
      anonymousUsername: "InactiveUser",
      email: "inactive@example.com",
      passwordHash: activeHash,
      realName: "Synthetic Inactive",
      role: "User",
      isActive: false,
      isVerifiedBadge: false,
      collegeName: "Test College",
      branch: "CS",
      yearSemester: "4",
      mobileNumber: "0000000002",
      gender: "Other",
      studentIdPhotoUrl: null,
      createdAt: new Date(),
    },
    {
      id: "user-admin",
      anonymousUsername: "SuperAdmin",
      email: "admin-int@example.com",
      passwordHash: adminHash,
      realName: "Synthetic Admin",
      role: "Super Admin",
      isActive: true,
      isVerifiedBadge: true,
      createdAt: new Date(),
    },
  ];

  let guestsCreated = 0;
  let lastCapturedOtp: string | null = null;
  let lastCapturedRecipient: string | null = null;

  // Stub defaultEmailService.sendOtpEmail to capture OTP purely in memory for integration testing
  const origSendOtp = defaultEmailService.sendOtpEmail.bind(defaultEmailService);
  (defaultEmailService as any).sendOtpEmail = async (msg: any) => {
    lastCapturedRecipient = msg.to;
    const m = String(msg.subject || "").match(/^(\d{6})/);
    lastCapturedOtp = m ? m[1] : null;
    return { ok: true, provider: "stub", status: 200, messageId: "stub-1", retryable: false, quotaExceeded: false };
  };

  const orig = {
    userFindFirst: prisma.user.findFirst,
    userFindMany: prisma.user.findMany,
    userFindUnique: prisma.user.findUnique,
    userCreate: prisma.user.create,
    userUpdate: prisma.user.update,
  };

  (prisma.user as any).findFirst = async (args: any) => {
    const w = args?.where;
    if (Array.isArray(w?.OR)) {
      for (const c of w.OR) {
        const em = c?.email?.equals || (typeof c?.email === "string" ? c.email : null);
        if (em) {
          const hit = users.find((u) => u.email.toLowerCase() === String(em).toLowerCase());
          if (hit) return { ...hit };
        }
        if (c?.anonymousUsername) {
          const hit = users.find((u) => u.anonymousUsername === c.anonymousUsername);
          if (hit) return { ...hit };
        }
      }
      return null;
    }
    if (w?.email?.equals) {
      return users.find((u) => u.email.toLowerCase() === String(w.email.equals).toLowerCase()) || null;
    }
    if (w?.anonymousUsername) {
      return users.find((u) => u.anonymousUsername === w.anonymousUsername) || null;
    }
    if (w?.mobileNumber) {
      return users.find((u) => u.mobileNumber === w.mobileNumber) || null;
    }
    return null;
  };
  (prisma.user as any).findMany = async () => users.map((u) => ({ ...u }));
  (prisma.user as any).findUnique = async (args: any) => {
    const hit = users.find((u) => u.id === args?.where?.id);
    return hit ? { ...hit } : null;
  };
  (prisma.user as any).create = async (args: any) => {
    const created = { id: `user-${users.length + 1}`, role: "User", isActive: true, isVerifiedBadge: false, createdAt: new Date(), ...args?.data };
    users.push(created);
    if (String(created.email || "").startsWith("guest_")) guestsCreated += 1;
    return created;
  };
  (prisma.user as any).update = async (args: any) => {
    const hit = users.find((u) => u.id === args?.where?.id);
    if (!hit) return null;
    Object.assign(hit, args?.data);
    return { ...hit };
  };

  let loggedOtpLeak = false;
  const origLog = console.log;
  const origWarn = console.warn;
  const checkLog = (...args: any[]) => {
    const line = args.map((a) => String(a)).join(" ");
    if (/Verification OTP|OTP GENERATED|\b\d{6}\b/.test(line)) loggedOtpLeak = true;
  };
  console.log = checkLog;
  console.warn = checkLog;

  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  app.use("/api/admin", adminRouter);
  app.use("/api/confession", confessionRouter);
  app.get("/api/protected-check", authenticateJwt, (_req, res) => res.json({ ok: true }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}`;

  try {
    // Pass stubbed turnstile token on auth requests (verified via stubbed siteverify)
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any, init?: any) => {
      const urlStr = String(input);
      if (
        init?.method === "POST" &&
        typeof init?.body === "string" &&
        /\/api\/(auth\/(register|login|send-email-verification|forgot-password)|admin\/auth\/login)/.test(urlStr)
      ) {
        try {
          const parsed = JSON.parse(init.body);
          if (!("turnstileToken" in parsed)) {
            parsed.turnstileToken = "stub-valid-token";
            init = { ...init, body: JSON.stringify(parsed) };
          }
        } catch {}
      }
      return origFetch(input, init);
    }) as typeof fetch;

    // 1. Register without OTP proof -> 403
    const regNoProof = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mysteryName: "NoProof",
        email: "noproof@example.com",
        password: "StrongPassword123!",
      }),
    });
    assert.equal(regNoProof.status, 403);
    origLog("PASS | Register without OTP proof -> 403");

    // 2. Disposable email blocked on send-otp -> 400
    const dispRes = await fetch(`${base}/api/auth/send-email-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "temp@mailinator.com" }),
    });
    assert.equal(dispRes.status, 400);
    origLog("PASS | Disposable email blocked -> 400");

    // 3. Generic response for already-registered email (does not reveal existence)
    const existOtp = await fetch(`${base}/api/auth/send-email-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "active@example.com" }),
    });
    const existBody: any = await existOtp.json();
    assert.equal(existOtp.status, 200);
    assert.ok(!/already exists/i.test(String(existBody.message)));
    origLog("PASS | Existing email on send-email-verification returns generic 200");

    // 4. Legitimate OTP send (no previewOtp, no log) + attempt lockout on 5th wrong guess
    const lockSend = await fetch(`${base}/api/auth/send-email-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "lockout@example.com" }),
    });
    const lockSendBody: any = await lockSend.json();
    assert.equal(lockSend.status, 200);
    assert.equal(lockSendBody.previewOtp, undefined);
    assert.ok(!/\b\d{6}\b/.test(String(lockSendBody.message)));
    assert.equal(loggedOtpLeak, false);

    let lastVerifyStatus = 0;
    for (let i = 1; i <= 5; i++) {
      const vr = await fetch(`${base}/api/auth/verify-email-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "lockout@example.com", otp: "000000" }),
      });
      lastVerifyStatus = vr.status;
    }
    assert.equal(lastVerifyStatus, 429, "5th failed OTP guess must lock out with 429");
    origLog("PASS | No previewOtp/OTP logs; 5 failed OTP guesses lock out with 429");

    // 5. Legitimate Gmail-alias OTP -> verify -> proof -> register -> replay rejected -> token-confusion rejected
    lastCapturedOtp = null;
    lastCapturedRecipient = null;
    const sendLegit = await fetch(`${base}/api/auth/send-email-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "New.Student+campus@googlemail.com" }),
    });
    assert.equal(sendLegit.status, 200);
    assert.equal(lastCapturedRecipient, "new.student+campus@googlemail.com");
    assert.ok(lastCapturedOtp);

    const verifyLegit = await fetch(`${base}/api/auth/verify-email-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "newstudent@gmail.com", otp: lastCapturedOtp }),
    });
    const verifyJson: any = await verifyLegit.json();
    assert.equal(verifyLegit.status, 200);
    assert.ok(verifyJson.emailVerificationToken);

    // Token-confusion check: proof token must NOT be accepted as a session Bearer token
    assert.throws(() => verifyJwtToken(verifyJson.emailVerificationToken));
    const confuseRes = await fetch(`${base}/api/protected-check`, {
      headers: { Authorization: `Bearer ${verifyJson.emailVerificationToken}` },
    });
    assert.equal(confuseRes.status, 401);
    origLog("PASS | Token confusion rejected (purpose proof cannot authenticate API)");

    const regOk = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mysteryName: "NewStudentAnon",
        email: "new.student+campus@googlemail.com",
        password: "StrongPassword123!",
        emailVerificationToken: verifyJson.emailVerificationToken,
      }),
    });
    const regOkJson: any = await regOk.json();
    assert.equal(regOk.status, 200);
    const decodedUserJwt: any = jwt.decode(regOkJson.accessToken);
    const ttlDays = (decodedUserJwt.exp - decodedUserJwt.iat) / 86400;
    assert.ok(ttlDays > 6.9 && ttlDays < 7.1, "User JWT lifetime must be 7d");

    // Proof replay must fail
    const regReplay = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mysteryName: "ReplayUser",
        email: "new.student+campus@googlemail.com",
        password: "StrongPassword123!",
        emailVerificationToken: verifyJson.emailVerificationToken,
      }),
    });
    assert.equal(regReplay.status, 403);
    origLog("PASS | Legitimate OTP -> register (7d JWT), Gmail alias send-as-typed, replay rejected");

    // 6. Guest auto-creation eliminated & confession endpoints require auth
    const anonConfPost = await fetch(`${base}/api/confession`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "anon", type: "public" }),
    });
    const anonFeed = await fetch(`${base}/api/confession/feed`);
    const anonComments = await fetch(`${base}/api/confession/c1/comments`);
    assert.equal(anonConfPost.status, 401);
    assert.equal(anonFeed.status, 401);
    assert.equal(anonComments.status, 401);
    assert.equal(guestsCreated, 0);
    origLog("PASS | No guest auto-creation; POST /confession, /feed, /comments require JWT (401)");

    // 7. Uniform login errors + inactive check after password proof + admin 12h JWT
    const uRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", password: "wrong" }),
    });
    const wRes = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "active@example.com", password: "wrong" }),
    });
    assert.equal(uRes.status, 401);
    assert.equal(wRes.status, 401);
    assert.equal((await uRes.json()).error, (await wRes.json()).error);

    const inactLogin = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "inactive@example.com", password: activePassword }),
    });
    assert.equal(inactLogin.status, 403);

    const inactToken = jwt.sign(
      { uid: "user-inactive", id: "user-inactive", email: "inactive@example.com", role: "User" },
      JWT_SECRET,
      { expiresIn: "1h" }
    );
    const inactAuth = await fetch(`${base}/api/protected-check`, {
      headers: { Authorization: `Bearer ${inactToken}` },
    });
    assert.equal(inactAuth.status, 403);

    const admLogin = await fetch(`${base}/api/admin/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin-int@example.com", password: adminPassword }),
    });
    const admJson: any = await admLogin.json();
    assert.equal(admLogin.status, 200);
    const decodedAdmJwt: any = jwt.decode(admJson.token);
    const admTtlHours = (decodedAdmJwt.exp - decodedAdmJwt.iat) / 3600;
    assert.ok(admTtlHours > 11.9 && admTtlHours < 12.1, "Admin JWT lifetime must be 12h");
    origLog("PASS | Uniform 401 login, 403 deactivated (login & middleware), 12h admin JWT");

    // 8. OTP-based password reset flow (uniform response, purpose isolation, new password works)
    lastCapturedOtp = null;
    const fUnknown = await fetch(`${base}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "no-account@example.com" }),
    });
    const fKnown = await fetch(`${base}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "active@example.com" }),
    });
    assert.equal(fUnknown.status, 200);
    assert.equal(fKnown.status, 200);
    assert.equal((await fUnknown.json()).message, (await fKnown.json()).message);
    assert.ok(lastCapturedOtp);

    const vr = await fetch(`${base}/api/auth/verify-reset-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "active@example.com", otp: lastCapturedOtp }),
    });
    const vrJson: any = await vr.json();
    assert.equal(vr.status, 200);
    assert.ok(vrJson.passwordResetToken);

    // Proof token rejected as session Bearer
    const resetAsSession = await fetch(`${base}/api/protected-check`, {
      headers: { Authorization: `Bearer ${vrJson.passwordResetToken}` },
    });
    assert.equal(resetAsSession.status, 401);

    const newPass = "BrandNewStrongPassword99!";
    const resetRes = await fetch(`${base}/api/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "active@example.com",
        passwordResetToken: vrJson.passwordResetToken,
        newPassword: newPass,
      }),
    });
    assert.equal(resetRes.status, 200);

    const oldPassLogin = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "active@example.com", password: activePassword }),
    });
    assert.equal(oldPassLogin.status, 401);

    const newPassLogin = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "active@example.com", password: newPass }),
    });
    assert.equal(newPassLogin.status, 200);
    origLog("PASS | Password reset flow (uniform 200, purpose isolation, password updated)");

    // 10. ConsoleEmailSinkProvider: refuses in production, works in dev/test & counts budget
    const { ConsoleEmailSinkProvider } = await import("../src/services/email/emailService");
    const sinkOrigFetch = globalThis.fetch;
    const sinkLines: string[] = [];
    console.log = (...args: any[]) => {
      sinkLines.push(args.map(String).join(" "));
    };
    try {
      const prodSinkProvider = new ConsoleEmailSinkProvider(() => "production");
      const prodRefusal = await prodSinkProvider.send({
        to: "devtest@example.com",
        subject: "482913 is your Finding verification code",
        text: "Your code is 482913",
        html: "<p>Your code is 482913</p>",
      });
      assert.equal(prodRefusal.ok, false);
      assert.equal(prodRefusal.status, 503);
      assert.equal(sinkLines.length, 0, "Sink must not log in production");

      const devSinkProvider = new ConsoleEmailSinkProvider(() => "development");
      let fetchCalled = false;
      globalThis.fetch = (async () => {
        fetchCalled = true;
        throw new Error("Should not call fetch when using console sink");
      }) as any;

      const sinkService = new EmailService([devSinkProvider]);
      const sinkRes = await sinkService.sendOtpEmail({
        to: "devtest@example.com",
        subject: "482913 is your Finding verification code",
        text: "Your code is 482913",
        html: "<p>Your code is 482913</p>",
      });
      assert.equal(sinkRes.ok, true);
      assert.equal(sinkRes.provider, "console");
      assert.equal(fetchCalled, false, "Console sink must never call fetch");
      assert.ok(
        sinkLines.some((l) => l.includes("[DEV EMAIL SINK]") && l.includes("devtest@example.com") && l.includes("482913")),
        "Console sink must print [DEV EMAIL SINK], recipient, and 6-digit code"
      );

      // Verify daily budget cap applies to sink as well (280 soft cap)
      const capTestSvc = new EmailService([devSinkProvider]);
      for (let i = 0; i < 280; i++) {
        const r = await capTestSvc.sendOtpEmail({
          to: "cap@example.com",
          subject: "111222 is your Finding verification code",
          text: "111222",
          html: "<p>111222</p>",
        });
        assert.equal(r.ok, true);
      }
      const overCap = await capTestSvc.sendOtpEmail({
        to: "cap@example.com",
        subject: "111222 is your Finding verification code",
        text: "111222",
        html: "<p>111222</p>",
      });
      assert.equal(overCap.ok, false);
      assert.equal(overCap.budgetExhausted, true);
    } finally {
      globalThis.fetch = sinkOrigFetch;
      console.log = origLog;
    }
    origLog("PASS | EMAIL_SINK console works in dev/test (no fetch, enforces 280/day cap) & refuses in production");
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    (defaultEmailService as any).sendOtpEmail = origSendOtp;
    Object.assign(prisma.user, orig);
    server.close();
    await prisma.$disconnect().catch(() => {});
  }
  console.log("All auth-flow, email-provider, budget, normalization, and OTP checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
