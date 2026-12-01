import type { DietaryItem, ParsedReply } from "../ai/schema";

export type GuestState = "NOT_INVITED" | "AWAITING_REPLY" | "AWAITING_CLARIFICATION" | "CONFIRMED" | "DECLINED" | "OPTED_OUT";

export interface GuestSnapshot {
  state: GuestState;
  optedOut: boolean;
  plusOnes: number | null;
  confirmedAt: Date | null;
  clarificationsSent: number;
}

export interface ReplyDecision {
  state: GuestState;
  optedOut: boolean;
  plusOnes: number | null;
  dietary: DietaryItem[] | null; // null = leave unchanged
  confirmedAt: Date | null;
  declineReason: string | null;
  sendClarification: boolean;
  label: string;
}

export const TERMINAL: GuestState[] = ["DECLINED", "OPTED_OUT"];

/** Can this guest ever receive another email? */
export function isContactable(g: { state: GuestState; optedOut: boolean }) {
  return !g.optedOut && !TERMINAL.includes(g.state);
}

/**
 * Deterministic guest state machine. The language model only supplies `parsed`;
 * every status, seat and email decision is made here.
 */
export function decideReply(g: GuestSnapshot, parsed: ParsedReply, receivedAt: Date): ReplyDecision {
  const keep = { plusOnes: g.plusOnes, confirmedAt: g.confirmedAt, dietary: null };
  if (TERMINAL.includes(g.state)) {
    return { state: g.state, optedOut: g.optedOut, ...keep, declineReason: null, sendClarification: false, label: "ignored_terminal" };
  }
  const optedOut = g.optedOut || parsed.optOut;

  if (parsed.intent === "attending" && parsed.plusOnes !== null) {
    const grew = g.state === "CONFIRMED" && g.plusOnes !== null && parsed.plusOnes > g.plusOnes;
    const confirmedAt = g.state === "CONFIRMED" && g.confirmedAt && !grew ? g.confirmedAt : receivedAt;
    return {
      state: "CONFIRMED",
      optedOut,
      plusOnes: parsed.plusOnes,
      dietary: parsed.dietary,
      confirmedAt,
      declineReason: null,
      sendClarification: false,
      label: g.state === "CONFIRMED" ? "updated_confirmation" : "confirmed",
    };
  }
  if (parsed.optOut) {
    return { state: "OPTED_OUT", optedOut: true, plusOnes: null, dietary: [], confirmedAt: null, declineReason: "opted_out", sendClarification: false, label: "opted_out" };
  }
  if (parsed.intent === "declining") {
    return { state: "DECLINED", optedOut, plusOnes: null, dietary: [], confirmedAt: null, declineReason: "guest_declined", sendClarification: false, label: "declined" };
  }
  // Unclear: at most one clarification, then counted as not attending.
  if (g.clarificationsSent < 1) {
    return {
      state: "AWAITING_CLARIFICATION",
      optedOut,
      plusOnes: null,
      dietary: null,
      confirmedAt: null,
      declineReason: null,
      sendClarification: !optedOut,
      label: "clarification_requested",
    };
  }
  return {
    state: "DECLINED",
    optedOut,
    plusOnes: null,
    dietary: [],
    confirmedAt: null,
    declineReason: `ambiguous_after_clarification: ${parsed.ambiguityReason ?? "unclear"}`,
    sendClarification: false,
    label: "declined_ambiguous",
  };
}
