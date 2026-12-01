import { NextResponse } from "next/server";
import { createEvent, recordRejection } from "@/lib/engine/core";
import { liveChannel, liveConfigured } from "@/lib/mail/adapter";
import { handle, jsonError, safeEqual, sessionId } from "@/lib/server/session";
import { MAX_FILE_BYTES, validateRosterBuffer } from "@/lib/xlsx/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_LIVE_GUESTS = Number(process.env.MAX_LIVE_GUESTS || 150);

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

export async function POST(req: Request) {
  return handle(async (db) => {
    const sid = await sessionId();
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return jsonError(400, "Expected a multipart form upload with a 'file' field.");
    }
    const file = form.get("file");
    const mode = form.get("mode") === "live" ? "live" : "demo";
    if (!(file instanceof File)) return jsonError(400, "Please choose an .xlsx file to upload.");
    if (file.size > MAX_FILE_BYTES) return jsonError(413, "File is larger than 5 MB.");
    if (mode === "live") {
      if (!liveConfigured()) return jsonError(409, "Live mode is not configured on this deployment (a Gmail app password or Resend key, plus LIVE_ACCESS_KEY, are required). Use demo mode.");
      const key = String(form.get("liveKey") ?? "");
      if (!key || !safeEqual(key, process.env.LIVE_ACCESS_KEY!)) return jsonError(403, "The organiser live-access key is incorrect. Live events send real email, so they need the deployment's private key.");
    }
    const buf = new Uint8Array(await file.arrayBuffer());
    const result = await validateRosterBuffer(buf);
    if (!result.ok) {
      const rej = await recordRejection(db, { mode, ownerSession: sid, filename: file.name, errors: result.errors, hostEmail: result.hostEmail, eventCode: result.eventCode });
      return NextResponse.json(
        {
          error: "The guest list was rejected. No email has been sent to any guest.",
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
    return NextResponse.json({ id: ev.id, warnings: result.warnings }, { status: 201 });
  });
}
