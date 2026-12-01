import { NextResponse } from "next/server";
import { startEvent } from "@/lib/engine/core";
import { authorizedEvent, handle, jsonError } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handle(async (db) => {
    const ev = await authorizedEvent(db, id);
    if (!ev) return jsonError(404, "Event not found.");
    if (ev.status !== "READY") return jsonError(409, "This event has already started; invitations are only ever sent once.");
    const r = await startEvent(db, id);
    return NextResponse.json({ started: r.started });
  });
}
