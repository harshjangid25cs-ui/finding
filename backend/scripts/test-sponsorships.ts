/**
 * Prompt 6 QA & Security Suite for Sponsorships & Ready-to-Meet:
 * 1. RBAC: User & regular Admin get 403 on /api/admin/sponsors/*; Super Admin succeeds + writes AuditLog.
 * 2. Zod validation: rejects javascript:alert(1), http://, invalid hex colors, invalid feedInterval/maxClaims with 400.
 * 3. Concurrency cap: maxClaims = 2 with 5 concurrent claims -> exactly 2 succeed, 3 get couponExhausted: true,
 *    claimedCount === 2, subsequent GET /api/sponsors/active omits couponCode while keeping sponsor info.
 * 4. Ready-to-Meet: outsider -> 403, frozen -> 403, participant toggle updates only caller's flag.
 */
import crypto from "node:crypto";

process.env.NODE_ENV = "test";
process.env.EMAIL_SINK = "";
process.env.TURNSTILE_SECRET_KEY = "";
process.env.DATABASE_URL = "postgresql://stub:stub@127.0.0.1:5432/stub";
process.env.DIRECT_URL = process.env.DATABASE_URL;
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");
process.env.ADMIN_SEED_EMAIL = "seed-admin@test.invalid";
process.env.ADMIN_SEED_PASSWORD = crypto.randomBytes(18).toString("base64url");
process.env.FRONTEND_ORIGINS = "http://localhost:5173";

import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";

async function main() {
  const { prisma } = await import("../src/prisma");
  const { JWT_SECRET } = await import("../src/middleware/auth");
  const { adminRouter } = await import("../src/routes/admin.routes");
  const { sponsorRouter } = await import("../src/routes/sponsor.routes");
  const { chatRoomRouter } = await import("../src/routes/chatroom.routes");
  const { invalidateAuthUser } = await import("../src/services/authUserCache");

  const users: Record<string, any> = {
    "u-super": {
      id: "u-super",
      isActive: true,
      role: "Super Admin",
      email: "super@test.invalid",
      anonymousUsername: "Super",
      tokenVersion: 0,
      isVerifiedBadge: true,
    },
    "u-unverified": {
      id: "u-unverified",
      isActive: true,
      role: "User",
      email: "unver@test.invalid",
      anonymousUsername: "Unver",
      tokenVersion: 0,
      isVerifiedBadge: false,
    },
    "u-mod": {
      id: "u-mod",
      isActive: true,
      role: "Admin",
      email: "mod@test.invalid",
      anonymousUsername: "Mod",
      tokenVersion: 0,
      isVerifiedBadge: true,
    },
  };
  for (let i = 1; i <= 6; i++) {
    users[`u-${i}`] = {
      id: `u-${i}`,
      isActive: true,
      role: "User",
      email: `u${i}@test.invalid`,
      anonymousUsername: `Anon${i}`,
      tokenVersion: 0,
      isVerifiedBadge: true,
    };
  }
  Object.keys(users).forEach(invalidateAuthUser);

  const campaigns = new Map<string, any>();
  const claims = new Map<string, any>(); // `${campaignId}:${userId}`
  const auditLogs: any[] = [];
  const rooms = new Map<string, any>([
    [
      "room-active",
      {
        id: "room-active",
        user1Id: "u-1",
        user2Id: "u-2",
        isActive: true,
        user1ReadyToMeet: false,
        user2ReadyToMeet: false,
        readyMatchedAt: null,
      },
    ],
    [
      "room-frozen",
      {
        id: "room-frozen",
        user1Id: "u-1",
        user2Id: "u-2",
        isActive: false,
        user1ReadyToMeet: false,
        user2ReadyToMeet: false,
        readyMatchedAt: null,
      },
    ],
  ]);

  const orig = {
    userFindUnique: prisma.user.findUnique,
    transaction: prisma.$transaction,
    auditCreate: prisma.auditLog.create,
    scFindMany: prisma.sponsorCampaign.findMany,
    scFindUnique: prisma.sponsorCampaign.findUnique,
    scCreate: prisma.sponsorCampaign.create,
    scUpdate: prisma.sponsorCampaign.update,
    scUpdateMany: prisma.sponsorCampaign.updateMany,
    scDelete: prisma.sponsorCampaign.delete,
    claimFindMany: prisma.sponsorClaim.findMany,
    claimFindUnique: prisma.sponsorClaim.findUnique,
    claimCreate: prisma.sponsorClaim.create,
    claimDeleteMany: prisma.sponsorClaim.deleteMany,
    roomFindUnique: prisma.chatRoom.findUnique,
    roomUpdate: prisma.chatRoom.update,
  };

  (prisma.user as any).findUnique = async ({ where }: any) => users[where?.id] ?? null;
  (prisma.auditLog as any).create = async ({ data }: any) => {
    const row = { id: `audit-${auditLogs.length + 1}`, ...data, timestamp: new Date() };
    auditLogs.push(row);
    return row;
  };

  const countClaimsFor = (campaignId: string) =>
    Array.from(claims.values()).filter((c) => c.campaignId === campaignId).length;

  (prisma.sponsorCampaign as any).findMany = async () =>
    Array.from(campaigns.values()).map((c) => ({
      ...c,
      _count: { claims: countClaimsFor(c.id) },
    }));
  (prisma.sponsorCampaign as any).findUnique = async ({ where }: any) => {
    const c = campaigns.get(where?.id);
    if (!c) return null;
    return { ...c, _count: { claims: countClaimsFor(c.id) } };
  };
  (prisma.sponsorCampaign as any).create = async ({ data }: any) => {
    const id = `camp-${campaigns.size + 1}`;
    const row = {
      id,
      ...data,
      claimedCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    campaigns.set(id, row);
    return { ...row, _count: { claims: 0 } };
  };
  (prisma.sponsorCampaign as any).update = async ({ where, data }: any) => {
    const existing = campaigns.get(where?.id);
    if (!existing) throw new Error("Not found");
    const next = { ...existing, ...data, updatedAt: new Date() };
    if (data?.claimedCount?.increment) {
      next.claimedCount = existing.claimedCount + data.claimedCount.increment;
    }
    campaigns.set(existing.id, next);
    return { ...next, _count: { claims: countClaimsFor(next.id) } };
  };
  (prisma.sponsorCampaign as any).updateMany = async ({ where, data }: any) => {
    const existing = campaigns.get(where?.id);
    if (!existing || !existing.isActive) return { count: 0 };
    const lt = where?.claimedCount?.lt;
    if (typeof lt === "number" && !(existing.claimedCount < lt)) {
      return { count: 0 };
    }
    const next = { ...existing, updatedAt: new Date() };
    if (data?.claimedCount?.increment) {
      next.claimedCount = existing.claimedCount + data.claimedCount.increment;
    }
    campaigns.set(existing.id, next);
    return { count: 1 };
  };
  (prisma.sponsorCampaign as any).delete = async ({ where }: any) => {
    const existing = campaigns.get(where?.id);
    campaigns.delete(where?.id);
    return existing;
  };
  (prisma.sponsorClaim as any).findMany = async ({ where }: any) =>
    Array.from(claims.values()).filter(
      (cl) =>
        cl.userId === where?.userId &&
        (!where?.campaignId?.in || where.campaignId.in.includes(cl.campaignId))
    );
  (prisma.sponsorClaim as any).findUnique = async ({ where }: any) => {
    const key = `${where?.campaignId_userId?.campaignId}:${where?.campaignId_userId?.userId}`;
    return claims.get(key) ?? null;
  };
  (prisma.sponsorClaim as any).create = async ({ data }: any) => {
    const key = `${data.campaignId}:${data.userId}`;
    if (claims.has(key)) {
      const err: any = new Error("Unique violation");
      err.code = "P2002";
      throw err;
    }
    const row = { id: `claim-${claims.size + 1}`, ...data, claimedAt: new Date() };
    claims.set(key, row);
    return row;
  };
  (prisma.sponsorClaim as any).deleteMany = async ({ where }: any) => {
    for (const [k, v] of claims.entries()) {
      if (v.campaignId === where?.campaignId) claims.delete(k);
    }
    return { count: 1 };
  };

  // Serialize $transaction calls to mirror Postgres row-level atomic lock on SponsorCampaign
  let txChain = Promise.resolve();
  (prisma as any).$transaction = async (fn: any) => {
    const run = txChain.then(() =>
      fn({
        sponsorCampaign: prisma.sponsorCampaign,
        sponsorClaim: prisma.sponsorClaim,
        chatRoom: prisma.chatRoom,
      })
    );
    txChain = run.catch(() => {});
    return run;
  };

  (prisma.chatRoom as any).findUnique = async ({ where }: any) => rooms.get(where?.id) ?? null;
  (prisma.chatRoom as any).update = async ({ where, data }: any) => {
    const r = rooms.get(where?.id);
    const next = { ...r, ...data };
    rooms.set(r.id, next);
    return next;
  };

  const sign = (uid: string) =>
    jwt.sign({ uid, role: users[uid].role, tv: 0 }, JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: "1h",
    });

  const app = express();
  app.use(express.json({ limit: "100kb" }));
  app.use("/api/admin", adminRouter);
  app.use("/api/sponsors", sponsorRouter);
  app.use("/api/chatroom", chatRoomRouter);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const base = `http://127.0.0.1:${port}/api`;

  try {
    // 1. RBAC: Student & regular Admin get 403 on all /api/admin/sponsors/*
    for (const uid of ["u-1", "u-mod"]) {
      const h = { Authorization: `Bearer ${sign(uid)}`, "Content-Type": "application/json" };
      assert.equal((await fetch(`${base}/admin/sponsors`, { headers: h })).status, 403);
      assert.equal(
        (await fetch(`${base}/admin/sponsors`, { method: "POST", headers: h, body: "{}" })).status,
        403
      );
      assert.equal(
        (await fetch(`${base}/admin/sponsors/x`, { method: "PATCH", headers: h, body: "{}" })).status,
        403
      );
      assert.equal(
        (await fetch(`${base}/admin/sponsors/x`, { method: "DELETE", headers: h })).status,
        403
      );
      assert.equal(
        (await fetch(`${base}/admin/sponsors/x/reset-claims`, { method: "POST", headers: h })).status,
        403
      );
    }

    const superH = {
      Authorization: `Bearer ${sign("u-super")}`,
      "Content-Type": "application/json",
    };

    // 2. Zod rejects javascript:alert(1), http://, invalid hex colors, out-of-range feedInterval
    const validBase = {
      sponsorName: "Chai Tapri",
      bannerMessage: "20% off for matches",
      popupTitle: "You Matched! Plan Your First Chai",
      offerDescription: "Show this screen for 20% off",
      bgColor: "#FFF8F0",
      textColor: "#2B1E1A",
      accentColor: "#6B3E2E",
      couponCode: "CHAI20",
      maxClaims: 2,
      directionsUrl: "https://maps.google.com/?q=chai",
      websiteUrl: "https://chai.example.com",
      showDirections: true,
      showWebsite: true,
      feedInterval: 3,
    };

    for (const badPatch of [
      { directionsUrl: "javascript:alert(1)" },
      { websiteUrl: "http://insecure.example.com" },
      { bgColor: "#FFF" },
      { accentColor: "red" },
      { feedInterval: 0 },
      { feedInterval: 21 },
      { maxClaims: -5 },
      { startsAt: "2026-12-25T12:00:00.000Z", endsAt: "2026-12-25T10:00:00.000Z" },
      { startsAt: "2026-12-25T12:00:00.000Z", endsAt: "2026-12-25T12:00:00.000Z" },
    ]) {
      const r = await fetch(`${base}/admin/sponsors`, {
        method: "POST",
        headers: superH,
        body: JSON.stringify({ ...validBase, ...badPatch }),
      });
      assert.equal(r.status, 400, `Expected 400 for ${JSON.stringify(badPatch)}`);
    }

    // 3. Super Admin creates campaign -> 201 + AuditLog
    const createRes = await fetch(`${base}/admin/sponsors`, {
      method: "POST",
      headers: superH,
      body: JSON.stringify(validBase),
    });
    assert.equal(createRes.status, 201);
    const { campaign } = await createRes.json();
    assert.equal(campaign.maxClaims, 2);
    assert.equal(auditLogs.some((a) => a.action === "sponsor_created"), true);

    // 3b. Unverified student can preview GET /sponsors/active (200, couponCode null, hasCoupon true)
    // but gets 403 VERIFICATION_REQUIRED on POST /sponsors/:id/claim
    const unverActive = await fetch(`${base}/sponsors/active`, {
      headers: { Authorization: `Bearer ${sign("u-unverified")}` },
    });
    assert.equal(unverActive.status, 200);
    const unverActiveBody = await unverActive.json();
    assert.equal(unverActiveBody.readyToMeet[0].hasCoupon, true);
    assert.equal(unverActiveBody.readyToMeet[0].couponCode, null);

    const unverClaim = await fetch(`${base}/sponsors/${campaign.id}/claim`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sign("u-unverified")}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(unverClaim.status, 403);
    assert.equal((await unverClaim.json()).code, "VERIFICATION_REQUIRED");

    // 3c. Invalid/unowned chatRoomId on claim returns 403 (never 500)
    const badRoomClaim = await fetch(`${base}/sponsors/${campaign.id}/claim`, {
      method: "POST",
      headers: { Authorization: `Bearer ${sign("u-3")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ chatRoomId: "room-frozen" }),
    });
    assert.equal(badRoomClaim.status, 403);

    // 4. Coupon cap concurrency test: maxClaims = 2 with 5 concurrent claims from u-1..u-5
    const claimResponses = await Promise.all(
      ["u-1", "u-2", "u-3", "u-4", "u-5"].map((uid) =>
        fetch(`${base}/sponsors/${campaign.id}/claim`, {
          method: "POST",
          headers: { Authorization: `Bearer ${sign(uid)}`, "Content-Type": "application/json" },
          body: JSON.stringify({}),
        }).then((r) => r.json())
      )
    );
    const succeeded = claimResponses.filter((r) => r.claimed === true);
    const exhausted = claimResponses.filter((r) => r.couponExhausted === true && r.claimed === false);
    assert.equal(succeeded.length, 2, "Exactly 2 concurrent claims must succeed");
    assert.equal(exhausted.length, 3, "Remaining 3 must receive couponExhausted: true");
    assert.equal(campaigns.get(campaign.id).claimedCount, 2);

    // 5. Subsequent GET /api/sponsors/active for u-6 omits couponCode while keeping sponsor info
    const activeU6Res = await fetch(`${base}/sponsors/active`, {
      headers: { Authorization: `Bearer ${sign("u-6")}` },
    });
    assert.equal(activeU6Res.status, 200);
    const activeU6 = await activeU6Res.json();
    assert.equal(activeU6.readyToMeet[0].couponCode, null);
    assert.equal(activeU6.readyToMeet[0].couponExhausted, true);
    assert.equal(activeU6.readyToMeet[0].sponsorName, "Chai Tapri");
    assert.equal(activeU6.readyToMeet[0].directionsUrl, "https://maps.google.com/?q=chai");
    assert.equal(activeU6.readyToMeet[0].websiteUrl, "https://chai.example.com/");

    // 6. Ready-to-Meet RBAC & mutual match
    // Outsider u-3 gets 403
    const rOutsider = await fetch(`${base}/chatroom/room-active/ready-to-meet`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${sign("u-3")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ready: true }),
    });
    assert.equal(rOutsider.status, 403);

    // Frozen room gets 403
    const rFrozen = await fetch(`${base}/chatroom/room-frozen/ready-to-meet`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${sign("u-1")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ready: true }),
    });
    assert.equal(rFrozen.status, 403);

    // u-1 toggles ON -> myReadyToMeet: true, partnerReadyToMeet: false, isMutualReady: false
    const rU1 = await fetch(`${base}/chatroom/room-active/ready-to-meet`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${sign("u-1")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ready: true }),
    });
    assert.equal(rU1.status, 200);
    const jU1 = await rU1.json();
    assert.equal(jU1.myReadyToMeet, true);
    assert.equal(jU1.partnerReadyToMeet, false);
    assert.equal(jU1.isMutualReady, false);
    assert.equal(jU1.justMatched, false);

    // u-2 toggles ON -> mutual! justMatched: true + sponsor included
    const rU2 = await fetch(`${base}/chatroom/room-active/ready-to-meet`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${sign("u-2")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ready: true }),
    });
    assert.equal(rU2.status, 200);
    const jU2 = await rU2.json();
    assert.equal(jU2.isMutualReady, true);
    assert.equal(jU2.justMatched, true);
    assert.equal(jU2.sponsor?.sponsorName, "Chai Tapri");

    // Toggling off and back on does NOT re-trigger justMatched (no duplicate popup spam)
    const rU2Off = await fetch(`${base}/chatroom/room-active/ready-to-meet`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${sign("u-2")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ready: false }),
    });
    assert.equal(rU2Off.status, 200);
    const rU2BackOn = await fetch(`${base}/chatroom/room-active/ready-to-meet`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${sign("u-2")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ready: true }),
    });
    assert.equal(rU2BackOn.status, 200);
    const jU2BackOn = await rU2BackOn.json();
    assert.equal(jU2BackOn.isMutualReady, true);
    assert.equal(jU2BackOn.justMatched, false, "readyMatchedAt already set -> no duplicate popup");

    console.log("PASS: Sponsorships RBAC, Zod, verified claim gate, concurrency cap, and Ready-to-Meet (8/8)");
  } finally {
    (prisma.user as any).findUnique = orig.userFindUnique;
    (prisma as any).$transaction = orig.transaction;
    (prisma.auditLog as any).create = orig.auditCreate;
    (prisma.sponsorCampaign as any).findMany = orig.scFindMany;
    (prisma.sponsorCampaign as any).findUnique = orig.scFindUnique;
    (prisma.sponsorCampaign as any).create = orig.scCreate;
    (prisma.sponsorCampaign as any).update = orig.scUpdate;
    (prisma.sponsorCampaign as any).updateMany = orig.scUpdateMany;
    (prisma.sponsorCampaign as any).delete = orig.scDelete;
    (prisma.sponsorClaim as any).findMany = orig.claimFindMany;
    (prisma.sponsorClaim as any).findUnique = orig.claimFindUnique;
    (prisma.sponsorClaim as any).create = orig.claimCreate;
    (prisma.sponsorClaim as any).deleteMany = orig.claimDeleteMany;
    (prisma.chatRoom as any).findUnique = orig.roomFindUnique;
    (prisma.chatRoom as any).update = orig.roomUpdate;
    server.close();
  }
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
