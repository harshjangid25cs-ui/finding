export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailSendResult {
  ok: boolean;
  provider: string;
  status: number;
  messageId?: string;
  retryable: boolean;
  quotaExceeded: boolean;
}

export interface EmailProvider {
  readonly name: string;
  readonly dailySoftCap: number;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

const REQUEST_TIMEOUT_MS = 8000;

function isQuotaError(status: number, bodyText: string): boolean {
  if (status === 429) return true;
  if (status >= 400 && /quota|credit|limit reached|too many requests/i.test(bodyText)) {
    return true;
  }
  return false;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export class BrevoProvider implements EmailProvider {
  readonly name = "brevo";
  readonly dailySoftCap = 280;

  constructor(
    private readonly apiKey: string,
    private readonly fromEmail: string,
    private readonly fromName: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    try {
      const res = await this.fetchImpl("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-key": this.apiKey,
        },
        body: JSON.stringify({
          sender: { email: this.fromEmail, name: this.fromName },
          to: [{ email: message.to }],
          subject: message.subject,
          textContent: message.text,
          htmlContent: message.html,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      const bodyText = await res.text().catch(() => "");
      let messageId: string | undefined;
      try {
        const parsed = JSON.parse(bodyText);
        if (parsed && typeof parsed.messageId === "string") {
          messageId = parsed.messageId;
        }
      } catch {}

      const quotaExceeded = !res.ok && isQuotaError(res.status, bodyText);
      const retryable = !res.ok && (isRetryableStatus(res.status) || quotaExceeded);

      return {
        ok: res.ok,
        provider: this.name,
        status: res.status,
        messageId,
        retryable,
        quotaExceeded,
      };
    } catch {
      return {
        ok: false,
        provider: this.name,
        status: 0,
        retryable: true,
        quotaExceeded: false,
      };
    }
  }
}

export class MailjetProvider implements EmailProvider {
  readonly name = "mailjet";
  readonly dailySoftCap = 180;
  private readonly authHeader: string;

  constructor(
    apiKey: string,
    apiSecret: string,
    private readonly fromEmail: string,
    private readonly fromName: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.authHeader = "Basic " + Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    try {
      const res = await this.fetchImpl("https://api.mailjet.com/v3.1/send", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: this.authHeader,
        },
        body: JSON.stringify({
          Messages: [
            {
              From: { Email: this.fromEmail, Name: this.fromName },
              To: [{ Email: message.to }],
              Subject: message.subject,
              TextPart: message.text,
              HTMLPart: message.html,
            },
          ],
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      const bodyText = await res.text().catch(() => "");
      let messageId: string | undefined;
      try {
        const parsed = JSON.parse(bodyText);
        const rawId = parsed?.Messages?.[0]?.To?.[0]?.MessageID;
        if (rawId !== undefined && rawId !== null) {
          messageId = String(rawId);
        }
      } catch {}

      const quotaExceeded = !res.ok && isQuotaError(res.status, bodyText);
      const retryable = !res.ok && (isRetryableStatus(res.status) || quotaExceeded);

      return {
        ok: res.ok,
        provider: this.name,
        status: res.status,
        messageId,
        retryable,
        quotaExceeded,
      };
    } catch {
      return {
        ok: false,
        provider: this.name,
        status: 0,
        retryable: true,
        quotaExceeded: false,
      };
    }
  }
}
