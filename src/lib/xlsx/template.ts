import ExcelJS from "exceljs";
import { EVENT_COLUMNS, GUEST_COLUMNS } from "./validate";

export type Cell = string | number | boolean | null;

/** Builds a workbook in the Basil & Brass template layout from raw cell rows. */
export async function buildWorkbook(opts: {
  guests?: Cell[][] | null;
  event?: Cell[][] | null;
  guestHeaders?: string[];
  eventHeaders?: string[];
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  if (opts.guests !== null) {
    const ws = wb.addWorksheet("Guests");
    ws.addRow(opts.guestHeaders ?? [...GUEST_COLUMNS]);
    for (const r of opts.guests ?? []) ws.addRow(r);
    ws.getRow(1).font = { bold: true };
    ws.columns.forEach((c) => (c.width = 26));
  }
  if (opts.event !== null) {
    const ws = wb.addWorksheet("Event");
    ws.addRow(opts.eventHeaders ?? [...EVENT_COLUMNS]);
    for (const r of opts.event ?? []) ws.addRow(r);
    ws.getRow(1).font = { bold: true };
    ws.columns.forEach((c) => (c.width = 24));
  }
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}

export function blankTemplate() {
  return buildWorkbook({
    guests: [["G001", "Guest Name", "guest@example.com", "Yes"]],
    event: [["EV-01", "Event name", 60, "host@example.com", 15, 45]],
  });
}

const FIRST = ["Aarav", "Diya", "Kabir", "Meera", "Rohan", "Sana", "Vikram", "Isha", "Arjun", "Tara", "Nikhil", "Leela", "Dev", "Anaya", "Kiran", "Zoya", "Rahul", "Priya", "Omar", "Elena", "Farah", "Yash", "Maya", "Neel"];
const LAST = ["Kapoor", "Iyer", "Mehta", "Rao", "Shah", "Khan", "Nair", "Gupta", "Desai", "Patil", "Bose", "Menon", "Joshi", "Reddy", "Singh", "Das"];

/** Random demo roster with unseen IDs/sizes, all on example.org addresses (never deliverable). */
export function randomRoster(seed = Date.now(), opts: { name?: string; guests?: number; capacity?: number; gap?: number; window?: number } = {}) {
  let s = seed % 2147483647 || 1;
  const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const n = opts.guests ?? 6 + Math.floor(rnd() * 10);
  const prefix = pick(["G", "BB", "GUEST-", "P"]);
  const start = 1 + Math.floor(rnd() * 400);
  const code = `EV-${100 + Math.floor(rnd() * 899)}`;
  const used = new Set<string>();
  const guests: Cell[][] = [];
  for (let i = 0; i < n; i++) {
    let first = pick(FIRST), last = pick(LAST);
    while (used.has(first + last)) {
      first = pick(FIRST);
      last = pick(LAST);
    }
    used.add(first + last);
    guests.push([`${prefix}${String(start + i).padStart(3, "0")}`, `${first} ${last}`, `${first}.${last}.${i}@example.org`.toLowerCase(), rnd() < 0.25 ? "Yes" : "No"]);
  }
  const capacity = opts.capacity ?? Math.max(2, Math.floor(n * (0.7 + rnd() * 0.8)));
  const gap = opts.gap ?? pick([10, 15, 20]);
  const win = opts.window ?? pick([45, 60, 90, 120]);
  return { guests, event: [[code, opts.name ?? pick(["Spring Client Dinner", "Founders Offsite", "Partners Gala", "Monsoon Supper"]), capacity, "host@example.org", gap, win]] as Cell[][] };
}

/** Showcase evenings on the home page; each one opens a fresh demo event built from a generated roster. */
export const SAMPLE_EVENINGS = {
  monsoon: { name: "Monsoon Client Dinner", guests: 40, capacity: 34, gap: 15, window: 60 },
  offsite: { name: "Founders' Offsite, Lonavala", guests: 24, capacity: 30, gap: 10, window: 45 },
  gala: { name: "Heritage Gala on the Lawns", guests: 60, capacity: 70, gap: 20, window: 90 },
  launch: { name: "Product Launch Soirée", guests: 18, capacity: 14, gap: 10, window: 45 },
} as const;
export type SampleEvening = keyof typeof SAMPLE_EVENINGS;
