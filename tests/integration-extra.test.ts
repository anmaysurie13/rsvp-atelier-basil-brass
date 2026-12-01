/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeClock, guestByCode, guestRows, makeDb, outbox, reply, seedEvent, useDsl } from "./helpers";
import { dispatchOutbox, getEvent, processEvent, recordRejection, startEvent, tick } from "@/lib/engine/core";
import { handleResendWebhook } from "@/lib/inbound/resend";
import { signSvix } from "@/lib/inbound/svix";
import { setMailFetch } from "@/lib/mail/adapter";
import type { Db } from "@/lib/db";

let db: Db;
let clock: ReturnType<typeof fakeClock>;
beforeEach(async () => {
  db = await makeDb();
  clock = fakeClock();
  useDsl();
});
afterEach(() => {
  setMailFetch(null);
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_WEBHOOK_SECRET;
  delete process.env.CRON_SECRET;
});

describe("invalid upload (check 1)", () => {
  it("notifies a valid host and sends nothing to guests", async () => {
    const r = await recordRejection(db, { mode: "demo", ownerSession: "s9", filename: "bad.xlsx", errors: [{ sheet: "Guests", message: "Guest G2 has no email." }], hostEmail: "h@x.test", eventCode: "EV-5" });
    expect(r.notified).toBe(true);
    const { rows } = await db.query(`SELECT * FROM outbox`);
    expect(rows).toHaveLength(1);
    expect(rows[0].to_email).toBe("h@x.test");
    expect(rows[0].subject).toBe("[EV-5] Guest list upload rejected — action needed");
    expect(rows[0].body_text).toContain("Guest G2 has no email.");
    expect(rows[0].body_text).toContain("NO emails have been sent");
    expect((await db.query(`SELECT count(*)::int n FROM events`)).rows[0].n).toBe(0);
  });
  it("without a valid host email nothing is sent at all", async () => {
    const r = await recordRejection(db, { mode: "demo", ownerSession: "s9", filename: null, errors: [{ message: "x" }], hostEmail: null, eventCode: null });
    expect(r.notified).toBe(false);
    expect((await db.query(`SELECT count(*)::int n FROM outbox`)).rows[0].n).toBe(0);
  });
});

describe("concurrency and replay", () => {
  it("parallel ticks never double-send invites, reminders, escalations or final reports", async () => {
    const ev = await seedEvent(db, { guests: guestRows(6, { vip: (i) => i < 2 }), gap: 10, window: 30 });
    await Promise.all([startEvent(db, ev.id), startEvent(db, ev.id)]);
    for (let i = 0; i < 4; i++) {
      clock.advance(10);
      await Promise.all([processEvent(db, ev.id), processEvent(db, ev.id), tick(db)]);
    }
    const out = await outbox(db, ev.id);
    const keys = out.map((o) => o.idempotency_key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(out.filter((o) => o.kind === "invite")).toHaveLength(6);
    expect(out.filter((o) => o.kind === "reminder")).toHaveLength(12);
    expect(out.filter((o) => o.kind === "escalation")).toHaveLength(2);
    expect(out.filter((o) => o.kind === "final")).toHaveLength(1);
    expect((await db.query(`SELECT count(*)::int n FROM reports`)).rows[0].n).toBe(1);
  });

  it("overdue jobs are processed after a restart (state lives in the database)", async () => {
    const ev = await seedEvent(db, { guests: guestRows(2), gap: 10, window: 30 });
    await startEvent(db, ev.id);
    clock.advance(12);
    // simulate a crash mid-job: job left 'running' with an expired lock
    await db.query(`UPDATE jobs SET status='running', locked_until=now()-interval '1 minute' WHERE kind='reminder' AND run_at <= $1`, [new Date(clock.now)]);
    await tick(db);
    expect((await outbox(db, ev.id)).filter((o) => o.kind === "reminder")).toHaveLength(2);
  });
});

describe("multiple plus-ones, dietary per person, no replies", () => {
  it("counts seats and dietary only for allocated parties", async () => {
    const ev = await seedEvent(db, { guests: guestRows(3), capacity: 5, window: 30, gap: 20 });
    await startEvent(db, ev.id);
    await reply(db, ev.id, "T100", "YES +3 diet:vegan*2 diet:gluten-free"); // 4 seats
    await reply(db, ev.id, "T101", "YES +1 diet:jain*2"); // 2 seats -> waitlisted (4+2>5)
    clock.advance(30);
    await processEvent(db, ev.id);
    const rep = (await db.query(`SELECT * FROM reports WHERE event_id=$1`, [ev.id])).rows[0];
    expect(rep.body_text.split("\n").slice(0, 3)).toEqual(["T100 | ATTENDING | 4", "T101 | WAITLISTED | 0", "T102 | NO_REPLY | 0"]);
    expect(rep.dietary).toEqual({ "gluten-free": 1, vegan: 2 });
    expect(rep.body_text).toMatch(/Total headcount \(including plus-ones\): 4/);
  });

  it("event with zero replies: everyone NO_REPLY, escalations only for VIPs", async () => {
    const ev = await seedEvent(db, { guests: guestRows(3, { vip: (i) => i === 1 }), window: 20, gap: 15 });
    await startEvent(db, ev.id);
    clock.advance(20);
    await processEvent(db, ev.id);
    const out = await outbox(db, ev.id);
    expect(out.filter((o) => o.kind === "escalation").map((o) => o.subject)).toEqual(["[EVX-9] ESCALATION [T101]"]);
    expect(out.find((o) => o.kind === "final")!.body_text).toContain("Total headcount (including plus-ones): 0");
  });
});

describe("live channel via Resend (mocked HTTP)", () => {
  it("marks sent only on provider acceptance; retries transient failures; never fakes success", async () => {
    process.env.RESEND_API_KEY = "re_test";
    let calls = 0;
    setMailFetch((async (_u: unknown, init?: RequestInit) => {
      calls++;
      const to = JSON.parse(String(init!.body)).to[0] as string;
      if (to.startsWith("p0")) return new Response(JSON.stringify({ message: "rate" }), { status: 429 });
      if (to.startsWith("p1")) return new Response(JSON.stringify({ message: "You can only send testing emails to your own email address" }), { status: 403 });
      return new Response(JSON.stringify({ id: `re_${calls}` }), { status: 200 });
    }) as typeof fetch);
    const ev = await seedEvent(db, { guests: guestRows(3), mode: "live" });
    await startEvent(db, ev.id);
    let out = await outbox(db, ev.id);
    const by = (p: string) => out.find((o) => o.to_email.startsWith(p))!;
    expect(by("p2").status).toBe("sent");
    expect(by("p2").provider_message_id).toMatch(/^re_/);
    expect(by("p1").status).toBe("failed");
    expect(by("p1").error).toMatch(/^final: Resend HTTP 403/);
    expect(by("p0").status).toBe("failed");
    expect(by("p0").error).toMatch(/^retryable/);
    await db.query(`UPDATE outbox SET locked_until=now()-interval '1 minute'`);
    await dispatchOutbox(db, { eventId: ev.id });
    out = await outbox(db, ev.id);
    expect(by("p0").attempts).toBe(2);
    expect(by("p1").attempts).toBe(1); // non-retryable is not retried
  });
});

describe("Resend inbound webhook", () => {
  const secret = "whsec_" + Buffer.from("another-test-secret-xyz").toString("base64");
  it("verifies signature, matches by sender + token, de-duplicates replays, rejects forgeries", async () => {
    process.env.RESEND_WEBHOOK_SECRET = secret;
    const ev = await seedEvent(db, { guests: guestRows(2), mode: "live" });
    process.env.RESEND_API_KEY = "re_test";
    setMailFetch((async () => new Response(JSON.stringify({ id: "re_x" }), { status: 200 })) as typeof fetch);
    await startEvent(db, ev.id);
    const g = await guestByCode(db, ev.id, "T100");
    const body = JSON.stringify({ type: "email.received", data: { email_id: "em_1", from: `Guest <${g.email}>`, to: [`rsvp+${g.reply_token}@in.example.test`], subject: "Re: [EVX-9] invite", text: "YES +1" } });
    const ts = String(Math.floor(Date.now() / 1000));
    const headers = { id: "msg_1", timestamp: ts, signature: signSvix(secret, "msg_1", ts, body) };
    const a = await handleResendWebhook(db, body, headers);
    const b = await handleResendWebhook(db, body, headers);
    expect(a).toEqual({ status: 200, body: { status: "received" } });
    expect(b.body.status).toBe("duplicate");
    const forged = await handleResendWebhook(db, body, { ...headers, signature: "v1,AAAA" });
    expect(forged.status).toBe(401);
    expect((await guestByCode(db, ev.id, "T100")).state).toBe("CONFIRMED");
  });
});

describe("cron endpoint", () => {
  it("requires the bearer secret and runs the scheduler", async () => {
    process.env.CRON_SECRET = "cron-test-secret";
    const { GET } = await import("@/app/api/cron/tick/route");
    expect((await GET(new Request("http://x/api/cron/tick"))).status).toBe(401);
    expect((await GET(new Request("http://x/api/cron/tick", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
    const ev = await seedEvent(db, { guests: guestRows(1), window: 10, gap: 5 });
    await startEvent(db, ev.id);
    clock.advance(11);
    const r = await GET(new Request("http://x/api/cron/tick", { headers: { authorization: "Bearer cron-test-secret" } }));
    expect(r.status).toBe(200);
    expect((await r.json()).ok).toBe(true);
    expect((await getEvent(db, ev.id))!.status).toBe("CLOSED");
  });
});
