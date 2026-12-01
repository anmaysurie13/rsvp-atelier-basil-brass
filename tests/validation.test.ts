import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { buildWorkbook, randomRoster } from "@/lib/xlsx/template";
import { validateRosterBuffer } from "@/lib/xlsx/validate";

const EV = (o: Partial<Record<string, string | number | null>> = {}) => [
  [o.event_id ?? "EV-77", o.event_name ?? "Gala", o.venue_capacity ?? 10, o.host_email ?? "h@x.test", o.reminder_gap_minutes ?? 15, o.rsvp_window_minutes ?? 60],
];
const G = [
  ["A1", "Ann", "ann@x.test", "Yes"],
  ["A2", "Bob", "bob@x.test", "no"],
];

async function v(opts: Parameters<typeof buildWorkbook>[0]) {
  return validateRosterBuffer(await buildWorkbook(opts));
}
function msgs(r: Awaited<ReturnType<typeof v>>) {
  return r.ok ? [] : r.errors.map((e) => e.message).join("\n");
}

describe("check 1: XLSX validation", () => {
  it("accepts the official template file if present", async () => {
    const p = path.resolve(__dirname, "../../BasilBrass_Input_Template.xlsx");
    if (!fs.existsSync(p)) return;
    const r = await validateRosterBuffer(fs.readFileSync(p));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.guests.length).toBeGreaterThan(0);
      expect(r.event.rsvpWindowMinutes).toBeLessThanOrEqual(120);
    }
  });

  it("accepts arbitrary valid unseen datasets (randomised)", async () => {
    for (let s = 1; s <= 5; s++) {
      const rr = randomRoster(s * 7919);
      const r = await validateRosterBuffer(await buildWorkbook(rr));
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.guests.map((g) => g.guestCode)).toEqual(rr.guests.map((g) => g[0]));
        expect(r.guests.map((g) => g.rosterIndex)).toEqual(rr.guests.map((_, i) => i));
      }
    }
  });

  it("parses VIP variants, trims and lower-cases emails, ignores blank rows", async () => {
    const r = await v({ guests: [["X9", " Zed ", " ZED@X.test ", "TRUE"], [null, null, null, null], ["X10", "Y", "y@x.test", "N"]], event: EV({ venue_capacity: "12" }) });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.guests).toEqual([
        { guestCode: "X9", name: "Zed", email: "zed@x.test", vip: true, rosterIndex: 0 },
        { guestCode: "X10", name: "Y", email: "y@x.test", vip: false, rosterIndex: 1 },
      ]);
      expect(r.event.venueCapacity).toBe(12);
    }
  });

  it.each([
    ["missing Guests sheet", { guests: null, event: EV() }, /Missing sheet "Guests"/],
    ["missing Event sheet", { guests: G, event: null }, /Missing sheet "Event"/],
    ["empty roster", { guests: [], event: EV() }, /guest list is empty/],
    ["missing column", { guests: G.map((r) => r.slice(0, 3)), guestHeaders: ["guest_id", "name", "email"], event: EV() }, /Missing required column\(s\): vip/],
    ["guest without email", { guests: [["A1", "Ann", "", "Yes"]], event: EV() }, /Guest A1 has no email/],
    ["invalid email", { guests: [["A1", "Ann", "ann@", "Yes"]], event: EV() }, /invalid email/],
    ["duplicate ids", { guests: [["A1", "Ann", "a@x.test", "Yes"], ["a1", "Bo", "b@x.test", "No"]], event: EV() }, /Duplicate guest_id/],
    ["duplicate emails", { guests: [["A1", "Ann", "a@x.test", "Yes"], ["A2", "Bo", "A@x.test", "No"]], event: EV() }, /more than one guest/],
    ["bad vip", { guests: [["A1", "Ann", "a@x.test", "maybe"]], event: EV() }, /VIP value "maybe"/],
    ["blank name", { guests: [["A1", "", "a@x.test", "No"]], event: EV() }, /has no name/],
    ["no host email", { guests: G, event: EV({ host_email: "" }) }, /host_email is required/],
    ["invalid host email", { guests: G, event: EV({ host_email: "nope" }) }, /not a valid email/],
    ["zero capacity", { guests: G, event: EV({ venue_capacity: 0 }) }, /venue_capacity must be a positive whole number/],
    ["fractional capacity", { guests: G, event: EV({ venue_capacity: 10.5 }) }, /venue_capacity/],
    ["negative gap", { guests: G, event: EV({ reminder_gap_minutes: -5 }) }, /reminder_gap_minutes/],
    ["window over 120", { guests: G, event: EV({ rsvp_window_minutes: 121 }) }, /at most 120/],
    ["text window", { guests: G, event: EV({ rsvp_window_minutes: "soon" }) }, /rsvp_window_minutes must be a positive/],
    ["no event row", { guests: G, event: [] }, /no event row/],
    ["two event rows", { guests: G, event: [...EV(), ...EV()] }, /exactly one event row/],
    ["bad event id", { guests: G, event: EV({ event_id: "EV 01/x" }) }, /event_id/],
  ])("rejects %s", async (_n, opts, re) => {
    const r = await v(opts as Parameters<typeof buildWorkbook>[0]);
    expect(r.ok).toBe(false);
    expect(msgs(r)).toMatch(re);
  });

  it("reports every problem at once and exposes the valid host email for notification", async () => {
    const r = await v({ guests: [["A1", "", "bad", "x"], ["A1", "B", "b@x.test", "Yes"]], event: EV({ venue_capacity: -1 }) });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.length).toBeGreaterThanOrEqual(4);
      expect(r.hostEmail).toBe("h@x.test");
      expect(r.eventCode).toBe("EV-77");
      expect(r.errors.every((e) => e.message.length > 5)).toBe(true);
    }
  });

  it("rejects non-xlsx and empty files", async () => {
    const a = await validateRosterBuffer(Buffer.from("not,a,workbook"));
    expect(a.ok).toBe(false);
    const b = await validateRosterBuffer(new Uint8Array(0));
    expect(b.ok).toBe(false);
  });

  it("handles formula and rich-text cells", async () => {
    const wb = new ExcelJS.Workbook();
    const g = wb.addWorksheet("Guests");
    g.addRow(["guest_id", "name", "email", "vip"]);
    g.addRow(["R1", { richText: [{ text: "Ri" }, { text: "ta" }] }, { text: "rita@x.test", hyperlink: "mailto:rita@x.test" }, "Yes"]);
    const e = wb.addWorksheet("Event");
    e.addRow(["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"]);
    e.addRow(["E-1", "Dinner", { formula: "5*2", result: 10 }, "h@x.test", 10, 30]);
    const r = await validateRosterBuffer(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.guests[0].name).toBe("Rita");
      expect(r.event.venueCapacity).toBe(10);
    }
  });
});
