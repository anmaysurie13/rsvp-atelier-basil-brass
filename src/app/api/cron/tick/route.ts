import { NextResponse } from "next/server";
import { audit, tick } from "@/lib/engine/core";
import { handle, jsonError, safeEqual } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const h = req.headers.get("authorization") ?? "";
  const bearer = h.startsWith("Bearer ") ? h.slice(7) : "";
  return Boolean(bearer) && safeEqual(bearer, secret);
}

/** Minute-level scheduler entry point (cron-job.org). Requires Authorization: Bearer CRON_SECRET. */
async function run(req: Request) {
  if (!process.env.CRON_SECRET) return jsonError(503, "CRON_SECRET is not configured.");
  if (!authorized(req)) return jsonError(401, "Unauthorized");
  return handle(async (db) => {
    const started = Date.now();
    const r = await tick(db, 45_000);
    await db.query(`DELETE FROM audit_logs WHERE event_id IS NULL AND action='scheduler_tick' AND created_at < now() - interval '1 day'`);
    await audit(db, null, "scheduler_tick", { ...r, ms: Date.now() - started });
    return NextResponse.json({ ok: true, ...r, ms: Date.now() - started });
  });
}
export const GET = run;
export const POST = run;
