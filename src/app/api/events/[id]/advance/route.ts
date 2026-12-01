import { NextResponse } from "next/server";
import { z } from "zod";
import { advanceClock, nextDueAt } from "@/lib/engine/core";
import { eventNow } from "@/lib/engine/clock";
import { authorizedEvent, handle, jsonError } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({ minutes: z.number().int().min(1).max(1440).optional(), to: z.enum(["next", "deadline"]).optional() });

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handle(async (db) => {
    const ev = await authorizedEvent(db, id);
    if (!ev) return jsonError(404, "Event not found.");
    if (ev.mode !== "demo") return jsonError(403, "Live events run on real time; the clock cannot be advanced.");
    if (ev.status !== "RUNNING") return jsonError(409, ev.status === "READY" ? "Start the event first." : "The RSVP window is already closed.");
    const body = Body.safeParse(await req.json().catch(() => ({})));
    if (!body.success) return jsonError(400, "Send { minutes: 1..1440 } or { to: 'next' | 'deadline' }.");
    const now = eventNow(ev).getTime();
    let minutes = body.data.minutes ?? 0;
    if (body.data.to === "deadline") minutes = Math.ceil((new Date(ev.deadline_at!).getTime() - now) / 60_000);
    if (body.data.to === "next") {
      const n = await nextDueAt(db, id);
      minutes = n ? Math.ceil((n.getTime() - now) / 60_000) : 0;
    }
    minutes = Math.max(1, Math.min(1440, minutes));
    const ran = await advanceClock(db, id, minutes);
    return NextResponse.json({ advancedMinutes: minutes, jobsRun: ran });
  });
}
