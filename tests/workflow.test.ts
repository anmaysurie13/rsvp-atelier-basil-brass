/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it } from "vitest";
import { fakeClock, guestByCode, guestRows, makeDb, outbox, reply, seedEvent, useDsl } from "./helpers";
import { advanceClock, getEvent, ingestReply, processEvent, startEvent, tick } from "@/lib/engine/core";
import type { Db } from "@/lib/db";

let db: Db;
let clock: ReturnType<typeof fakeClock>;
beforeEach(async () => {
  db = await makeDb();
  clock = fakeClock();
  useDsl();
});

const report = async (id: string) => (await db.query(`SELECT * FROM reports WHERE event_id=$1`, [id])).rows[0];

describe("check 2: invitations", () => {
  it("emails every guest exactly once with [event_id] subjects and the three questions", async () => {
    const ev = await seedEvent(db, { guests: guestRows(5), code: "Q-77" });
    await startEvent(db, ev.id);
    await startEvent(db, ev.id); // double start is a no-op
    await Promise.all([processEvent(db, ev.id), processEvent(db, ev.id)]);
    const out = await outbox(db, ev.id);
    expect(out).toHaveLength(5);
    expect(new Set(out.map((o) => o.to_email)).size).toBe(5);
    for (const o of out) {
      expect(o.subject.startsWith("[Q-77] ")).toBe(true);
      expect(o.status).toBe("simulated");
      expect(o.channel).toBe("simulated");
      expect(o.body_text).toMatch(/attending/i);
      expect(o.body_text).toMatch(/accompanying/i);
      expect(o.body_text).toMatch(/dietary/i);
    }
  });
});

describe("check 5 + 8: reminders, deadline precedence, closure, escalation, frozen report", () => {
  it("sends at most two reminders to non-responders only, then closes and reports", async () => {
    const ev = await seedEvent(db, { guests: guestRows(4, { prefix: "Z", vip: (i) => i === 3 }), gap: 10, window: 45, capacity: 50 });
    await startEvent(db, ev.id);
    await reply(db, ev.id, "Z100", "YES +1 diet:vegan");
    clock.advance(10);
    await processEvent(db, ev.id);
    let out = await outbox(db, ev.id);
    const r1 = out.filter((o) => o.kind === "reminder");
    expect(r1.map((o) => o.subject)).toEqual(expect.arrayContaining([expect.stringMatching(/^\[EVX-9\] Reminder 1 of 2/)]));
    expect(r1).toHaveLength(3);
    await reply(db, ev.id, "Z101", "NO");
    clock.advance(10);
    await processEvent(db, ev.id);
    clock.advance(10);
    await processEvent(db, ev.id); // t=30: no third reminder
    out = await outbox(db, ev.id);
    const rem = out.filter((o) => o.kind === "reminder");
    expect(rem.filter((o) => o.to_email === (out.find((x) => x.kind === "invite")!.to_email))).toHaveLength(0); // Z100 replied
    expect(rem).toHaveLength(5); // 3 + 2
    const g102 = await guestByCode(db, ev.id, "Z102");
    expect(g102.reminders_sent).toBe(2);
    expect((await guestByCode(db, ev.id, "Z101")).reminders_sent).toBe(1);

    clock.advance(15); // t=45 deadline
    await processEvent(db, ev.id);
    const e = await getEvent(db, ev.id);
    expect(e!.status).toBe("CLOSED");
    const rep = await report(ev.id);
    expect(rep.subject).toBe("[EVX-9] Final headcount");
    expect(rep.body_text.split("\n").slice(0, 4)).toEqual(["Z100 | ATTENDING | 2", "Z101 | DECLINED | 0", "Z102 | NO_REPLY | 0", "Z103 | NO_REPLY | 0"]);
    expect(rep.total_headcount).toBe(2);
    expect(rep.body_text).toContain("vegan: 1");
    out = await outbox(db, ev.id);
    const esc = out.filter((o) => o.kind === "escalation");
    expect(esc.map((o) => o.subject)).toEqual(["[EVX-9] ESCALATION [Z103]"]);
    expect(esc[0].to_email).toBe("host@test.invalid");
    const finals = out.filter((o) => o.kind === "final");
    expect(finals).toHaveLength(1);
    expect(finals[0].body_text).toBe(rep.body_text);
    expect(out.findIndex((o) => o.kind === "escalation")).toBeLessThan(out.findIndex((o) => o.kind === "final"));

    // Late reply is stored but ignored; report frozen; no more email; tick is idempotent.
    const late = await reply(db, ev.id, "Z102", "YES +3");
    expect(late.status).toBe("late_ignored");
    await tick(db);
    await processEvent(db, ev.id);
    expect((await report(ev.id)).body_text).toBe(rep.body_text);
    expect((await outbox(db, ev.id)).length).toBe(out.length);
  });

  it("does not schedule reminders at or after the deadline", async () => {
    const ev = await seedEvent(db, { guests: guestRows(2), gap: 30, window: 60 });
    await startEvent(db, ev.id);
    const { rows } = await db.query(`SELECT kind FROM jobs WHERE event_id=$1 ORDER BY run_at`, [ev.id]);
    expect(rows.map((r: any) => r.kind)).toEqual(["reminder", "close"]);
    clock.advance(120);
    await processEvent(db, ev.id);
    const out = await outbox(db, ev.id);
    // reminder 1 due at 30 was processed before close at 60 because jobs run in time order
    expect(out.filter((o) => o.kind === "reminder").length).toBeLessThanOrEqual(2);
    expect((await getEvent(db, ev.id))!.status).toBe("CLOSED");
  });

  it("deadline wins when a reminder and closure are due together after downtime", async () => {
    const ev = await seedEvent(db, { guests: guestRows(2), gap: 20, window: 40 });
    await startEvent(db, ev.id);
    clock.advance(500); // server was down; everything overdue
    await processEvent(db, ev.id);
    const out = await outbox(db, ev.id);
    // reminder 1 (t=20) legitimately overdue but processed late => suppressed or skipped since window closed
    expect(out.filter((o) => o.kind === "reminder" && ["sent", "simulated"].includes(o.status))).toHaveLength(0);
    expect(out.filter((o) => o.kind === "final")).toHaveLength(1);
  });
});

describe("check 4: clarification cap", () => {
  it("sends one clarification, then counts a still-unclear guest as DECLINED", async () => {
    const ev = await seedEvent(db, { guests: guestRows(2), window: 60, gap: 50 });
    await startEvent(db, ev.id);
    await reply(db, ev.id, "T100", "MAYBE");
    await reply(db, ev.id, "T100", "MAYBE again");
    await reply(db, ev.id, "T101", "MAYBE");
    const out = await outbox(db, ev.id);
    expect(out.filter((o) => o.kind === "clarification").map((o) => o.to_email).sort()).toHaveLength(2);
    const g = await guestByCode(db, ev.id, "T100");
    expect(g.state).toBe("DECLINED");
    expect(g.decline_reason).toMatch(/ambiguous_after_clarification/);
    expect(g.clarifications_sent).toBe(1);
    await reply(db, ev.id, "T100", "MAYBE x3");
    expect((await outbox(db, ev.id)).filter((o) => o.kind === "clarification")).toHaveLength(2);
    clock.advance(60);
    await processEvent(db, ev.id);
    const rep = await report(ev.id);
    expect(rep.body_text).toContain("T100 | DECLINED | 0");
    expect(rep.body_text).toContain("T101 | DECLINED | 0"); // unresolved at deadline
    expect((await guestByCode(db, ev.id, "T101")).decline_reason).toBe("unresolved_ambiguity_at_deadline");
  });

  it("resolves when the clarification reply is clear", async () => {
    const ev = await seedEvent(db, { guests: guestRows(1) });
    await startEvent(db, ev.id);
    await reply(db, ev.id, "T100", "MAYBE");
    await reply(db, ev.id, "T100", "YES +2");
    const g = await guestByCode(db, ev.id, "T100");
    expect(g.state).toBe("CONFIRMED");
    expect(g.plus_ones).toBe(2);
  });
});

describe("check 6: declined / opted-out guests never receive email", () => {
  it("suppresses queued reminders when a guest opts out before dispatch", async () => {
    const ev = await seedEvent(db, { guests: guestRows(2), gap: 5, window: 60 });
    await startEvent(db, ev.id);
    // Queue a reminder manually as if a job had already enqueued it, then opt out before dispatch.
    const g = await guestByCode(db, ev.id, "T100");
    await db.query(
      `INSERT INTO outbox(event_id, guest_id, kind, channel, to_email, subject, body_text, idempotency_key, virtual_at) VALUES ($1,$2,'reminder','simulated',$3,'[EVX-9] Reminder','x','manual-1',now())`,
      [ev.id, g.id, g.email],
    );
    await db.query(`UPDATE guests SET state='OPTED_OUT', opted_out=true WHERE id=$1`, [g.id]);
    await processEvent(db, ev.id);
    const row = (await outbox(db, ev.id)).find((o) => o.idempotency_key === "manual-1");
    expect(row.status).toBe("suppressed");
    expect(row.suppress_reason).toMatch(/opted_out/);
  });

  it("opt-out and decline stop reminders and later clarifications", async () => {
    const ev = await seedEvent(db, { guests: guestRows(3), gap: 5, window: 60 });
    await startEvent(db, ev.id);
    await reply(db, ev.id, "T100", "STOP please");
    await reply(db, ev.id, "T101", "NO");
    await reply(db, ev.id, "T101", "MAYBE actually"); // ignored: terminal
    for (let i = 0; i < 12; i++) {
      clock.advance(5);
      await processEvent(db, ev.id);
    }
    const out = await outbox(db, ev.id);
    const g0 = await guestByCode(db, ev.id, "T100");
    const g1 = await guestByCode(db, ev.id, "T101");
    const to = (g: any) => out.filter((o) => o.to_email === g.email && o.kind !== "invite");
    expect(to(g0)).toHaveLength(0);
    expect(to(g1)).toHaveLength(0);
    expect(g0.state).toBe("OPTED_OUT");
    const rep = await report(ev.id);
    expect(rep.body_text).toContain("T100 | DECLINED | 0");
  });
});

describe("check 7: allocation", () => {
  it("VIPs first, then by reply time, parties kept together, never over capacity, waitlist notified", async () => {
    const ev = await seedEvent(db, { guests: guestRows(5, { vip: (i) => i === 4 }), capacity: 6, window: 60, gap: 50 });
    await startEvent(db, ev.id);
    await reply(db, ev.id, "T100", "YES +2 diet:vegetarian*3"); // 3 seats, t0
    clock.advance(1);
    await reply(db, ev.id, "T101", "YES +3"); // 4 seats: will not fit after VIP+T100
    clock.advance(1);
    await reply(db, ev.id, "T102", "YES diet:jain"); // 1 seat
    clock.advance(1);
    await reply(db, ev.id, "T104", "YES +1 diet:vegan*5"); // VIP 2 seats, replied last
    clock.advance(1);
    await reply(db, ev.id, "T103", "YES"); // 1 seat -> doesn't fit (2+3+1=6)
    clock.advance(60);
    await processEvent(db, ev.id);
    const rep = await report(ev.id);
    expect(rep.body_text.split("\n").slice(0, 5)).toEqual([
      "T100 | ATTENDING | 3",
      "T101 | WAITLISTED | 0",
      "T102 | ATTENDING | 1",
      "T103 | WAITLISTED | 0",
      "T104 | ATTENDING | 2",
    ]);
    expect(rep.total_headcount).toBe(6);
    expect(rep.dietary).toEqual({ jain: 1, vegan: 2, vegetarian: 3 }); // vegan capped at party size
    const wl = (await outbox(db, ev.id)).filter((o) => o.kind === "waitlist");
    expect(wl).toHaveLength(2);
    expect(wl.every((o) => o.subject.startsWith("[EVX-9] Waitlist") && /WAITLIST/.test(o.body_text))).toBe(true);
  });
});

describe("check 3: matching, dedupe, unknown senders", () => {
  it("deduplicates replayed messages and records unknown senders without acting", async () => {
    const ev = await seedEvent(db, { guests: guestRows(2) });
    await startEvent(db, ev.id);
    const a = await reply(db, ev.id, "T100", "YES +1", { id: "dup-1" });
    const b = await reply(db, ev.id, "T100", "YES +1", { id: "dup-1" });
    expect(a.status).toBe("received");
    expect(b.status).toBe("duplicate");
    const u = await ingestReply(db, { channel: "simulated", providerMessageId: "u1", from: "Caterer <food@caterer.test>", subject: "Re: [EVX-9]", text: "YES +40", scopeEventId: ev.id });
    expect(u.status).toBe("unmatched");
    const n = await db.query(`SELECT count(*)::int AS n FROM inbound_messages`);
    expect(n.rows[0].n).toBe(2);
    expect((await outbox(db, ev.id)).every((o) => !o.to_email.includes("caterer"))).toBe(true);
  });

  it("rejects a thread token used from a different sender", async () => {
    const ev = await seedEvent(db, { guests: guestRows(2) });
    await startEvent(db, ev.id);
    const g = await guestByCode(db, ev.id, "T100");
    const r = await ingestReply(db, { channel: "simulated", providerMessageId: "x", from: "attacker@evil.test", subject: "Re:", text: `YES +9\nRef: ${g.reply_token}`, scopeEventId: ev.id });
    expect(r.status).toBe("unmatched");
  });
});

describe("persistence + AI failure", () => {
  it("retries interpretation when the AI is down and resolves conservatively at the deadline", async () => {
    const ev = await seedEvent(db, { guests: guestRows(1), window: 30, gap: 20 });
    await startEvent(db, ev.id);
    await reply(db, ev.id, "T100", "AIFAIL hmm");
    let g = await guestByCode(db, ev.id, "T100");
    expect(g.state).toBe("AWAITING_REPLY");
    expect(g.first_reply_at).not.toBeNull();
    clock.advance(20);
    await processEvent(db, ev.id);
    expect((await outbox(db, ev.id)).filter((o) => o.kind === "reminder")).toHaveLength(0); // replied => no reminder
    clock.advance(10);
    await processEvent(db, ev.id);
    g = await guestByCode(db, ev.id, "T100");
    expect(g.state).toBe("DECLINED");
    expect((await report(ev.id)).body_text).toContain("T100 | DECLINED | 0");
  });

  it("advances a demo event's persisted virtual clock", async () => {
    const ev = await seedEvent(db, { guests: guestRows(2), window: 30, gap: 10 });
    await startEvent(db, ev.id);
    await advanceClock(db, ev.id, 31);
    expect((await getEvent(db, ev.id))!.status).toBe("CLOSED");
    expect(Number((await getEvent(db, ev.id))!.clock_offset_ms)).toBe(31 * 60_000);
  });
});

describe("revert-back confirmations", () => {
  it("acknowledges each understood acceptance (and updates), never a decline or opt-out", async () => {
    const ev = await seedEvent(db, { guests: guestRows(4), window: 60, gap: 50 });
    await startEvent(db, ev.id);
    await reply(db, ev.id, "T100", "YES +1 diet:vegan");
    await reply(db, ev.id, "T100", "YES +2"); // correction -> second acknowledgement
    await reply(db, ev.id, "T101", "NO");
    await reply(db, ev.id, "T102", "STOP");
    await reply(db, ev.id, "T103", "MAYBE");
    const out = await outbox(db, ev.id);
    const acks = out.filter((o) => o.kind === "acknowledgement");
    const g0 = await guestByCode(db, ev.id, "T100");
    expect(acks.map((o) => o.to_email)).toEqual([g0.email, g0.email]);
    expect(acks.every((o) => o.subject === "[EVX-9] RSVP received: Test Supper" && o.status === "simulated")).toBe(true);
    expect(acks[0].body_text).toMatch(/you plus 1 \(2 seats\)/);
    expect(acks[0].body_text).toMatch(/vegan/);
    expect(acks[1].body_text).toMatch(/you plus 2 \(3 seats\)/);
    const toDeclined = out.filter((o) => o.kind !== "invite" && o.guest_id !== g0.id && o.kind !== "clarification");
    expect(toDeclined).toHaveLength(0);
  });
});
