import { authorizedEvent, handle, jsonError } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Downloads the frozen final report exactly as emailed to the host. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handle(async (db) => {
    const ev = await authorizedEvent(db, id);
    if (!ev) return jsonError(404, "Event not found.");
    const { rows } = await db.query(`SELECT subject, body_text FROM reports WHERE event_id=$1`, [id]);
    if (!rows[0]) return jsonError(409, "The final report is produced when the RSVP window closes.");
    return new Response(`Subject: ${rows[0].subject}\n\n${rows[0].body_text}\n`, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": `attachment; filename="${ev.event_code}-final-headcount.txt"`,
        "cache-control": "no-store",
      },
    });
  });
}
