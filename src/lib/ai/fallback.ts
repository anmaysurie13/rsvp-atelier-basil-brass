import type { ParsedReply } from "./schema";

/**
 * Conservative rule-based parser used only when Gemini is unavailable.
 * Returns null unless the reply is unmistakable; anything nuanced (companions,
 * dietary needs, hedging) is left for the model or treated as ambiguous later.
 */
export function fallbackParse(text: string): ParsedReply | null {
  const t = text.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
  if (!t) return null;

  const optOut = /\b(unsubscribe|stop (emailing|e-mailing|sending|contacting)|do not (email|e-mail|contact)|don't (email|e-mail|contact)|leave me alone|remove me from)\b/.test(t);
  if (optOut) {
    return { intent: "declining", plusOnes: null, optOut: true, ambiguityReason: null, dietary: [], evidence: [], notes: ["fallback: opt-out phrase"] };
  }
  const hedge = /\b(maybe|might|perhaps|not sure|unsure|let me check|possibly|tentative|depends|if i can|will try|try to|probably)\b|\?/.test(t);
  const extra = /\b(wife|husband|partner|spouse|plus|bring|bringing|guest|friend|kids?|children|family|colleague|son|daughter|mother|father|\+\d|with my|veg|vegan|jain|allerg|gluten|dairy|lactose|halal|kosher|diet|food)\b/.test(t);
  const no =
    /^(no\b|nope\b|sorry,? (i|we) can'?t)|\b(can't|cannot|can not|won't|will not|unable to|not able to)\b.{0,20}\b(make it|attend|come|join|be there)\b|\b(regret(fully)?|declin(e|ing))\b|\bnot (coming|attending)\b/.test(t);
  const yes = /^(yes\b|yep\b|yeah\b|sure\b|absolutely\b|count me in\b|i'?ll be there\b|i will be there\b|i will attend\b|attending\b|delighted to attend\b|happy to attend\b)/.test(t);

  if (hedge) return null;
  if (no && !yes) {
    return { intent: "declining", plusOnes: null, optOut: false, ambiguityReason: null, dietary: [], evidence: [], notes: ["fallback: clear decline"] };
  }
  if (yes && !no && !extra) {
    return { intent: "attending", plusOnes: 0, optOut: false, ambiguityReason: null, dietary: [], evidence: [], notes: ["fallback: clear acceptance, no companions or dietary needs mentioned"] };
  }
  return null;
}
