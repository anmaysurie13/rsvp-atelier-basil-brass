export interface AllocationCandidate {
  id: string;
  rosterIndex: number;
  vip: boolean;
  confirmedAt: Date;
  partySize: number; // 1 + plus_ones
}

export interface AllocationResult {
  allocated: Set<string>;
  waitlisted: Set<string>;
  seatsUsed: number;
  order: string[];
}

/** Priority: VIPs first, then earliest confirmation, then roster order (stable tie-breaker). */
export function priorityOrder<T extends AllocationCandidate>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    if (a.vip !== b.vip) return a.vip ? -1 : 1;
    const t = a.confirmedAt.getTime() - b.confirmedAt.getTime();
    if (t !== 0) return t;
    return a.rosterIndex - b.rosterIndex;
  });
}

/**
 * Seats whole parties in priority order and never exceeds capacity. A party that does not
 * fit is waitlisted as a unit (never split); later, smaller parties may still fill remaining seats.
 */
export function allocateSeats(list: AllocationCandidate[], capacity: number): AllocationResult {
  const allocated = new Set<string>();
  const waitlisted = new Set<string>();
  let used = 0;
  const ordered = priorityOrder(list);
  for (const c of ordered) {
    if (c.partySize >= 1 && used + c.partySize <= capacity) {
      allocated.add(c.id);
      used += c.partySize;
    } else waitlisted.add(c.id);
  }
  return { allocated, waitlisted, seatsUsed: used, order: ordered.map((c) => c.id) };
}
