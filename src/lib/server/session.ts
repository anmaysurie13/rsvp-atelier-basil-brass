import crypto from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { DbNotConfiguredError, getDb, type Db } from "../db";
import { getEvent, type EventRow } from "../engine/core";

const SID = "bb_sid";

/** Anonymous, isolated workspace id (no login). Created on first use. */
export async function sessionId(): Promise<string> {
  const jar = await cookies();
  const cur = jar.get(SID)?.value;
  if (cur && /^[A-Za-z0-9_-]{20,64}$/.test(cur)) return cur;
  const fresh = crypto.randomBytes(24).toString("base64url");
  jar.set(SID, fresh, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 30 });
  return fresh;
}

export const keyCookie = (id: string) => `bb_k_${id.replace(/-/g, "")}`;

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Loads an event only if this browser owns it or holds its private organiser key. */
export async function authorizedEvent(db: Db, id: string): Promise<EventRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const ev = await getEvent(db, id);
  if (!ev) return null;
  const sid = await sessionId();
  if (safeEqual(ev.owner_session, sid)) return ev;
  const k = (await cookies()).get(keyCookie(id))?.value;
  if (k && safeEqual(k, ev.access_token)) return ev;
  return null;
}

export function jsonError(status: number, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, ...extra }, { status });
}

/** Wraps a handler: DB-not-configured and unexpected errors become actionable JSON errors. */
export async function handle(fn: (db: Db) => Promise<Response>): Promise<Response> {
  try {
    const db = await getDb();
    return await fn(db);
  } catch (e) {
    if (e instanceof DbNotConfiguredError) return jsonError(503, e.message, { code: "db_not_configured" });
    console.error(e);
    return jsonError(500, `Unexpected server error: ${(e as Error).message}`);
  }
}
