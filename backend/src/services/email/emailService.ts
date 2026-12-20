import { env } from "../../config/env";
import {
  BrevoProvider,
  EmailMessage,
  EmailProvider,
  EmailSendResult,
  MailjetProvider,
} from "./providers";

const CIRCUIT_BREAKER_THRESHOLD = 3;
const CIRCUIT_BREAKER_COOLDOWN_MS = 5 * 60 * 1000;

interface ProviderState {
  consecutiveFailures: number;
  openUntil: number;
  utcDay: string;
  sentToday: number;
  exhaustedToday: boolean;
}

export interface OtpEmailSendResult extends EmailSendResult {
  budgetExhausted?: boolean;
}

/**
 * In-memory email orchestration with circuit breaker and UTC-day soft caps.
 *
 * Assumption: single server instance (Render free tier). Counters reset on
 * process restart and are not shared across multiple replicas.
 */
export class EmailService {
  private readonly states = new Map<string, ProviderState>();

  constructor(
    private readonly providers: EmailProvider[],
    private readonly now: () => number = () => Date.now()
  ) {}

  hasProviders(): boolean {
    return this.providers.length > 0;
  }

  private currentUtcDay(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  private getState(name: string): ProviderState {
    const today = this.currentUtcDay();
    let st = this.states.get(name);
    if (!st) {
      st = { consecutiveFailures: 0, openUntil: 0, utcDay: today, sentToday: 0, exhaustedToday: false };
      this.states.set(name, st);
    } else if (st.utcDay !== today) {
      st.utcDay = today;
      st.sentToday = 0;
      st.exhaustedToday = false;
    }
    return st;
  }

  private isHealthy(name: string): boolean {
    return this.now() >= this.getState(name).openUntil;
  }

  private hasBudget(provider: EmailProvider): boolean {
    const st = this.getState(provider.name);
    return !st.exhaustedToday && st.sentToday < provider.dailySoftCap;
  }

  private recordSuccess(name: string, countTowardBudget: boolean) {
    const st = this.getState(name);
    st.consecutiveFailures = 0;
    st.openUntil = 0;
    if (countTowardBudget) {
      st.sentToday += 1;
    }
  }

  private recordFailure(name: string, quotaExceeded: boolean) {
    const st = this.getState(name);
    if (quotaExceeded) {
      st.exhaustedToday = true;
    }
    st.consecutiveFailures += 1;
    if (st.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      st.openUntil = this.now() + CIRCUIT_BREAKER_COOLDOWN_MS;
    }
  }

  async sendEmail(message: EmailMessage): Promise<EmailSendResult> {
    return this.dispatch(message, false);
  }

  /**
   * Sends an OTP email guarded by the UTC-day per-provider soft caps
   * (Brevo: 280/day, Mailjet: 180/day).
   */
  async sendOtpEmail(message: EmailMessage): Promise<OtpEmailSendResult> {
    return this.dispatch(message, true);
  }

  private async dispatch(
    message: EmailMessage,
    enforceDailyBudget: boolean
  ): Promise<OtpEmailSendResult> {
    if (this.providers.length === 0) {
      return {
        ok: false,
        provider: "none",
        status: 503,
        retryable: false,
        quotaExceeded: false,
        budgetExhausted: false,
      };
    }

    let attemptedAny = false;
    let budgetBlockedAny = false;
    let lastResult: EmailSendResult | null = null;

    for (const provider of this.providers) {
      if (enforceDailyBudget && !this.hasBudget(provider)) {
        budgetBlockedAny = true;
        continue;
      }
      if (!this.isHealthy(provider.name)) {
        continue;
      }

      attemptedAny = true;
      const result = await provider.send(message);
      lastResult = result;

      // Never log API keys, OTPs, or recipient addresses — provider, status, and messageId only.
      console.log(
        `[EMAIL] provider=${result.provider} status=${result.status}${
          result.messageId ? ` messageId=${result.messageId}` : ""
        }`
      );

      if (result.ok) {
        this.recordSuccess(provider.name, enforceDailyBudget);
        return result;
      }

      if (result.retryable) {
        this.recordFailure(provider.name, result.quotaExceeded);
        if (result.quotaExceeded) {
          budgetBlockedAny = true;
        }
        continue;
      }

      // Non-retryable 4xx validation error: do NOT fall back to secondary provider.
      return result;
    }

    if (enforceDailyBudget && (!attemptedAny || budgetBlockedAny) && (!lastResult || lastResult.quotaExceeded)) {
      return {
        ok: false,
        provider: "budget",
        status: 503,
        retryable: false,
        quotaExceeded: true,
        budgetExhausted: true,
      };
    }

    return (
      lastResult || {
        ok: false,
        provider: "unavailable",
        status: 503,
        retryable: true,
        quotaExceeded: false,
        budgetExhausted: budgetBlockedAny,
      }
    );
  }
}

export class ConsoleEmailSinkProvider implements EmailProvider {
  readonly name = "console";
  readonly dailySoftCap = 280;

  constructor(private readonly getNodeEnv: () => string = () => env.NODE_ENV) {}

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const currentEnv = this.getNodeEnv();
    if (currentEnv !== "development" && currentEnv !== "test") {
      return {
        ok: false,
        provider: this.name,
        status: 503,
        retryable: false,
        quotaExceeded: false,
      };
    }

    const codeMatch =
      /\b(\d{6})\b/.exec(message.subject) || /\b(\d{6})\b/.exec(message.text);
    const code = codeMatch ? codeMatch[1] : "(none)";

    // Development/test only: writes exclusively to stdout, never to files,
    // HTTP responses, or production loggers.
    console.log(
      `[DEV EMAIL SINK] to=${message.to} subject="${message.subject}" code=${code}`
    );

    return {
      ok: true,
      provider: this.name,
      status: 200,
      messageId: `dev-sink-${Date.now()}`,
      retryable: false,
      quotaExceeded: false,
    };
  }
}

export function createConfiguredProviders(fetchImpl: typeof fetch = fetch): EmailProvider[] {
  if (env.EMAIL_SINK === "console") {
    return [new ConsoleEmailSinkProvider()];
  }
  const providers: EmailProvider[] = [];
  if (!env.EMAIL_FROM) {
    return providers;
  }
  if (env.BREVO_API_KEY) {
    providers.push(
      new BrevoProvider(env.BREVO_API_KEY, env.EMAIL_FROM, env.EMAIL_FROM_NAME, fetchImpl)
    );
  }
  if (env.MAILJET_API_KEY && env.MAILJET_API_SECRET) {
    providers.push(
      new MailjetProvider(
        env.MAILJET_API_KEY,
        env.MAILJET_API_SECRET,
        env.EMAIL_FROM,
        env.EMAIL_FROM_NAME,
        fetchImpl
      )
    );
  }
  return providers;
}

export const defaultEmailService = new EmailService(createConfiguredProviders());
