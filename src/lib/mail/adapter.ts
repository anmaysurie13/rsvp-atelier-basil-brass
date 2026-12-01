export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  idempotencyKey: string;
  replyTo?: string;
}
export type SendResult = { ok: true; providerId: string | null } | { ok: false; error: string; retryable: boolean };

export function resendConfigured() {
  return Boolean(process.env.RESEND_API_KEY);
}
export type LiveChannel = "gmail" | "resend";
/** Gmail (free, any recipient, real replies) is preferred; Resend without a domain can only reach the account owner. */
export function liveChannel(): LiveChannel | null {
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) return "gmail";
  if (resendConfigured()) return "resend";
  return null;
}
export function liveConfigured() {
  return liveChannel() !== null && Boolean(process.env.LIVE_ACCESS_KEY);
}
export function inboundConfigured() {
  return liveChannel() === "gmail" || Boolean(process.env.RESEND_WEBHOOK_SECRET && process.env.INBOUND_REPLY_DOMAIN);
}
export function replyToFor(token: string): string | undefined {
  const d = process.env.INBOUND_REPLY_DOMAIN;
  return d ? `rsvp+${token}@${d}` : undefined;
}

let fetchImpl: typeof fetch = (...a) => fetch(...a);
export function setMailFetch(f: typeof fetch | null) {
  fetchImpl = f ?? ((...a) => fetch(...a));
}

/** Sends one real email through Resend. Never reports success unless Resend accepted it. */
export async function sendViaResend(m: OutgoingEmail): Promise<SendResult> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { ok: false, error: "RESEND_API_KEY not configured", retryable: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": m.idempotencyKey.slice(0, 256) },
      body: JSON.stringify({
        from: process.env.RESEND_FROM || "RSVP Atelier <onboarding@resend.dev>",
        to: [m.to],
        subject: m.subject,
        text: m.text,
        ...(m.replyTo ? { reply_to: m.replyTo } : {}),
      }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data: any = await res.json().catch(() => ({}));
    if (res.ok && data?.id) return { ok: true, providerId: String(data.id) };
    const msg = `Resend HTTP ${res.status}: ${data?.message ?? data?.name ?? "unknown error"}`;
    return { ok: false, error: msg, retryable: res.status === 429 || res.status >= 500 };
  } catch (e) {
    return { ok: false, error: `Resend request failed: ${(e as Error).message}`, retryable: true };
  } finally {
    clearTimeout(timer);
  }
}
