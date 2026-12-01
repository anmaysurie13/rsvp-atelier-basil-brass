/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Db } from "../db";
import { audit, ingestReply } from "../engine/core";
import { verifySvix } from "./svix";

/** Fetches the body of a received email (Resend inbound webhooks carry metadata only). */
async function fetchReceivedBody(emailId: string, f: typeof fetch): Promise<{ text: string; to?: string } | null> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  const res = await f(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) return null;
  const d: any = await res.json().catch(() => null);
  if (!d) return null;
  const text = typeof d.text === "string" && d.text ? d.text : typeof d.html === "string" ? d.html.replace(/<[^>]+>/g, " ") : "";
  return { text, to: Array.isArray(d.to) ? d.to.join(",") : d.to };
}

export async function handleResendWebhook(
  db: Db,
  raw: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  f: typeof fetch = (...a) => fetch(...a),
): Promise<{ status: number; body: Record<string, unknown> }> {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return { status: 503, body: { error: "Inbound email is not configured (RESEND_WEBHOOK_SECRET missing)." } };
  const v = verifySvix(secret, headers, raw);
  if (!v.ok) return { status: 401, body: { error: `Invalid webhook signature: ${v.reason}` } };
  let evt: any;
  try {
    evt = JSON.parse(raw);
  } catch {
    return { status: 400, body: { error: "Invalid JSON" } };
  }
  if (evt?.type !== "email.received") return { status: 200, body: { ignored: evt?.type ?? "unknown" } };
  const d = evt.data ?? {};
  const emailId: string = d.email_id ?? d.id ?? headers.id!;
  let text: string = typeof d.text === "string" ? d.text : "";
  let to: string | undefined = Array.isArray(d.to) ? d.to.join(",") : d.to;
  if (!text) {
    const body = await fetchReceivedBody(emailId, f);
    if (!body) {
      await audit(db, null, "inbound_body_unavailable", { email_id: emailId });
      return { status: 502, body: { error: "Could not fetch received email body from Resend; will be retried by Resend." } };
    }
    text = body.text;
    to = to ?? body.to;
  }
  const r = await ingestReply(db, { channel: "resend", providerMessageId: emailId, from: String(d.from ?? ""), to: to ?? null, subject: String(d.subject ?? ""), text });
  return { status: 200, body: { status: r.status } };
}
