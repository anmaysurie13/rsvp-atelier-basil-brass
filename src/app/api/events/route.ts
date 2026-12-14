import { NextResponse } from "next/server";
import { createEvent, getEvent, recordRejection, startEvent } from "@/lib/engine/core";
import { liveChannel, liveConfigured } from "@/lib/mail/adapter";
import { handle, jsonError, sessionId } from "@/lib/server/session";
import { MAX_FILE_BYTES, validateRosterBuffer } from "@/lib/xlsx/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Abuse limits for open live mode (no login): bounded per event and per day, well inside Gmail's free quota.
const MAX_LIVE_GUESTS = Number(process.env.MAX_LIVE_GUESTS || 150);
const MAX_LIVE_UPLOADS_PER_DAY = Number(process.env.MAX_LIVE_UPLOADS_PER_DAY || 30);
// How long the upload request itself spends sending invitations; anything left is sent by the every-minute scheduler.
const SEND_BUDGET_MS = 25_000;

export async function GET() {
  return handle(async (db) => {
    const sid = await sessionId();
    const { rows } = await db.query(
      `SELECT e.id, e.mode, e.event_code, e.event_name, e.status, e.created_at, e.deadline_at, (SELECT count(*)::int FROM guests g WHERE g.event_id=e.id) AS guests
       FROM events e WHERE e.owner_session=$1 ORDER BY e.created_at DESC LIMIT 50`,
      [sid],
    );
    return NextResponse.json({ events: rows });
  });
}

/**
 * Upload the guest-list workbook. Live is the default whenever real email is configured:
 * a valid roster starts immediately (one invitation per guest); an invalid one emails the host the errors
 * and nothing goes to guests. Send mode=demo for the simulated inbox instead.
 */
export async function POST(req: Request) {
  return handle(async (db) => {
    const sid = await sessionId();
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return jsonError(400, "Expected a multipart form upload with a 'file' field.");
    }
    const file = form.get("file") ?? [...form.values()].find((v) => v instanceof File) ?? null;
    const requested = String(form.get("mode") ?? "").toLowerCase();
    const mode: "demo" | "live" = requested === "demo" || !liveConfigured() ? "demo" : "live";
    if (requested === "live" && !liveConfigured()) return jsonError(409, "Live email is not configured on this deployment. Use demo mode.");
    if (!(file instanceof File)) return jsonError(400, "Please choose an .xlsx file to upload.");
    if (file.size > MAX_FILE_BYTES) return jsonError(413, "File is larger than 5 MB.");

    if (mode === "live") {
      const { rows } = await db.query(
        `SELECT (SELECT count(*)::int FROM events WHERE mode='live' AND created_at > now() - interval '1 day')
              + (SELECT count(*)::int FROM upload_rejections WHERE mode='live' AND created_at > now() - interval '1 day') AS n`,
      );
      if (rows[0].n >= MAX_LIVE_UPLOADS_PER_DAY)
        return jsonError(429, `The daily limit of ${MAX_LIVE_UPLOADS_PER_DAY} live uploads has been reached (free email quota). Use demo mode, or try again tomorrow.`);
    }

    const buf = new Uint8Array(await file.arrayBuffer());
    const result = await validateRosterBuffer(buf);
    if (!result.ok) {
      const rej = await recordRejection(db, { mode, ownerSession: sid, filename: file.name, errors: result.errors, hostEmail: result.hostEmail, eventCode: result.eventCode });
      return NextResponse.json(
        {
          error: "The guest list was rejected. No email has been sent to any guest.",
          mode,
          errors: result.errors,
          hostNotified: rej.notified,
          hostNotice: rej.notifyStatus,
          hostNoticeError: rej.notifyError,
          channel: mode === "live" ? liveChannel() : "simulated",
        },
        { status: 422 },
      );
    }
    if (mode === "live" && result.guests.length > MAX_LIVE_GUESTS)
      return jsonError(422, `Live events are limited to ${MAX_LIVE_GUESTS} guests on the free email tier. Use demo mode for larger rosters.`);

    const ev = await createEvent(db, { mode, ownerSession: sid, event: result.event, guests: result.guests, filename: file.name });
    if (mode === "live") {
      // No manual step: the event starts at upload, so invitations go out right away.
      await startEvent(db, ev.id, { until: Date.now() + SEND_BUDGET_MS });
    }
    const fresh = await getEvent(db, ev.id);
    return NextResponse.json(
      { id: ev.id, mode, status: fresh?.status, started: fresh?.status === "RUNNING", deadlineAt: fresh?.deadline_at, warnings: result.warnings },
      { status: 201 },
    );
  });
}
