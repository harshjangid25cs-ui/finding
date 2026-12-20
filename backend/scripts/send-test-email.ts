/**
 * Manual smoke test script for verifying HTTPS email delivery (Brevo / Mailjet).
 *
 * Usage:
 *   cd backend
 *   npx tsx scripts/send-test-email.ts recipient@example.com
 *
 * Reads credentials solely via src/config/env.ts.
 * Prints only the provider name and HTTP status (never API keys, recipient, or code).
 */
import crypto from "node:crypto";
import { defaultEmailService } from "../src/services/email/emailService";
import { buildOtpEmail } from "../src/services/otpService";
import { normalizeEmailForDelivery, isValidEmailFormat } from "../src/utils/email";

async function main() {
  const recipient = normalizeEmailForDelivery(process.argv[2]);
  if (!recipient || !isValidEmailFormat(recipient)) {
    console.error("Usage: npx tsx scripts/send-test-email.ts <recipient-email>");
    process.exit(1);
  }

  if (!defaultEmailService.hasProviders()) {
    console.error("No email provider configured (set BREVO_API_KEY or MAILJET_API_KEY/MAILJET_API_SECRET and EMAIL_FROM).");
    process.exit(1);
  }

  const sampleCode = crypto.randomInt(100000, 1000000).toString();
  const payload = buildOtpEmail(sampleCode, "email_verified");
  const result = await defaultEmailService.sendEmail({
    to: recipient,
    ...payload,
  });

  console.log(`provider=${result.provider} status=${result.status}`);
  if (!result.ok) {
    process.exit(1);
  }
}

main().catch(() => {
  console.error("send-test-email failed.");
  process.exit(1);
});
