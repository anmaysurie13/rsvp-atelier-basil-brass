import { NextResponse } from "next/server";
import { z } from "zod";
import { ingestReply } from "@/lib/engine/core";
import { authorizedEvent, handle, jsonError } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({
  messageId: z.string().min(8).max(100),
  guestId: z.string().uuid().optional(),
  from: z.string().max(254).optional(),
  body: z.string().min(1, "Write a reply first.").max(5000),
  includeThreadRef: z.boolean().default(true),
});

/** Demo inbox simulator: feeds an arbitrary reply through the same ingestion, AI and rules pipeline as real email. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handle(async (db) => {
    const ev = await authorizedEvent(db, id);
    if (!ev) return jsonError(404, "Event not found.");
    if (ev.mode !== "demo") return jsonError(403, "Simulated replies are only available for demo events. Live replies arrive by real email.");
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError(400, parsed.error.issues[0]?.message ?? "Invalid reply.");
    const b = parsed.data;
    let from = b.from?.trim() ?? "";
    let ref = "";
    let subject = `Re: [${ev.event_code}] ${ev.event_name}`;
    if (b.guestId) {
      const { rows } = await db.query(`SELECT email, reply_token FROM guests WHERE id=$1 AND event_id=$2`, [b.guestId, id]);
      if (!rows[0]) return jsonError(404, "Guest not found on this roster.");
      from = rows[0].email;
      if (b.includeThreadRef) ref = `\n\n> Ref: ${rows[0].reply_token}`;
      const last = await db.query(`SELECT subject FROM outbox WHERE guest_id=$1 AND status IN ('simulated','sent') ORDER BY seq DESC LIMIT 1`, [b.guestId]);
      if (last.rows[0]) subject = `Re: ${last.rows[0].subject}`;
    }
    if (!from) return jsonError(400, "Choose a guest or enter a sender address.");
    const r = await ingestReply(db, { channel: "simulated", providerMessageId: b.messageId, from, to: null, subject, text: b.body + ref, scopeEventId: id });
    return NextResponse.json(r);
  });
}
