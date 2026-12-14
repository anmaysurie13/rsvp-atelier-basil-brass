/* eslint-disable @typescript-eslint/no-explicit-any */
import crypto from "crypto";
import type { Db, Queryable } from "../db";
import type { DietaryItem, ParsedReply } from "../ai/schema";
import { stripQuoted } from "../ai/schema";
import { interpretReply } from "../ai/interpret";
import type { RosterEvent, RosterGuest, ValidationIssue } from "../xlsx/validate";
import { allocateSeats } from "./allocation";
import { eventNow, wallNow } from "./clock";
import { acknowledgementEmail, clarificationEmail, escalationEmail, inviteEmail, rejectionEmail, reminderEmail, waitlistEmail, type EmailKind } from "./emails";
import { buildFinalReport, type FinalStatus, type ReportGuest } from "./report";
import { decideReply, isContactable, type GuestState } from "./state";
import { liveChannel, replyToFor, sendViaResend } from "../mail/adapter";
import { pollGmailInbox, sendViaGmail } from "../mail/gmail";

export const MAX_REMINDERS = 2;
export const MAX_PARSE_ATTEMPTS = 3;
export const MAX_SEND_ATTEMPTS = 3;

export type EventRow = {
  id: string;
  mode: "demo" | "live";
  owner_session: string;
  access_token: string;
  event_code: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
  status: "READY" | "RUNNING" | "CLOSED";
  clock_offset_ms: string | number;
  started_at: Date | null;
  deadline_at: Date | null;
  closed_at: Date | null;
  source_filename: string | null;
  created_at: Date;
};
export type GuestRow = {
  id: string;
  event_id: string;
  roster_index: number;
  guest_code: string;
  name: string;
  email: string;
  vip: boolean;
  reply_token: string;
  state: GuestState;
  decline_reason: string | null;
  opted_out: boolean;
  plus_ones: number | null;
  dietary: DietaryItem[];
  invited_at: Date | null;
  first_reply_at: Date | null;
  last_reply_at: Date | null;
  confirmed_at: Date | null;
  reminders_sent: number;
  clarifications_sent: number;
};

const token = (n = 10) => {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(n);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
};
export const newSecret = () => crypto.randomBytes(24).toString("base64url");

export async function audit(q: Queryable, eventId: string | null, action: string, detail: Record<string, unknown> = {}, opts: { guestId?: string | null; actor?: string; at?: Date | null } = {}) {
  await q.query(`INSERT INTO audit_logs(event_id, guest_id, actor, action, detail, virtual_at) VALUES ($1,$2,$3,$4,$5,$6)`, [
    eventId,
    opts.guestId ?? null,
    opts.actor ?? "system",
    action,
    JSON.stringify(detail),
    opts.at ?? null,
  ]);
}

async function lockEvent(q: Queryable, id: string): Promise<EventRow | null> {
  const { rows } = await q.query<EventRow>(`SELECT * FROM events WHERE id=$1 FOR UPDATE`, [id]);
  return rows[0] ?? null;
}
export async function getEvent(q: Queryable, id: string): Promise<EventRow | null> {
  const { rows } = await q.query<EventRow>(`SELECT * FROM events WHERE id=$1`, [id]);
  return rows[0] ?? null;
}

const evInfo = (ev: EventRow) => ({ eventCode: ev.event_code, eventName: ev.event_name, deadlineAt: ev.deadline_at ?? eventNow(ev) });

// ---------------------------------------------------------------- outbox
interface EnqueueArgs {
  eventId: string | null;
  guestId: string | null;
  ownerSession?: string | null;
  kind: EmailKind;
  channel: "simulated" | "resend" | "gmail";
  to: string;
  subject: string;
  body: string;
  key: string;
  at: Date;
}
/** Inserts an email exactly once per idempotency key. Returns true if newly queued. */
export async function enqueueEmail(q: Queryable, a: EnqueueArgs): Promise<boolean> {
  const { rows } = await q.query(
    `INSERT INTO outbox(event_id, guest_id, owner_session, kind, channel, to_email, subject, body_text, idempotency_key, virtual_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [a.eventId, a.guestId, a.ownerSession ?? null, a.kind, a.channel, a.to, a.subject, a.body, a.key, a.at],
  );
  return rows.length > 0;
}
const channelFor = (ev: EventRow): "simulated" | "resend" | "gmail" => (ev.mode === "live" ? (liveChannel() ?? "resend") : "simulated");

/** Re-checks, immediately before sending, whether this email may still go out. Returns a suppression reason or null. */
export async function eligibility(q: Queryable, row: any): Promise<string | null> {
  if (!row.event_id) return row.kind === "rejection" ? null : "no_event";
  const ev = await getEvent(q, row.event_id);
  if (!ev) return "event_missing";
  const kind = row.kind as EmailKind;
  if (["escalation", "final"].includes(kind)) {
    return row.to_email.toLowerCase() === ev.host_email.toLowerCase() ? null : "recipient_not_host";
  }
  if (!row.guest_id) return "no_guest";
  const { rows } = await q.query<GuestRow>(`SELECT * FROM guests WHERE id=$1`, [row.guest_id]);
  const g = rows[0];
  if (!g || g.event_id !== ev.id) return "guest_not_on_roster";
  if (g.email.toLowerCase() !== row.to_email.toLowerCase()) return "recipient_not_on_roster";
  if (!isContactable({ state: g.state, optedOut: g.opted_out })) return `guest_${g.opted_out ? "opted_out" : g.state.toLowerCase()}`;
  const now = eventNow(ev);
  const open = ev.status === "RUNNING" && ev.deadline_at && now < ev.deadline_at;
  switch (kind) {
    case "invite":
      return ev.status === "CLOSED" ? "event_closed" : null;
    case "reminder":
      if (!open) return "rsvp_window_closed";
      if (g.first_reply_at) return "guest_already_replied";
      return null;
    case "acknowledgement":
      if (!open) return "rsvp_window_closed";
      return g.state === "CONFIRMED" ? null : "no_longer_confirmed";
    case "clarification":
      if (!open) return "rsvp_window_closed";
      return g.state === "AWAITING_CLARIFICATION" ? null : "no_longer_needs_clarification";
    case "waitlist": {
      if (ev.status !== "CLOSED") return "event_not_closed";
      const r = await q.query(`SELECT lines FROM reports WHERE event_id=$1`, [ev.id]);
      const line = (r.rows[0]?.lines ?? []).find((l: any) => l.guestCode === g.guest_code);
      return line?.status === "WAITLISTED" ? null : "not_waitlisted";
    }
    default:
      return "unknown_kind";
  }
}

/** Claims and sends queued emails one at a time (row-locked, safe under parallel ticks). */
export async function dispatchOutbox(db: Db, filter: { eventId?: string | null; ownerSession?: string; limit?: number; until?: number } = {}) {
  let sent = 0;
  const limit = filter.limit ?? 500;
  for (let i = 0; i < limit; i++) {
    if (filter.until && Date.now() > filter.until) break; // the scheduler sends the rest
    const params: unknown[] = [MAX_SEND_ATTEMPTS];
    let where = "TRUE";
    if (filter.eventId === null) where = "event_id IS NULL";
    else if (filter.eventId !== undefined) {
      params.push(filter.eventId);
      where = `event_id = $${params.length}`;
    }
    if (filter.ownerSession) {
      params.push(filter.ownerSession);
      where += ` AND owner_session = $${params.length}`;
    }
    const claimed = await db.tx(async (q) => {
      const { rows } = await q.query(
        `UPDATE outbox SET status='sending', attempts=attempts+1, locked_until=now()+interval '2 minutes'
         WHERE id = (
           SELECT id FROM outbox WHERE ${where} AND (
             status='queued'
             OR (status='sending' AND locked_until < now())
             OR (status='failed' AND channel<>'simulated' AND attempts < $1 AND error LIKE 'retryable:%' AND locked_until < now())
           ) ORDER BY seq LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING *`,
        params,
      );
      return rows[0] ?? null;
    });
    if (!claimed) break;
    const reason = await eligibility(db, claimed);
    if (reason) {
      await db.query(`UPDATE outbox SET status='suppressed', suppress_reason=$2, locked_until=NULL WHERE id=$1`, [claimed.id, reason]);
      await audit(db, claimed.event_id, "email_suppressed", { kind: claimed.kind, to: claimed.to_email, reason, subject: claimed.subject }, { guestId: claimed.guest_id });
      continue;
    }
    if (claimed.channel === "simulated") {
      await db.query(`UPDATE outbox SET status='simulated', sent_at=now(), locked_until=NULL WHERE id=$1`, [claimed.id]);
      await audit(db, claimed.event_id, "email_simulated", { kind: claimed.kind, to: claimed.to_email, subject: claimed.subject }, { guestId: claimed.guest_id, at: claimed.virtual_at });
      sent++;
      continue;
    }
    let replyTo: string | undefined;
    if (claimed.guest_id) {
      const g = await db.query(`SELECT reply_token FROM guests WHERE id=$1`, [claimed.guest_id]);
      replyTo = g.rows[0] ? replyToFor(g.rows[0].reply_token) : undefined;
    }
    const out = { to: claimed.to_email, subject: claimed.subject, text: claimed.body_text, idempotencyKey: claimed.idempotency_key, replyTo };
    const res = claimed.channel === "gmail" ? await sendViaGmail(out) : await sendViaResend(out);
    if (res.ok) {
      await db.query(`UPDATE outbox SET status='sent', sent_at=now(), provider_message_id=$2, error=NULL, locked_until=NULL WHERE id=$1`, [claimed.id, res.providerId]);
      await audit(db, claimed.event_id, "email_sent", { kind: claimed.kind, to: claimed.to_email, subject: claimed.subject, provider_id: res.providerId }, { guestId: claimed.guest_id });
      sent++;
    } else {
      const retry = res.retryable && claimed.attempts < MAX_SEND_ATTEMPTS;
      await db.query(`UPDATE outbox SET status='failed', error=$2, locked_until=now()+interval '1 minute' WHERE id=$1`, [
        claimed.id,
        `${retry ? "retryable" : "final"}: ${res.error}`,
      ]);
      await audit(db, claimed.event_id, "email_failed", { kind: claimed.kind, to: claimed.to_email, error: res.error, will_retry: retry }, { guestId: claimed.guest_id });
    }
  }
  return sent;
}

// ---------------------------------------------------------------- create / reject
export async function createEvent(
  db: Db,
  args: { mode: "demo" | "live"; ownerSession: string; event: RosterEvent; guests: RosterGuest[]; filename: string | null },
) {
  return db.tx(async (q) => {
    const accessToken = newSecret();
    const { rows } = await q.query<EventRow>(
      `INSERT INTO events(mode, owner_session, access_token, event_code, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes, source_filename)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [args.mode, args.ownerSession, accessToken, args.event.eventCode, args.event.eventName, args.event.venueCapacity, args.event.hostEmail, args.event.reminderGapMinutes, args.event.rsvpWindowMinutes, args.filename],
    );
    const ev = rows[0];
    for (const g of args.guests) {
      await q.query(`INSERT INTO guests(event_id, roster_index, guest_code, name, email, vip, reply_token) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
        ev.id,
        g.rosterIndex,
        g.guestCode,
        g.name,
        g.email,
        g.vip,
        token(),
      ]);
    }
    await audit(q, ev.id, "roster_uploaded", { guests: args.guests.length, filename: args.filename, mode: args.mode }, { actor: "organiser" });
    return ev;
  });
}

/** Records an invalid upload and (where a valid host email exists) notifies the host. Nothing goes to guests. */
export async function recordRejection(
  db: Db,
  args: { mode: "demo" | "live"; ownerSession: string; filename: string | null; errors: ValidationIssue[]; hostEmail: string | null; eventCode: string | null },
) {
  const { rows } = await db.query(
    `INSERT INTO upload_rejections(owner_session, mode, filename, event_code, host_email, errors) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [args.ownerSession, args.mode, args.filename, args.eventCode, args.hostEmail, JSON.stringify(args.errors)],
  );
  const id = rows[0].id as string;
  let notified = false;
  if (args.hostEmail) {
    const m = rejectionEmail(args.eventCode, args.errors, args.filename);
    await enqueueEmail(db, {
      eventId: null,
      guestId: null,
      ownerSession: args.ownerSession,
      kind: "rejection",
      channel: args.mode === "live" ? (liveChannel() ?? "resend") : "simulated",
      to: args.hostEmail,
      subject: m.subject,
      body: m.body,
      key: `rejection:${id}`,
      at: new Date(wallNow()),
    });
    await dispatchOutbox(db, { eventId: null, ownerSession: args.ownerSession, limit: 5 });
    const r = await db.query(`SELECT status, error FROM outbox WHERE idempotency_key=$1`, [`rejection:${id}`]);
    notified = ["sent", "simulated"].includes(r.rows[0]?.status);
    return { id, notified, notifyStatus: r.rows[0]?.status as string, notifyError: r.rows[0]?.error as string | null };
  }
  return { id, notified, notifyStatus: "no_valid_host_email", notifyError: null };
}

// ---------------------------------------------------------------- start
export async function startEvent(db: Db, eventId: string, opts: { until?: number } = {}) {
  const result = await db.tx(async (q) => {
    const ev = await lockEvent(q, eventId);
    if (!ev) throw new Error("Event not found");
    if (ev.status !== "READY") return { started: false, ev };
    const t0 = eventNow(ev);
    const deadline = new Date(t0.getTime() + ev.rsvp_window_minutes * 60_000);
    await q.query(`UPDATE events SET status='RUNNING', started_at=$2, deadline_at=$3 WHERE id=$1`, [ev.id, t0, deadline]);
    const updated = { ...ev, status: "RUNNING" as const, started_at: t0, deadline_at: deadline };
    const { rows: guests } = await q.query<GuestRow>(`SELECT * FROM guests WHERE event_id=$1 ORDER BY roster_index`, [ev.id]);
    for (const g of guests) {
      const m = inviteEmail(evInfo(updated), { name: g.name, replyToken: g.reply_token });
      await enqueueEmail(q, { eventId: ev.id, guestId: g.id, kind: "invite", channel: channelFor(ev), to: g.email, subject: m.subject, body: m.body, key: `invite:${g.id}`, at: t0 });
      await q.query(`UPDATE guests SET state='AWAITING_REPLY', invited_at=$2 WHERE id=$1 AND state='NOT_INVITED'`, [g.id, t0]);
    }
    for (let k = 1; k <= MAX_REMINDERS; k++) {
      const at = new Date(t0.getTime() + k * ev.reminder_gap_minutes * 60_000);
      if (at >= deadline) break; // the deadline always takes precedence over reminders
      await q.query(`INSERT INTO jobs(event_id, kind, run_at, priority, idempotency_key, payload) VALUES ($1,'reminder',$2,5,$3,$4) ON CONFLICT DO NOTHING`, [
        ev.id,
        at,
        `reminder:${ev.id}:${k}`,
        JSON.stringify({ n: k }),
      ]);
    }
    await q.query(`INSERT INTO jobs(event_id, kind, run_at, priority, idempotency_key) VALUES ($1,'close',$2,0,$3) ON CONFLICT DO NOTHING`, [ev.id, deadline, `close:${ev.id}`]);
    await audit(q, ev.id, "event_started", { invites: guests.length, deadline: deadline.toISOString() }, { actor: "organiser", at: t0 });
    return { started: true, ev: updated };
  });
  await processEvent(db, eventId, opts);
  return result;
}

// ---------------------------------------------------------------- inbound
export interface InboundInput {
  channel: "simulated" | "resend" | "gmail";
  providerMessageId: string;
  from: string;
  to?: string | null;
  subject: string;
  text: string;
  scopeEventId?: string; // demo simulator: only match within this event
}

export function extractAddress(from: string): string {
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

export async function matchInbound(q: Queryable, input: InboundInput): Promise<{ guest: GuestRow | null; method: string }> {
  const sender = extractAddress(input.from);
  const plus = input.to?.match(/rsvp\+([A-Z0-9]{10})@/i)?.[1];
  const ref = `${input.subject}\n${input.text}`.match(/\bRef:\s*([A-Z0-9]{10})\b/i)?.[1];
  const tok = (plus ?? ref)?.toUpperCase();
  const scope = input.scopeEventId ?? null;
  if (tok) {
    const { rows } = await q.query<GuestRow>(`SELECT * FROM guests WHERE reply_token=$1 AND ($2::uuid IS NULL OR event_id=$2)`, [tok, scope]);
    const g = rows[0];
    if (g && g.email.toLowerCase() === sender) return { guest: g, method: plus ? "reply-address token + sender" : "thread reference + sender" };
    if (g) return { guest: null, method: "token found but sender does not match guest" };
  }
  const code = input.subject.match(/\[([A-Za-z0-9][A-Za-z0-9._-]{0,39})\]/)?.[1] ?? null;
  const { rows } = await q.query<GuestRow>(
    `SELECT g.* FROM guests g JOIN events e ON e.id=g.event_id
     WHERE lower(g.email)=$1 AND e.status IN ('RUNNING','CLOSED') AND ($2::uuid IS NULL OR e.id=$2) AND ($3::text IS NULL OR e.event_code=$3)
       AND ($2::uuid IS NOT NULL OR e.mode='live')`,
    [sender, scope, code],
  );
  if (rows.length === 1) return { guest: rows[0], method: code ? "sender + event id in subject" : "sender (unique)" };
  return { guest: null, method: rows.length > 1 ? "sender matches several guests; no thread reference" : "unknown sender" };
}

/** Stores an inbound email exactly once and queues it for interpretation. */
export async function ingestReply(db: Db, input: InboundInput) {
  const res = await db.tx(async (q) => {
    const sender = extractAddress(input.from);
    const scopeEv = input.scopeEventId ? await getEvent(q, input.scopeEventId) : null;
    const nowForInsert = scopeEv ? eventNow(scopeEv) : new Date(wallNow());
    const ins = await q.query(
      `INSERT INTO inbound_messages(channel, provider_message_id, from_email, to_email, subject, body_text, received_at, event_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (channel, provider_message_id) DO NOTHING RETURNING id`,
      [input.channel, input.providerMessageId, sender, input.to ?? null, input.subject.slice(0, 500), input.text.slice(0, 20000), nowForInsert, input.scopeEventId ?? null],
    );
    if (!ins.rows.length) return { duplicate: true as const, status: "duplicate", eventId: input.scopeEventId ?? null };
    const inboundId = ins.rows[0].id as string;
    const { guest, method } = await matchInbound(q, input);
    if (!guest) {
      await q.query(`UPDATE inbound_messages SET status='unmatched', match_method=$2 WHERE id=$1`, [inboundId, method]);
      await audit(q, input.scopeEventId ?? null, "inbound_unmatched", { from: sender, reason: method });
      return { duplicate: false as const, inboundId, status: "unmatched", reason: method, eventId: input.scopeEventId ?? null };
    }
    const ev = (await lockEvent(q, guest.event_id))!;
    const now = eventNow(ev);
    const set = async (status: string, note: string) => {
      await q.query(`UPDATE inbound_messages SET status=$2, note=$3, event_id=$4, guest_id=$5, match_method=$6, received_at=$7 WHERE id=$1`, [
        inboundId,
        status,
        note,
        ev.id,
        guest.id,
        method,
        now,
      ]);
    };
    if (ev.status === "CLOSED" || (ev.deadline_at && now >= ev.deadline_at)) {
      await set("late_ignored", "received after the RSVP window closed; final report is frozen");
      await audit(q, ev.id, "late_reply_ignored", { guest: guest.guest_code }, { guestId: guest.id, at: now });
      return { duplicate: false as const, inboundId, status: "late_ignored", eventId: ev.id };
    }
    if (ev.status !== "RUNNING") {
      await set("ignored_terminal", "event has not started");
      return { duplicate: false as const, inboundId, status: "ignored", eventId: ev.id };
    }
    const { rows: gl } = await q.query<GuestRow>(`SELECT * FROM guests WHERE id=$1 FOR UPDATE`, [guest.id]);
    const g = gl[0];
    if (g.state === "DECLINED" || g.state === "OPTED_OUT") {
      await set("ignored_terminal", `guest already ${g.state.toLowerCase()}; no further action or email`);
      await audit(q, ev.id, "reply_after_terminal_state", { guest: g.guest_code, state: g.state }, { guestId: g.id, at: now });
      return { duplicate: false as const, inboundId, status: "ignored_terminal", eventId: ev.id };
    }
    await set("received", "queued for interpretation");
    // Any reply stops reminders immediately.
    await q.query(`UPDATE guests SET first_reply_at=COALESCE(first_reply_at,$2), last_reply_at=$2 WHERE id=$1`, [g.id, now]);
    await q.query(`INSERT INTO jobs(event_id, kind, run_at, priority, idempotency_key, payload) VALUES ($1,'parse_reply',$2,1,$3,$4) ON CONFLICT DO NOTHING`, [
      ev.id,
      now,
      `parse:${inboundId}`,
      JSON.stringify({ inboundId }),
    ]);
    await audit(q, ev.id, "reply_received", { guest: g.guest_code, match: method, channel: input.channel }, { guestId: g.id, at: now });
    return { duplicate: false as const, inboundId, status: "received", eventId: ev.id };
  });
  if (res.eventId && !res.duplicate) await processEvent(db, res.eventId);
  return res;
}

// ---------------------------------------------------------------- jobs
async function claimJob(db: Db, eventId: string, now: Date, kinds?: string[]) {
  return db.tx(async (q) => {
    const { rows } = await q.query(
      `UPDATE jobs SET status='running', attempts=attempts+1, locked_until=now()+interval '2 minutes', updated_at=now()
       WHERE id = (SELECT id FROM jobs WHERE event_id=$1 AND run_at <= $2
                   AND ((status='pending' AND (locked_until IS NULL OR locked_until < now())) OR (status='running' AND locked_until < now()))
                   AND ($3::text[] IS NULL OR kind = ANY($3))
                   ORDER BY run_at, priority, created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING *`,
      [eventId, now, kinds ?? null],
    );
    return rows[0] ?? null;
  });
}

async function finishJob(db: Queryable, id: string, status: "done" | "failed" | "cancelled", err?: string) {
  await db.query(`UPDATE jobs SET status=$2, last_error=$3, locked_until=NULL, updated_at=now() WHERE id=$1`, [id, status, err ?? null]);
}

async function runReminder(db: Db, job: any) {
  const n = Number(job.payload?.n);
  await db.tx(async (q) => {
    const ev = await lockEvent(q, job.event_id);
    if (!ev) return;
    const now = eventNow(ev);
    if (ev.status !== "RUNNING" || !ev.deadline_at || now >= ev.deadline_at) {
      await audit(q, ev.id, "reminder_skipped", { n, reason: "rsvp window closed" }, { at: now });
      return;
    }
    const { rows } = await q.query<GuestRow>(
      `SELECT * FROM guests WHERE event_id=$1 AND first_reply_at IS NULL AND state='AWAITING_REPLY' AND NOT opted_out AND reminders_sent < $2 ORDER BY roster_index FOR UPDATE`,
      [ev.id, n],
    );
    for (const g of rows) {
      const m = reminderEmail(evInfo(ev), { name: g.name, replyToken: g.reply_token }, n);
      const fresh = await enqueueEmail(q, { eventId: ev.id, guestId: g.id, kind: "reminder", channel: channelFor(ev), to: g.email, subject: m.subject, body: m.body, key: `reminder:${g.id}:${n}`, at: now });
      if (fresh) await q.query(`UPDATE guests SET reminders_sent=$2 WHERE id=$1`, [g.id, n]);
    }
    await audit(q, ev.id, "reminders_queued", { n, guests: rows.map((g) => g.guest_code) }, { at: now });
  });
}

function unclearParse(reason: string): ParsedReply {
  return { intent: "unclear", plusOnes: null, optOut: false, ambiguityReason: reason, dietary: [], evidence: [], notes: [] };
}

/** Interprets one reply (network call outside any transaction), then applies the deterministic decision. */
async function runParse(db: Db, job: any, final: boolean): Promise<"done" | "retry"> {
  const inboundId = job.payload?.inboundId as string;
  const { rows } = await db.query(`SELECT * FROM inbound_messages WHERE id=$1`, [inboundId]);
  const msg = rows[0];
  if (!msg || msg.status !== "received") return "done";
  const text = stripQuoted(msg.body_text) || msg.subject.replace(/^\s*(re|fwd?):\s*/i, "");
  const interp = await interpretReply(text);
  let parsed = interp.parsed;
  let source = interp.source;
  if (!parsed) {
    if (!final && job.attempts < MAX_PARSE_ATTEMPTS) {
      const ev = await getEvent(db, job.event_id);
      const retryAt = new Date(eventNow(ev!).getTime() + 60_000);
      await db.query(`UPDATE jobs SET status='pending', run_at=$2, last_error=$3, locked_until=NULL, updated_at=now() WHERE id=$1`, [job.id, retryAt, interp.error]);
      await audit(db, job.event_id, "ai_retry_scheduled", { inbound: inboundId, error: interp.error, attempt: job.attempts }, { guestId: msg.guest_id });
      return "retry";
    }
    parsed = unclearParse(`could not be interpreted automatically (${interp.error ?? "no confident reading"})`);
    source = "unresolved";
  }
  await db.tx(async (q) => {
    const ev = (await lockEvent(q, job.event_id))!;
    const { rows: gl } = await q.query<GuestRow>(`SELECT * FROM guests WHERE id=$1 FOR UPDATE`, [msg.guest_id]);
    const g = gl[0];
    const cur = await q.query(`SELECT status FROM inbound_messages WHERE id=$1 FOR UPDATE`, [inboundId]);
    if (cur.rows[0]?.status !== "received") return;
    if (ev.status === "CLOSED") {
      await q.query(`UPDATE inbound_messages SET status='late_ignored', note='report already frozen' WHERE id=$1`, [inboundId]);
      return;
    }
    const d = decideReply(
      { state: g.state, optedOut: g.opted_out, plusOnes: g.plus_ones, confirmedAt: g.confirmed_at, clarificationsSent: g.clarifications_sent },
      parsed!,
      new Date(msg.received_at),
    );
    await q.query(
      `UPDATE guests SET state=$2, opted_out=$3, plus_ones=$4, dietary=COALESCE($5::jsonb, dietary), confirmed_at=$6, decline_reason=$7 WHERE id=$1`,
      [g.id, d.state, d.optedOut, d.plusOnes, d.dietary ? JSON.stringify(d.dietary) : null, d.confirmedAt, d.declineReason],
    );
    await q.query(`INSERT INTO parsed_replies(inbound_id, guest_id, source, result, decision, ai_error) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (inbound_id) DO NOTHING`, [
      inboundId,
      g.id,
      source,
      JSON.stringify(parsed),
      d.label,
      interp.error,
    ]);
    await q.query(`UPDATE inbound_messages SET status='processed', note=$2 WHERE id=$1`, [inboundId, d.label]);
    if ((d.label === "confirmed" || d.label === "updated_confirmation") && !d.optedOut) {
      const m = acknowledgementEmail(evInfo(ev), { name: g.name, replyToken: g.reply_token }, { plusOnes: d.plusOnes ?? 0, dietary: d.dietary ?? [] });
      await enqueueEmail(q, { eventId: ev.id, guestId: g.id, kind: "acknowledgement", channel: channelFor(ev), to: g.email, subject: m.subject, body: m.body, key: `ack:${inboundId}`, at: eventNow(ev) });
    }
    if (d.sendClarification && g.clarifications_sent < 1) {
      const m = clarificationEmail(evInfo(ev), { name: g.name, replyToken: g.reply_token });
      const fresh = await enqueueEmail(q, { eventId: ev.id, guestId: g.id, kind: "clarification", channel: channelFor(ev), to: g.email, subject: m.subject, body: m.body, key: `clarify:${g.id}`, at: eventNow(ev) });
      if (fresh) await q.query(`UPDATE guests SET clarifications_sent=1 WHERE id=$1`, [g.id]);
    }
    await audit(q, ev.id, "reply_interpreted", { guest: g.guest_code, decision: d.label, source, intent: parsed!.intent, plus_ones: parsed!.plusOnes, opt_out: parsed!.optOut, reason: parsed!.ambiguityReason }, { guestId: g.id, at: new Date(msg.received_at) });
  });
  return "done";
}

export interface GuestOutcome {
  guest: GuestRow;
  status: FinalStatus;
  seats: number;
  provisional: "ATTENDING" | "WAITLISTED" | "DECLINED" | "NO_REPLY" | "AWAITING_CLARIFICATION" | "INTERPRETING" | "NOT_INVITED";
}

/** Shared allocation used both for the live provisional view and the frozen final report. */
export function computeOutcomes(ev: EventRow, guests: GuestRow[]): GuestOutcome[] {
  const confirmed = guests.filter((g) => g.state === "CONFIRMED" && g.confirmed_at && g.plus_ones !== null);
  const alloc = allocateSeats(
    confirmed.map((g) => ({ id: g.id, rosterIndex: g.roster_index, vip: g.vip, confirmedAt: new Date(g.confirmed_at!), partySize: 1 + (g.plus_ones ?? 0) })),
    ev.venue_capacity,
  );
  return guests.map((g) => {
    if (g.state === "CONFIRMED") {
      const ok = alloc.allocated.has(g.id);
      return { guest: g, status: ok ? "ATTENDING" : "WAITLISTED", seats: ok ? 1 + (g.plus_ones ?? 0) : 0, provisional: ok ? "ATTENDING" : "WAITLISTED" };
    }
    if (g.state === "DECLINED" || g.state === "OPTED_OUT") return { guest: g, status: "DECLINED", seats: 0, provisional: "DECLINED" };
    if (g.state === "AWAITING_CLARIFICATION") return { guest: g, status: "DECLINED", seats: 0, provisional: "AWAITING_CLARIFICATION" };
    if (g.first_reply_at) return { guest: g, status: "DECLINED", seats: 0, provisional: "INTERPRETING" };
    return { guest: g, status: "NO_REPLY", seats: 0, provisional: g.state === "NOT_INVITED" ? "NOT_INVITED" : "NO_REPLY" };
  });
}

async function runClose(db: Db, eventId: string) {
  // Interpret every reply that arrived before the deadline first (final attempt, no retries).
  for (let i = 0; i < 1000; i++) {
    const ev = await getEvent(db, eventId);
    if (!ev || ev.status === "CLOSED") break;
    const job = await claimJob(db, eventId, new Date("9999-12-31T00:00:00Z"), ["parse_reply"]);
    if (!job) break;
    try {
      await runParse(db, job, true);
      await finishJob(db, job.id, "done");
    } catch (e) {
      await finishJob(db, job.id, "failed", (e as Error).message);
    }
  }
  await db.tx(async (q) => {
    const ev = await lockEvent(q, eventId);
    if (!ev || ev.status === "CLOSED") return;
    const now = eventNow(ev);
    const unresolved = await q.query<GuestRow>(
      `UPDATE guests SET state='DECLINED', decline_reason='unresolved_ambiguity_at_deadline' WHERE event_id=$1 AND state='AWAITING_CLARIFICATION' RETURNING guest_code`,
      [ev.id],
    );
    // Replies whose interpretation never completed count as unresolved too.
    const stuck = await q.query<GuestRow>(
      `UPDATE guests SET state='DECLINED', decline_reason='reply_not_interpretable_at_deadline' WHERE event_id=$1 AND state='AWAITING_REPLY' AND first_reply_at IS NOT NULL RETURNING guest_code`,
      [ev.id],
    );
    const { rows: guests } = await q.query<GuestRow>(`SELECT * FROM guests WHERE event_id=$1 ORDER BY roster_index`, [ev.id]);
    const outcomes = computeOutcomes(ev, guests);
    const report = buildFinalReport(
      { eventCode: ev.event_code, eventName: ev.event_name },
      outcomes.map<ReportGuest>((o) => ({ guestCode: o.guest.guest_code, rosterIndex: o.guest.roster_index, status: o.status, seats: o.seats, dietary: o.guest.dietary ?? [] })),
    );
    const ins = await q.query(
      `INSERT INTO reports(event_id, subject, body_text, lines, total_headcount, dietary) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (event_id) DO NOTHING RETURNING id`,
      [ev.id, report.subject, report.body, JSON.stringify(report.lines), report.totalHeadcount, JSON.stringify(report.dietary)],
    );
    if (!ins.rows.length) return;
    const ch = channelFor(ev);
    // VIP escalations go out first, immediately.
    for (const o of outcomes) {
      if (o.guest.vip && o.status === "NO_REPLY") {
        const m = escalationEmail(evInfo(ev), { guestCode: o.guest.guest_code, name: o.guest.name, email: o.guest.email });
        await enqueueEmail(q, { eventId: ev.id, guestId: o.guest.id, kind: "escalation", channel: ch, to: ev.host_email, subject: m.subject, body: m.body, key: `escalation:${o.guest.id}`, at: now });
      }
    }
    for (const o of outcomes) {
      if (o.status === "WAITLISTED") {
        const m = waitlistEmail(evInfo(ev), { name: o.guest.name, replyToken: o.guest.reply_token });
        await enqueueEmail(q, { eventId: ev.id, guestId: o.guest.id, kind: "waitlist", channel: ch, to: o.guest.email, subject: m.subject, body: m.body, key: `waitlist:${o.guest.id}`, at: now });
      }
    }
    await enqueueEmail(q, { eventId: ev.id, guestId: null, kind: "final", channel: ch, to: ev.host_email, subject: report.subject, body: report.body, key: `final:${ev.id}`, at: now });
    await q.query(`UPDATE jobs SET status='cancelled', updated_at=now() WHERE event_id=$1 AND status='pending' AND kind='reminder'`, [ev.id]);
    await q.query(`UPDATE events SET status='CLOSED', closed_at=$2 WHERE id=$1`, [ev.id, now]);
    await audit(
      q,
      ev.id,
      "event_closed",
      { total_headcount: report.totalHeadcount, unresolved_ambiguous: unresolved.rows.map((r) => r.guest_code), uninterpretable: stuck.rows.map((r) => r.guest_code) },
      { at: now },
    );
  });
}

/** Runs every due job for one event, in time order, then drains its outbox. Safe to call concurrently. */
export async function processEvent(db: Db, eventId: string, opts: { until?: number } = {}) {
  let ran = 0;
  for (let i = 0; i < 500; i++) {
    const ev = await getEvent(db, eventId);
    if (!ev) break;
    const job = await claimJob(db, eventId, eventNow(ev));
    if (!job) break;
    ran++;
    try {
      if (job.kind === "reminder") await runReminder(db, job);
      else if (job.kind === "close") await runClose(db, eventId);
      else if (job.kind === "parse_reply") {
        if ((await runParse(db, job, false)) === "retry") continue;
      }
      await finishJob(db, job.id, "done");
    } catch (e) {
      const msg = (e as Error).message;
      if (job.attempts >= 5) await finishJob(db, job.id, "failed", msg);
      else await db.query(`UPDATE jobs SET status='pending', last_error=$2, locked_until=now()+interval '30 seconds' WHERE id=$1`, [job.id, msg]);
      await audit(db, eventId, "job_error", { kind: job.kind, error: msg, attempt: job.attempts });
    }
    // Send what each step produced before the next step runs (e.g. escalations before the final report).
    await dispatchOutbox(db, { eventId, until: opts.until });
  }
  await dispatchOutbox(db, { eventId, until: opts.until });
  return ran;
}

/** Cron entry point: processes every active event and pending outbox, oldest first, within a time budget. */
/** Pulls real guest replies from the Gmail inbox into the same ingestion pipeline. */
export async function pollInbound(db: Db) {
  if (liveChannel() !== "gmail") return null;
  return pollGmailInbox(async (m) => {
    const r = await ingestReply(db, { channel: "gmail", providerMessageId: m.messageId, from: m.from, to: m.to, subject: m.subject, text: m.text });
    return Boolean(r);
  });
}

export async function tick(db: Db, budgetMs = 45_000) {
  const started = Date.now();
  const inbound = await pollInbound(db).catch((e) => ({ checked: 0, ingested: 0, error: (e as Error).message }));
  const { rows } = await db.query(
    `SELECT DISTINCT e.id FROM events e LEFT JOIN outbox o ON o.event_id=e.id AND o.status IN ('queued','sending','failed')
     WHERE e.status='RUNNING' OR o.id IS NOT NULL`,
  );
  let processed = 0;
  for (const r of rows) {
    if (Date.now() - started > budgetMs) break;
    await processEvent(db, r.id, { until: started + budgetMs });
    processed++;
  }
  await dispatchOutbox(db, { eventId: null, limit: 50 });
  const purged = await db.query(`DELETE FROM events WHERE mode='demo' AND created_at < now() - interval '7 days' RETURNING id`);
  await db.query(`DELETE FROM upload_rejections WHERE created_at < now() - interval '7 days'`);
  return { events: processed, purgedDemoEvents: purged.rows.length, inbound };
}

/**
 * Demo only: move this event's virtual clock forward. Time is stepped through each scheduled job
 * so reminders, clarification deadlines and closure happen at their own virtual moments.
 */
export async function advanceClock(db: Db, eventId: string, minutes: number) {
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 24 * 60) throw new Error("minutes must be between 1 and 1440");
  const ev0 = await getEvent(db, eventId);
  if (!ev0) throw new Error("Event not found");
  if (ev0.mode !== "demo") throw new Error("The clock can only be advanced for demo events");
  const target = eventNow(ev0).getTime() + Math.round(minutes * 60_000);
  const setTo = async (t: number) => {
    await db.tx(async (q) => {
      const ev = await lockEvent(q, eventId);
      const cur = eventNow(ev!).getTime();
      if (t > cur) await q.query(`UPDATE events SET clock_offset_ms = clock_offset_ms + $2 WHERE id=$1`, [eventId, t - cur]);
    });
  };
  let ran = 0;
  for (let i = 0; i < 50; i++) {
    const next = await nextDueAt(db, eventId);
    if (!next || next.getTime() > target) break;
    await setTo(next.getTime());
    const n = await processEvent(db, eventId);
    ran += n;
    if (n === 0) break;
  }
  await setTo(target);
  ran += await processEvent(db, eventId);
  await audit(db, eventId, "clock_advanced", { minutes }, { actor: "organiser", at: new Date(target) });
  return ran;
}

export async function nextDueAt(db: Queryable, eventId: string): Promise<Date | null> {
  const { rows } = await db.query(`SELECT min(run_at) AS t FROM jobs WHERE event_id=$1 AND status='pending'`, [eventId]);
  return rows[0]?.t ? new Date(rows[0].t) : null;
}
