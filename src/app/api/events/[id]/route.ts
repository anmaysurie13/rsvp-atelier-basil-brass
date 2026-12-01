import { NextResponse } from "next/server";
import { eventView } from "@/lib/engine/view";
import { authorizedEvent, handle, jsonError } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handle(async (db) => {
    const ev = await authorizedEvent(db, id);
    if (!ev) return jsonError(404, "Event not found, or this browser does not have access to it.");
    return NextResponse.json(await eventView(db, ev), { headers: { "cache-control": "no-store" } });
  });
}
