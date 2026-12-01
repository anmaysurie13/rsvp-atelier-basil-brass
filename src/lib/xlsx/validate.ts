import ExcelJS from "exceljs";
import { z } from "zod";

export const GUEST_COLUMNS = ["guest_id", "name", "email", "vip"] as const;
export const EVENT_COLUMNS = [
  "event_id",
  "event_name",
  "venue_capacity",
  "host_email",
  "reminder_gap_minutes",
  "rsvp_window_minutes",
] as const;
export const MAX_RSVP_WINDOW_MINUTES = 120;
export const MAX_GUESTS = 2000;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export interface ValidationIssue {
  sheet?: string;
  row?: number;
  column?: string;
  message: string;
}

export interface RosterGuest {
  guestCode: string;
  name: string;
  email: string;
  vip: boolean;
  rosterIndex: number;
}

export interface RosterEvent {
  eventCode: string;
  eventName: string;
  venueCapacity: number;
  hostEmail: string;
  reminderGapMinutes: number;
  rsvpWindowMinutes: number;
}

export type RosterResult =
  | { ok: true; event: RosterEvent; guests: RosterGuest[]; warnings: ValidationIssue[] }
  | { ok: false; errors: ValidationIssue[]; hostEmail: string | null; eventCode: string | null };

const emailSchema = z.email();
export function isValidEmail(v: string): boolean {
  return v.length <= 254 && emailSchema.safeParse(v).success;
}
export const EVENT_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

/** Normalises ExcelJS cell values (rich text, hyperlinks, formulas, dates) to a trimmed string. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (Array.isArray(v.richText)) return (v.richText as { text?: string }[]).map((p) => p.text ?? "").join("").trim();
    if ("text" in v && v.text !== undefined) return cellText(v.text);
    if ("result" in v) return cellText(v.result);
    if ("error" in v) return "";
  }
  return String(value).trim();
}

function parseVip(raw: string): boolean | null {
  const v = raw.trim().toLowerCase();
  if (["yes", "y", "true", "1"].includes(v)) return true;
  if (["no", "n", "false", "0"].includes(v)) return false;
  return null;
}

function parsePositiveInt(raw: string): number | null {
  if (!/^\s*\d+(\.0+)?\s*$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

interface SheetTable {
  rows: { rowNumber: number; cells: Map<string, string> }[];
}

function readSheet(ws: ExcelJS.Worksheet, sheet: string, expected: readonly string[], issues: ValidationIssue[]): SheetTable | null {
  let headerRow: ExcelJS.Row | null = null;
  for (let r = 1; r <= Math.min(ws.rowCount, 20); r++) {
    const row = ws.getRow(r);
    const vals = ((row.values as unknown[]) ?? []).slice(1).map(cellText);
    if (vals.some((v) => v !== "")) {
      headerRow = row;
      break;
    }
  }
  if (!headerRow) {
    issues.push({ sheet, message: `Sheet "${sheet}" is empty — expected a header row with ${expected.join(", ")}.` });
    return null;
  }
  const hr = headerRow;
  const headers = new Map<string, number>();
  hr.eachCell({ includeEmpty: false }, (cell, col) => {
    const key = cellText(cell.value).toLowerCase().replace(/\s+/g, "_");
    if (!key) return;
    if (headers.has(key)) issues.push({ sheet, row: hr.number, column: key, message: `Column "${key}" appears more than once.` });
    else headers.set(key, col);
  });
  const missing = expected.filter((c) => !headers.has(c));
  if (missing.length) {
    issues.push({ sheet, row: hr.number, message: `Missing required column(s): ${missing.join(", ")}.` });
    return null;
  }
  const rows: SheetTable["rows"] = [];
  for (let r = hr.number + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cells = new Map<string, string>();
    let any = false;
    for (const c of expected) {
      const t = cellText(row.getCell(headers.get(c)!).value);
      if (t) any = true;
      cells.set(c, t);
    }
    if (any) rows.push({ rowNumber: r, cells });
  }
  return { rows };
}

function findSheet(wb: ExcelJS.Workbook, name: string): ExcelJS.Worksheet | undefined {
  return wb.worksheets.find((w) => w.name.trim().toLowerCase() === name.toLowerCase());
}

const fail = (errors: ValidationIssue[]): RosterResult => ({ ok: false, errors, hostEmail: null, eventCode: null });

export async function validateRosterBuffer(buf: ArrayBuffer | Uint8Array): Promise<RosterResult> {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const size = buf.byteLength;
  if (size === 0) return fail([{ message: "The uploaded file is empty." }]);
  if (size > MAX_FILE_BYTES) return fail([{ message: "File is larger than 5 MB." }]);

  const wb = new ExcelJS.Workbook();
  try {
    const data = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await wb.xlsx.load(Buffer.from(data.buffer, data.byteOffset, data.byteLength) as any);
  } catch {
    return fail([
      { message: "This file could not be read as an .xlsx workbook. Please upload the Basil & Brass template saved as Excel (.xlsx)." },
    ]);
  }

  const guestWs = findSheet(wb, "Guests");
  const eventWs = findSheet(wb, "Event");
  if (!guestWs) errors.push({ sheet: "Guests", message: 'Missing sheet "Guests".' });
  if (!eventWs) errors.push({ sheet: "Event", message: 'Missing sheet "Event".' });

  // ---- Event sheet ----
  let event: RosterEvent | null = null;
  let hostEmail: string | null = null;
  let eventCode: string | null = null;
  if (eventWs) {
    const t = readSheet(eventWs, "Event", EVENT_COLUMNS, errors);
    if (t) {
      if (t.rows.length === 0) errors.push({ sheet: "Event", message: "The Event sheet has no event row." });
      else if (t.rows.length > 1)
        errors.push({ sheet: "Event", message: `The Event sheet must have exactly one event row (found ${t.rows.length}).` });
      const row = t.rows[0];
      if (row) {
        const g = (c: string) => row.cells.get(c) ?? "";
        const e = (column: string, message: string) => errors.push({ sheet: "Event", row: row.rowNumber, column, message });
        const code = g("event_id");
        if (!code) e("event_id", "event_id is required.");
        else if (!EVENT_CODE_RE.test(code))
          e("event_id", `event_id "${code}" may only contain letters, digits, ".", "_" or "-" (max 40 characters).`);
        else eventCode = code;
        const name = g("event_name");
        if (!name) e("event_name", "event_name is required.");
        const cap = parsePositiveInt(g("venue_capacity"));
        if (cap === null) e("venue_capacity", `venue_capacity must be a positive whole number (got "${g("venue_capacity") || "blank"}").`);
        const host = g("host_email");
        if (!host) e("host_email", "host_email is required.");
        else if (!isValidEmail(host)) e("host_email", `host_email "${host}" is not a valid email address.`);
        else hostEmail = host.toLowerCase();
        const gap = parsePositiveInt(g("reminder_gap_minutes"));
        if (gap === null)
          e("reminder_gap_minutes", `reminder_gap_minutes must be a positive whole number (got "${g("reminder_gap_minutes") || "blank"}").`);
        const win = parsePositiveInt(g("rsvp_window_minutes"));
        if (win === null)
          e("rsvp_window_minutes", `rsvp_window_minutes must be a positive whole number (got "${g("rsvp_window_minutes") || "blank"}").`);
        else if (win > MAX_RSVP_WINDOW_MINUTES)
          e(
            "rsvp_window_minutes",
            `rsvp_window_minutes must be at most ${MAX_RSVP_WINDOW_MINUTES} (the window must close within two hours); got ${win}.`,
          );
        if (gap !== null && win !== null && gap >= win)
          warnings.push({
            sheet: "Event",
            column: "reminder_gap_minutes",
            message: `Reminder gap (${gap} min) is not shorter than the RSVP window (${win} min), so no reminders will be sent.`,
          });
        if (name && cap !== null && hostEmail && gap !== null && win !== null && eventCode && win <= MAX_RSVP_WINDOW_MINUTES)
          event = { eventCode, eventName: name, venueCapacity: cap, hostEmail, reminderGapMinutes: gap, rsvpWindowMinutes: win };
      }
    }
  }

  // ---- Guests sheet ----
  const guests: RosterGuest[] = [];
  if (guestWs) {
    const t = readSheet(guestWs, "Guests", GUEST_COLUMNS, errors);
    if (t) {
      if (t.rows.length === 0) errors.push({ sheet: "Guests", message: "The guest list is empty — add at least one guest." });
      if (t.rows.length > MAX_GUESTS) errors.push({ sheet: "Guests", message: `Too many guests (${t.rows.length}); the limit is ${MAX_GUESTS}.` });
      const ids = new Map<string, number>();
      const emails = new Map<string, number>();
      t.rows.forEach((row, i) => {
        const g = (c: string) => row.cells.get(c) ?? "";
        let ok = true;
        const e = (column: string, message: string) => {
          ok = false;
          errors.push({ sheet: "Guests", row: row.rowNumber, column, message });
        };
        const id = g("guest_id");
        const name = g("name");
        const email = g("email");
        const vipRaw = g("vip");
        const who = id ? `Guest ${id}` : `Guest on row ${row.rowNumber}`;
        if (!id) e("guest_id", `guest_id is required (row ${row.rowNumber}).`);
        else if (id.length > 40 || /[|\r\n\[\]]/.test(id)) e("guest_id", `guest_id "${id}" is too long or contains "|", "[", "]" or line breaks.`);
        else {
          const k = id.toLowerCase();
          if (ids.has(k)) e("guest_id", `Duplicate guest_id "${id}" (also on row ${ids.get(k)}).`);
          else ids.set(k, row.rowNumber);
        }
        if (!name) e("name", `${who} has no name.`);
        if (!email) e("email", `${who} has no email.`);
        else if (!isValidEmail(email)) e("email", `${who} has an invalid email "${email}".`);
        else {
          const k = email.toLowerCase();
          if (emails.has(k))
            e("email", `Email "${email}" is used by more than one guest (also on row ${emails.get(k)}); each guest needs their own address so replies can be matched.`);
          else emails.set(k, row.rowNumber);
        }
        const vip = parseVip(vipRaw);
        if (!vipRaw) e("vip", `${who} has no VIP value (use Yes or No).`);
        else if (vip === null) e("vip", `${who}: VIP value "${vipRaw}" is not recognised (use Yes or No).`);
        if (ok) guests.push({ guestCode: id, name, email: email.toLowerCase(), vip: vip!, rosterIndex: i });
      });
    }
  }

  if (errors.length || !event) {
    if (!errors.length) errors.push({ message: "The Event sheet is incomplete." });
    return { ok: false, errors, hostEmail, eventCode };
  }
  return { ok: true, event, guests, warnings };
}
