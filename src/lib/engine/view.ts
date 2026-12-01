import type { Queryable } from "../db";
import { computeOutcomes, nextDueAt, type EventRow, type GuestRow } from "./core";
import { eventNow } from "./clock";
import { countDietary } from "./report";

export async function eventView(q: Queryable, ev: EventRow) {
  const { rows: guests } = await q.query<GuestRow>(`SELECT * FROM guests WHERE event_id=$1 ORDER BY roster_index`, [ev.id]);
  const outcomes = computeOutcomes(ev, guests);
  const [outbox, inbound, jobs, report, auditRows] = await Promise.all([
    q.query(`SELECT id, guest_id, kind, channel, to_email, subject, body_text, status, suppress_reason, error, attempts, virtual_at, sent_at, provider_message_id FROM outbox WHERE event_id=$1 ORDER BY seq`, [ev.id]),
    q.query(
      `SELECT m.id, m.guest_id, m.channel, m.from_email, m.subject, m.body_text, m.received_at, m.status, m.match_method, m.note,
              p.source AS parse_source, p.result AS parsed, p.decision, p.ai_error
       FROM inbound_messages m LEFT JOIN parsed_replies p ON p.inbound_id=m.id WHERE m.event_id=$1 ORDER BY m.created_at`,
      [ev.id],
    ),
    q.query(`SELECT kind, run_at, status, attempts, last_error, payload FROM jobs WHERE event_id=$1 ORDER BY run_at, priority`, [ev.id]),
    q.query(`SELECT subject, body_text, lines, total_headcount, dietary, created_at FROM reports WHERE event_id=$1`, [ev.id]),
    q.query(`SELECT id, guest_id, actor, action, detail, virtual_at, created_at FROM audit_logs WHERE event_id=$1 ORDER BY id DESC LIMIT 400`, [ev.id]),
  ]);
  const provisionalSeats = outcomes.reduce((a, o) => a + o.seats, 0);
  const dietary = countDietary(outcomes.map((o) => ({ guestCode: o.guest.guest_code, rosterIndex: o.guest.roster_index, status: o.status, seats: o.seats, dietary: o.guest.dietary ?? [] })));
  const count = (p: string) => outcomes.filter((o) => o.provisional === p).length;
  const next = await nextDueAt(q, ev.id);
  return {
    event: {
      id: ev.id,
      mode: ev.mode,
      eventCode: ev.event_code,
      eventName: ev.event_name,
      venueCapacity: ev.venue_capacity,
      hostEmail: ev.host_email,
      reminderGapMinutes: ev.reminder_gap_minutes,
      rsvpWindowMinutes: ev.rsvp_window_minutes,
      status: ev.status,
      startedAt: ev.started_at,
      deadlineAt: ev.deadline_at,
      closedAt: ev.closed_at,
      now: eventNow(ev),
      clockOffsetMs: Number(ev.clock_offset_ms),
      sourceFilename: ev.source_filename,
      nextDueAt: next,
      accessToken: ev.access_token,
    },
    stats: {
      guests: guests.length,
      seatsProvisional: provisionalSeats,
      attending: count("ATTENDING"),
      waitlisted: count("WAITLISTED"),
      declined: count("DECLINED"),
      awaitingClarification: count("AWAITING_CLARIFICATION"),
      interpreting: count("INTERPRETING"),
      noReply: count("NO_REPLY") + count("NOT_INVITED"),
      vipNoReply: outcomes.filter((o) => o.guest.vip && (o.provisional === "NO_REPLY" || o.provisional === "NOT_INVITED")).map((o) => o.guest.guest_code),
      dietary,
    },
    guests: outcomes.map((o) => ({
      id: o.guest.id,
      guestCode: o.guest.guest_code,
      name: o.guest.name,
      email: o.guest.email,
      vip: o.guest.vip,
      state: o.guest.state,
      optedOut: o.guest.opted_out,
      declineReason: o.guest.decline_reason,
      plusOnes: o.guest.plus_ones,
      dietary: o.guest.dietary,
      firstReplyAt: o.guest.first_reply_at,
      confirmedAt: o.guest.confirmed_at,
      remindersSent: o.guest.reminders_sent,
      clarificationsSent: o.guest.clarifications_sent,
      provisional: o.provisional,
      finalStatus: o.status,
      seats: o.seats,
      replyToken: o.guest.reply_token,
    })),
    outbox: outbox.rows,
    inbound: inbound.rows,
    jobs: jobs.rows,
    report: report.rows[0] ?? null,
    audit: auditRows.rows,
  };
}
export type EventView = Awaited<ReturnType<typeof eventView>>;
