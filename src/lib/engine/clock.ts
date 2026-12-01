let realNow: () => number = () => Date.now();

/** Test hook: replace the wall clock. */
export function setRealClock(fn: (() => number) | null) {
  realNow = fn ?? (() => Date.now());
}
export function wallNow(): number {
  return realNow();
}
/** Each event runs on its own clock: wall time plus a persisted offset (demo mode can advance it). */
export function eventNow(ev: { clock_offset_ms: string | number }): Date {
  return new Date(realNow() + Number(ev.clock_offset_ms));
}
