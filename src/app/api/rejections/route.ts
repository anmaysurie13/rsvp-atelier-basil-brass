import { NextResponse } from "next/server";
import { handle, sessionId } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Host notices for rejected uploads in this workspace (simulated or delivered). */
export async function GET() {
  return handle(async (db) => {
    const sid = await sessionId();
    const { rows } = await db.query(
      `SELECT id, kind, channel, to_email, subject, body_text, status, error, created_at FROM outbox WHERE owner_session=$1 AND event_id IS NULL ORDER BY seq DESC LIMIT 20`,
      [sid],
    );
    return NextResponse.json({ notices: rows });
  });
}
