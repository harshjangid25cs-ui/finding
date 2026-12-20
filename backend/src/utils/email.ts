const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const DISPOSABLE_DOMAINS = new Set<string>([
  "10minutemail.com",
  "10minutemail.net",
  "burnermail.io",
  "dispostable.com",
  "emailondeck.com",
  "fakeinbox.com",
  "getairmail.com",
  "getnada.com",
  "guerrillamail.com",
  "guerrillamail.de",
  "guerrillamail.net",
  "guerrillamail.org",
  "maildrop.cc",
  "mailinator.com",
  "mailnesia.com",
  "mintemail.com",
  "mohmal.com",
  "sharklasers.com",
  "spamgourmet.com",
  "temp-mail.org",
  "tempail.com",
  "tempmail.com",
  "tempmail.net",
  "throwawaymail.com",
  "trashmail.com",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
]);

export function normalizeEmailForDelivery(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

export function isValidEmailFormat(email: string): boolean {
  return EMAIL_FORMAT_REGEX.test(email);
}

/**
 * Canonicalizes an email address for uniqueness and OTP-keying:
 * - Lowercases and trims.
 * - For gmail.com / googlemail.com, maps domain to gmail.com, strips "+tag",
 *   and removes dots from the local part.
 *
 * Always send outbound mail to `normalizeEmailForDelivery(raw)` (the address as typed).
 */
export function normalizeEmailForUniqueness(raw: unknown): string {
  const delivery = normalizeEmailForDelivery(raw);
  const atIndex = delivery.lastIndexOf("@");
  if (atIndex <= 0) return delivery;

  let local = delivery.slice(0, atIndex);
  let domain = delivery.slice(atIndex + 1);

  if (domain === "gmail.com" || domain === "googlemail.com") {
    const plusIndex = local.indexOf("+");
    if (plusIndex !== -1) {
      local = local.slice(0, plusIndex);
    }
    local = local.replace(/\./g, "");
    domain = "gmail.com";
  }

  return `${local}@${domain}`;
}

export function isDisposableEmailDomain(raw: unknown): boolean {
  const delivery = normalizeEmailForDelivery(raw);
  const atIndex = delivery.lastIndexOf("@");
  if (atIndex <= 0) return false;
  const domain = delivery.slice(atIndex + 1);

  if (DISPOSABLE_DOMAINS.has(domain)) return true;

  const parts = domain.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const parent = parts.slice(i).join(".");
    if (DISPOSABLE_DOMAINS.has(parent)) return true;
  }
  return false;
}

export async function findUserByCanonicalEmail<T = any>(
  prismaClient: any,
  rawEmail: string,
  select: Record<string, any>
): Promise<T | null> {
  const delivery = normalizeEmailForDelivery(rawEmail);
  const canonical = normalizeEmailForUniqueness(rawEmail);
  if (!delivery || !canonical) return null;

  const exact = await prismaClient.user.findFirst({
    where: {
      OR: [
        { email: delivery },
        { email: { equals: delivery, mode: "insensitive" } },
      ],
    },
    select,
  });
  if (exact) return exact;

  // Gmail / googlemail alias matching (dots and +tag ignored)
  if (canonical.endsWith("@gmail.com")) {
    const candidates = await prismaClient.user.findMany({
      where: {
        OR: [
          { email: { endsWith: "@gmail.com", mode: "insensitive" } },
          { email: { endsWith: "@googlemail.com", mode: "insensitive" } },
        ],
      },
      select: {
        ...select,
        email: true,
      },
    });
    for (const candidate of candidates) {
      if (normalizeEmailForUniqueness(candidate.email) === canonical) {
        return candidate;
      }
    }
  }

  return null;
}
