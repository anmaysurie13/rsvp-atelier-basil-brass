import type { OutgoingEmail, SendResult } from "./adapter";

/**
 * Gmail transport (free): SMTP for sending to any address, IMAP polling for replies.
 * Requires a Google account with 2-Step Verification and an App Password.
 */
export function gmailConfigured() {
  return Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD);
}
const pass = () => (process.env.GMAIL_APP_PASSWORD ?? "").replace(/\s+/g, "");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let transport: any = null;

export async function sendViaGmail(m: OutgoingEmail): Promise<SendResult> {
  if (!gmailConfigured()) return { ok: false, error: "GMAIL_USER / GMAIL_APP_PASSWORD not configured", retryable: false };
  try {
    if (!transport) {
      const nodemailer = (await import("nodemailer")).default;
      transport = nodemailer.createTransport({
        host: "smtp.gmail.com",
        port: 465,
        secure: true,
        pool: true,
        maxConnections: 2,
        auth: { user: process.env.GMAIL_USER, pass: pass() },
        connectionTimeout: 15_000,
        socketTimeout: 20_000,
      });
    }
    const name = process.env.GMAIL_FROM_NAME || "Basil & Brass Events";
    const info = await transport.sendMail({
      from: `"${name}" <${process.env.GMAIL_USER}>`,
      to: m.to,
      subject: m.subject,
      text: m.text,
      headers: { "X-RSVP-Idempotency-Key": m.idempotencyKey },
    });
    const rejected: string[] = (info.rejected ?? []).map(String);
    if (rejected.length) return { ok: false, error: `Gmail rejected recipient ${rejected.join(", ")}`, retryable: false };
    return { ok: true, providerId: String(info.messageId ?? "") || null };
  } catch (e) {
    transport = null;
    const err = e as { message: string; responseCode?: number; code?: string };
    // Auth failures and 5xx SMTP replies are permanent; network errors and 4xx are retried.
    const permanent = err.code === "EAUTH" || (err.responseCode !== undefined && err.responseCode >= 500);
    return { ok: false, error: `Gmail SMTP: ${err.message}`, retryable: !permanent };
  }
}

export interface FetchedMail {
  uid: number;
  messageId: string;
  from: string;
  to: string;
  subject: string;
  text: string;
}

/**
 * Reads recent unread messages that look like RSVP replies (they carry an "[EVENT]" subject
 * tag or a "Ref:" thread token). Other mail in the mailbox is never read into the app.
 * `handle` returns true when the message was stored, after which it is marked as seen.
 */
export async function pollGmailInbox(handle: (m: FetchedMail) => Promise<boolean>, opts: { max?: number } = {}) {
  if (!gmailConfigured()) return { checked: 0, ingested: 0, error: "not configured" as string | null };
  const { ImapFlow } = await import("imapflow");
  const { simpleParser } = await import("mailparser");
  const client = new ImapFlow({
    host: "imap.gmail.com",
    port: 993,
    secure: true,
    auth: { user: process.env.GMAIL_USER!, pass: pass() },
    logger: false,
    socketTimeout: 25_000,
  });
  let checked = 0;
  let ingested = 0;
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      const since = new Date(Date.now() - 3 * 24 * 3600_000);
      const uids = ((await client.search({ seen: false, since }, { uid: true })) || []) as number[];
      const recent = uids.slice(-(opts.max ?? 40));
      for (const uid of recent) {
        const env = await client.fetchOne(String(uid), { envelope: true }, { uid: true });
        if (!env || !env.envelope) continue;
        const subject = env.envelope.subject ?? "";
        checked++;
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!msg || !msg.source) continue;
        const parsed = await simpleParser(msg.source);
        const text = parsed.text ?? (typeof parsed.html === "string" ? parsed.html.replace(/<[^>]+>/g, " ") : "");
        const looksLikeRsvp = /\[[A-Za-z0-9][A-Za-z0-9._-]{0,39}\]/.test(subject) || /\bRef:\s*[A-Z0-9]{10}\b/i.test(text);
        if (!looksLikeRsvp) continue; // leave unrelated mail untouched and unread
        const from = parsed.from?.value?.[0]?.address ?? env.envelope.from?.[0]?.address ?? "";
        if (from.toLowerCase() === (process.env.GMAIL_USER ?? "").toLowerCase()) continue; // our own sent copies
        const toField = parsed.to ? (Array.isArray(parsed.to) ? parsed.to : [parsed.to]).map((a) => a.text).join(",") : "";
        const ok = await handle({ uid, messageId: parsed.messageId ?? `gmail-uid-${uid}`, from, to: toField, subject, text });
        if (ok) {
          await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
          ingested++;
        }
      }
    } finally {
      lock.release();
    }
    await client.logout();
    return { checked, ingested, error: null };
  } catch (e) {
    try {
      await client.logout();
    } catch {
      /* ignore */
    }
    return { checked, ingested, error: (e as Error).message };
  }
}
