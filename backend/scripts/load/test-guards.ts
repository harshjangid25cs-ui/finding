import assert from "node:assert/strict";
import {
  assertLoadTestEnv,
  assertLoadTargetAllowed,
  assertNoRealUsersPresent,
  REQUIRED_CONFIRM_VALUE,
} from "./guard";

async function main() {
  const baseEnv = {
    loadtestConfirm: REQUIRED_CONFIRM_VALUE,
    nodeEnv: "development",
    allowedDbHosts: "127.0.0.1,staging-db.example.com",
    databaseUrl: "postgresql://user:pass@127.0.0.1:5432/finding_dev",
  };

  // 1. Missing or wrong LOADTEST_CONFIRM must fail
  assert.throws(() => assertLoadTestEnv({ ...baseEnv, loadtestConfirm: undefined }));
  assert.throws(() => assertLoadTestEnv({ ...baseEnv, loadtestConfirm: "YES" }));
  console.log("PASS | Rejects missing/invalid LOADTEST_CONFIRM");

  // 2. NODE_ENV=production rejected unless LOADTEST_ALLOW_STAGING_PROD_ENV=true
  assert.throws(() => assertLoadTestEnv({ ...baseEnv, nodeEnv: "production" }));
  assert.doesNotThrow(() =>
    assertLoadTestEnv({ ...baseEnv, nodeEnv: "production", allowStagingProdEnv: "true" })
  );
  console.log("PASS | Rejects NODE_ENV=production without explicit staging override");

  // 3. Empty allowlist or disallowed host rejected (and DATABASE_URL never echoed)
  assert.throws(() => assertLoadTestEnv({ ...baseEnv, allowedDbHosts: "" }));
  let hostErr = "";
  try {
    assertLoadTestEnv({
      ...baseEnv,
      databaseUrl: "postgresql://secretuser:secretpass@prod-db.example.com:5432/app",
    });
  } catch (err: any) {
    hostErr = String(err?.message || "");
  }
  assert.ok(hostErr.includes("prod-db.example.com"));
  assert.ok(!hostErr.includes("secretpass"), "Error must never leak DB password");
  console.log("PASS | Rejects unlisted DB host without leaking credentials");

  // 4. Valid local host passes
  assert.equal(assertLoadTestEnv(baseEnv).dbHost, "127.0.0.1");
  console.log("PASS | Accepts allowlisted local DB host");

  // 5. Real-user presence guard (Adjustment B)
  await assert.rejects(() => assertNoRealUsersPresent(async () => 3, undefined));
  await assert.rejects(() => assertNoRealUsersPresent(async () => 1, "true"));
  assert.equal(await assertNoRealUsersPresent(async () => 0, undefined), 0);
  assert.equal(await assertNoRealUsersPresent(async () => 3, "YES"), 3);
  console.log("PASS | Refuses DB with non-@loadtest.invalid users unless LOADTEST_ALLOW_REAL_USERS=YES");

  // 6. Target host guard for HTTP/WS runners
  assert.throws(() => assertLoadTargetAllowed("https://prod.example.com/api", REQUIRED_CONFIRM_VALUE));
  assert.throws(() => assertLoadTargetAllowed("http://127.0.0.1:5000/api", undefined));
  assert.equal(
    assertLoadTargetAllowed("http://127.0.0.1:5000/api", REQUIRED_CONFIRM_VALUE).targetHost,
    "127.0.0.1"
  );
  assert.equal(
    assertLoadTargetAllowed(
      "https://staging.example.com/api",
      REQUIRED_CONFIRM_VALUE,
      "staging.example.com"
    ).targetHost,
    "staging.example.com"
  );
  console.log("PASS | HTTP/WS target host guard enforces allowlist and confirmation");

  console.log("All load-test guard tests passed.");
}

main().catch((err) => {
  console.error("FAIL:", err?.message || err);
  process.exit(1);
});
