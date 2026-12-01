import { NextResponse } from "next/server";
import { processEvent } from "@/lib/engine/core";
import { authorizedEvent, handle, jsonError } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Runs anything already due for this event (same code path as the cron scheduler). */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handle(async (db) => {
    const ev = await authorizedEvent(db, id);
    if (!ev) return jsonError(404, "Event not found.");
    const ran = await processEvent(db, id);
    return NextResponse.json({ jobsRun: ran });
  });
}
