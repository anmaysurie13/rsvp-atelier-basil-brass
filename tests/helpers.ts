/* eslint-disable @typescript-eslint/no-explicit-any */
import { PGlite } from "@electric-sql/pglite";
import { setDb, schemaSql, type Db } from "@/lib/db";
import { setRealClock } from "@/lib/engine/clock";
import { setInterpreter, type ReplyInterpreter } from "@/lib/ai/interpret";
import type { ParsedReply } from "@/lib/ai/schema";
import { createEvent, getEvent, processEvent, startEvent, ingestReply } from "@/lib/engine/core";
import { buildWorkbook, type Cell } from "@/lib/xlsx/template";
import { validateRosterBuffer } from "@/lib/xlsx/validate";

export async function makeDb(): Promise<Db> {
  const pg = new PGlite();
  await pg.exec(schemaSql());
  const db: Db = {
    query: (t, p) => pg.query(t, p as any[]) as any,
    exec: async (s) => {
      await pg.exec(s);
    },
    tx: (fn) => pg.transaction((tx) => fn({ query: (t, p) => tx.query(t, p as any[]) as any })),
  };
  setDb(db);
  return db;
}

/** Controllable wall clock for tests. */
export function fakeClock(start = Date.UTC(2031, 4, 17, 10, 0, 0)) {
  let now = start;
  setRealClock(() => now);
  return {
    advance(min: number) {
      now += min * 60_000;
    },
    get now() {
      return now;
    },
  };
}

/**
 * Deterministic stand-in for Gemini: replies are written as a tiny DSL so tests never
 * depend on network. e.g. "YES +2 diet:vegetarian*2", "NO", "MAYBE", "STOP".
 */
export const dslInterpreter: ReplyInterpreter = async (text) => {
  const t = text.trim();
  const p: ParsedReply = { intent: "unclear", plusOnes: null, optOut: false, ambiguityReason: "unclear", dietary: [], evidence: [t.slice(0, 20)], notes: [] };
  if (/^AIFAIL/.test(t)) return { parsed: null, source: "none", error: "quota: simulated" };
  if (/STOP/.test(t)) p.optOut = true;
  if (/^YES/.test(t)) {
    p.intent = "attending";
    p.ambiguityReason = null;
    p.plusOnes = Number(t.match(/\+(\d+)/)?.[1] ?? 0);
  } else if (/^NO/.test(t)) {
    p.intent = "declining";
    p.ambiguityReason = null;
  }
  for (const m of t.matchAll(/diet:([a-z-]+)(?:\*(\d+))?/g)) p.dietary.push({ person: "x", requirement: m[1], count: m[2] ? Number(m[2]) : 1, quantified: Boolean(m[2]) });
  return { parsed: p, source: "test-dsl", error: null };
};

export function useDsl() {
  setInterpreter(dslInterpreter);
}

export function guestRows(n: number, opts: { prefix?: string; vip?: (i: number) => boolean } = {}): Cell[][] {
  return Array.from({ length: n }, (_, i) => [`${opts.prefix ?? "T"}${100 + i}`, `Person ${i}`, `p${i}.${Math.random().toString(36).slice(2, 6)}@test.invalid`, opts.vip?.(i) ? "Yes" : "No"]);
}

export async function seedEvent(db: Db, cfg: { guests: Cell[][]; capacity?: number; gap?: number; window?: number; code?: string; mode?: "demo" | "live" }) {
  const buf = await buildWorkbook({
    guests: cfg.guests,
    event: [[cfg.code ?? "EVX-9", "Test Supper", cfg.capacity ?? 100, "host@test.invalid", cfg.gap ?? 10, cfg.window ?? 45]],
  });
  const r = await validateRosterBuffer(buf);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return createEvent(db, { mode: cfg.mode ?? "demo", ownerSession: "s1", event: r.event, guests: r.guests, filename: "t.xlsx" });
}

export async function guestByCode(db: Db, eventId: string, code: string) {
  const { rows } = await db.query(`SELECT * FROM guests WHERE event_id=$1 AND guest_code=$2`, [eventId, code]);
  return rows[0];
}

let seq = 0;
export async function reply(db: Db, eventId: string, code: string, text: string, opts: { id?: string; withRef?: boolean } = {}) {
  const g = await guestByCode(db, eventId, code);
  const ev = await getEvent(db, eventId);
  return ingestReply(db, {
    channel: "simulated",
    providerMessageId: opts.id ?? `m-${++seq}-${Math.random()}`,
    from: g.email,
    subject: `Re: [${ev!.event_code}] RSVP`,
    text: opts.withRef === false ? text : `${text}\n\n> Ref: ${g.reply_token}`,
    scopeEventId: eventId,
  });
}

export async function outbox(db: Db, eventId: string) {
  const { rows } = await db.query(`SELECT * FROM outbox WHERE event_id=$1 ORDER BY seq`, [eventId]);
  return rows as any[];
}

export { startEvent, processEvent };
