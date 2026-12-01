import type { DietaryItem } from "../ai/schema";

export type FinalStatus = "ATTENDING" | "DECLINED" | "WAITLISTED" | "NO_REPLY";

export interface ReportGuest {
  guestCode: string;
  rosterIndex: number;
  status: FinalStatus;
  seats: number;
  dietary: DietaryItem[];
}

export interface FinalReport {
  subject: string;
  body: string;
  lines: { guestCode: string; status: FinalStatus; seats: number }[];
  totalHeadcount: number;
  dietary: Record<string, number>;
}

export function finalSubject(eventCode: string) {
  return `[${eventCode}] Final headcount`;
}

/** Counts stated dietary needs for allocated parties only, never more than the party's seats. */
export function countDietary(guests: ReportGuest[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const g of guests) {
    if (g.status !== "ATTENDING" || g.seats <= 0) continue;
    const perReq: Record<string, number> = {};
    for (const d of g.dietary) perReq[d.requirement] = (perReq[d.requirement] ?? 0) + d.count;
    for (const [req, n] of Object.entries(perReq)) counts[req] = (counts[req] ?? 0) + Math.min(n, g.seats);
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

export function buildFinalReport(event: { eventCode: string; eventName: string }, guests: ReportGuest[]): FinalReport {
  const ordered = [...guests].sort((a, b) => a.rosterIndex - b.rosterIndex);
  const lines = ordered.map((g) => ({ guestCode: g.guestCode, status: g.status, seats: g.status === "ATTENDING" ? g.seats : 0 }));
  const total = lines.reduce((a, l) => a + l.seats, 0);
  const dietary = countDietary(ordered);
  const dietLines = Object.entries(dietary).map(([k, v]) => `${k}: ${v}`);
  const body = [
    ...lines.map((l) => `${l.guestCode} | ${l.status} | ${l.seats}`),
    "",
    `Total headcount (including plus-ones): ${total}`,
    "",
    "Dietary requirements (seated guests only):",
    ...(dietLines.length ? dietLines : ["none stated"]),
  ].join("\n");
  return { subject: finalSubject(event.eventCode), body, lines, totalHeadcount: total, dietary };
}
