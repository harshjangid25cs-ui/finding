import assert from "node:assert/strict";
import {
  parseUtcTimestamp,
  formatTimeIst,
  formatDateTimeIst,
  formatFullIst,
  formatRelativeIst,
} from "../src/utils/time";

// 1. Fixed UTC -> IST (UTC+5:30): 2026-12-20T10:15:00.000Z === 20 Dec 2026, 3:45 pm IST
const fixedIso = "2026-12-20T10:15:00.000Z";
assert.equal(formatTimeIst(fixedIso), "3:45 pm IST");
assert.equal(formatDateTimeIst(fixedIso), "20 Dec 2026, 3:45 pm IST");
assert.equal(formatFullIst(fixedIso), "20 Dec 2026, 3:45:00 pm IST");
console.log("PASS | Fixed UTC ISO renders as 3:45 pm IST (20 Dec 2026, 3:45 pm IST)");

// 2. Timezone-less ISO string treated safely as UTC (never local device time)
assert.equal(formatDateTimeIst("2026-12-20T10:15:00"), "20 Dec 2026, 3:45 pm IST");
assert.equal(formatDateTimeIst("2026-12-20 10:15:00"), "20 Dec 2026, 3:45 pm IST");
console.log("PASS | Timezone-less ISO strings parsed safely as UTC");

// 3. Midnight & IST day boundary crossing:
// 2026-12-19T18:30:00.000Z === 2026-12-20 12:00 am IST (already Dec 20 in IST!)
assert.equal(formatDateTimeIst("2026-12-19T18:30:00.000Z"), "20 Dec 2026, 12:00 am IST");
// 2026-12-19T18:29:00.000Z === 2026-12-19 11:59 pm IST (still Dec 19 in IST!)
assert.equal(formatDateTimeIst("2026-12-19T18:29:00.000Z"), "19 Dec 2026, 11:59 pm IST");
console.log("PASS | IST midnight & day boundary crossing verified");

// 4. Relative timestamps + future/clock-skew clamping
const nowMs = Date.parse("2026-12-20T10:15:00.000Z"); // 3:45 pm IST
assert.equal(formatRelativeIst("2026-12-20T10:25:00.000Z", nowMs), "just now", "Future timestamp must clamp to just now");
assert.equal(formatRelativeIst("2026-12-20T10:14:30.000Z", nowMs), "just now");
assert.equal(formatRelativeIst("2026-12-20T10:10:00.000Z", nowMs), "5 min ago");
assert.equal(formatRelativeIst("2026-12-20T08:15:00.000Z", nowMs), "2 hours ago");
assert.equal(formatRelativeIst("2026-12-20T09:15:00.000Z", nowMs), "1 hour ago");
// 2026-12-19T18:00:00.000Z === 19 Dec 2026, 11:30 pm IST ("yesterday" relative to 20 Dec IST)
assert.equal(formatRelativeIst("2026-12-19T18:00:00.000Z", nowMs), "yesterday");
// Older than yesterday -> absolute IST date + 12-hour time
assert.equal(formatRelativeIst("2026-12-17T10:15:00.000Z", nowMs), "17 Dec 2026, 3:45 pm IST");
console.log("PASS | Relative IST times clamp future inputs and handle yesterday/older boundaries");

// 5. Invalid inputs return empty string / null without throwing
assert.equal(parseUtcTimestamp("not-a-date"), null);
assert.equal(formatRelativeIst(""), "");
console.log("PASS | Invalid/empty timestamps handled safely");

console.log("All IST time formatting tests passed.");
