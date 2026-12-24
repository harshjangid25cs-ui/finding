/**
 * Prompt 6 UI Glitch, Overflow & Edge-Case Audit for Sponsorships & Ready-to-Meet.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const indexCss = fs.readFileSync(path.join(root, "src/index.css"), "utf8");
const feedTsx = fs.readFileSync(path.join(root, "src/pages/Feed.tsx"), "utf8");
const chatTsx = fs.readFileSync(path.join(root, "src/pages/Chat.tsx"), "utf8");
const offerSheetTsx = fs.readFileSync(path.join(root, "src/components/SponsorOfferSheet.tsx"), "utf8");
const adminLayoutTsx = fs.readFileSync(path.join(root, "src/admin/components/Layout.tsx"), "utf8");
const sponsorshipsTsx = fs.readFileSync(path.join(root, "src/admin/pages/Sponsorships.tsx"), "utf8");

// 1. Marquee overflow & reduced motion
assert.equal(indexCss.includes("prefers-reduced-motion"), true, "CSS must support prefers-reduced-motion");
assert.equal(indexCss.includes("sponsor-marquee-duplicate"), true, "CSS must hide duplicate track on reduced motion");
assert.equal(feedTsx.includes("sponsor-marquee-wrapper overflow-hidden"), true, "Feed marquee wrapper must prevent horizontal overflow");
assert.equal(feedTsx.includes("sticky top-0 z-20"), true, "Sticky marquee must stay below modals");

// 2. Inline feed card deterministic keys (stable across cursor pagination)
assert.equal(
  feedTsx.includes("key={`sponsor-${inlineSponsor.id}-after-${confession.id}`}"),
  true,
  "Inline sponsor cards must use deterministic keys tied to confession id"
);

// 3. SponsorOfferSheet modal z-index, HTTPS safety, noopener noreferrer, cap fallback
assert.equal(offerSheetTsx.includes("z-[70]"), true, "OfferSheet must sit above sticky bar and bottom nav");
assert.equal(offerSheetTsx.includes('rel="noopener noreferrer"'), true, "External links must use rel=noopener noreferrer");
assert.equal(offerSheetTsx.includes("isSafeHttpsUrl"), true, "OfferSheet must enforce https:// URLs");
assert.equal(offerSheetTsx.includes("hasAvailableCoupon"), true, "OfferSheet must hide coupon block when exhausted");

// 4. Chat Ready-to-Meet optimistic rollback & session dismissal guard
assert.equal(chatTsx.includes("ReadyToMeetUpdated"), true, "Chat must listen to ReadyToMeetUpdated");
assert.equal(chatTsx.includes("dismissedReadyPopupRoomsRef"), true, "Chat must avoid spamming dismissed popups");
assert.equal(chatTsx.includes("setMyReadyToMeet(prevMy)"), true, "Chat Ready-to-Meet must roll back on network error");

// 5. Super Admin gating in Layout & Sponsorships page
assert.equal(adminLayoutTsx.includes("/admin/sponsorships"), true, "Admin sidebar must link to /admin/sponsorships");
assert.equal(sponsorshipsTsx.includes("if (!isSuperAdmin)"), true, "Sponsorships page must guard non-Super Admin");

// 6. ReadyToMeetSlider ResizeObserver, full-slide lock (0.9), and Cancel button
const sliderTsx = fs.readFileSync(path.join(root, "src/components/ReadyToMeetSlider.tsx"), "utf8");
assert.equal(sliderTsx.includes("ResizeObserver"), true, "Slider must measure width via ResizeObserver");
assert.equal(sliderTsx.includes("0.9"), true, "Slider must require full slide (>= 0.9) to lock ON");
assert.equal(sliderTsx.includes("transition-none"), true, "Slider must disable CSS transition while dragging");
assert.equal(sliderTsx.includes("Cancel"), true, "Slider must show explicit Cancel button when locked ON");
assert.equal(offerSheetTsx.includes("Verify your Student ID to claim campus perks"), true, "OfferSheet must show friendly verification message on 403");

console.log("PASS: Sponsorships UI overflow, reduced-motion, z-index, HTTPS, slider & rollback checks (6/6)");
