import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getEvent } from "@/lib/engine/core";
import { handle, jsonError, keyCookie, safeEqual } from "@/lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Opens an event from its private organiser link (?k=...) on another device. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return handle(async (db) => {
    const { k } = (await req.json().catch(() => ({}))) as { k?: string };
    if (!/^[0-9a-f-]{36}$/i.test(id) || !k) return jsonError(400, "Missing organiser key.");
    const ev = await getEvent(db, id);
    if (!ev || !safeEqual(k, ev.access_token)) return jsonError(403, "This private link is not valid.");
    (await cookies()).set(keyCookie(id), k, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 30 });
    return NextResponse.json({ ok: true });
  });
}
