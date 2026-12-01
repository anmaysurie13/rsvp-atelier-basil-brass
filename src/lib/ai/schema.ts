import { z } from "zod";

/** Raw shape the language model must return. Validated strictly before use. */
export const RawParseSchema = z.object({
  attendance: z.enum(["attending", "declining", "unclear"]),
  plus_ones: z.number().int().nullable(),
  companions_mentioned: z.boolean(),
  dietary: z
    .array(
      z.object({
        person: z.string().max(80),
        requirement: z.string().min(1).max(80),
        count: z.number().int().nullable(),
      }),
    )
    .max(20),
  opt_out: z.boolean(),
  ambiguous: z.boolean(),
  ambiguity_reason: z.string().max(300).nullable(),
  evidence: z.array(z.string().max(400)).max(10),
});
export type RawParse = z.infer<typeof RawParseSchema>;

export interface DietaryItem {
  person: string;
  requirement: string; // canonical lowercase label
  count: number; // people this applies to (1 when the reply did not quantify it)
  quantified: boolean;
}

/** Normalised, deterministic interpretation used by the rules engine. */
export interface ParsedReply {
  intent: "attending" | "declining" | "unclear";
  plusOnes: number | null;
  optOut: boolean;
  ambiguityReason: string | null;
  dietary: DietaryItem[];
  evidence: string[];
  notes: string[];
}

/** Gemini responseSchema (OpenAPI subset) mirroring RawParseSchema. */
export const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    attendance: { type: "STRING", enum: ["attending", "declining", "unclear"] },
    plus_ones: { type: "INTEGER", nullable: true },
    companions_mentioned: { type: "BOOLEAN" },
    dietary: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          person: { type: "STRING" },
          requirement: { type: "STRING" },
          count: { type: "INTEGER", nullable: true },
        },
        required: ["person", "requirement", "count"],
      },
    },
    opt_out: { type: "BOOLEAN" },
    ambiguous: { type: "BOOLEAN" },
    ambiguity_reason: { type: "STRING", nullable: true },
    evidence: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: ["attendance", "plus_ones", "companions_mentioned", "dietary", "opt_out", "ambiguous", "ambiguity_reason", "evidence"],
} as const;

const DIET_SYNONYMS: [RegExp, string][] = [
  [/\bvegan\b/i, "vegan"],
  [/\bjain\b/i, "jain"],
  [/\b(veg|vegetarian|veggie)\b/i, "vegetarian"],
  [/\bpesc(etarian|atarian)\b/i, "pescatarian"],
  [/gluten|coeliac|celiac/i, "gluten-free"],
  [/lactose|dairy/i, "dairy-free"],
  [/\bnut|peanut|tree nut/i, "nut allergy"],
  [/shellfish|seafood allerg/i, "shellfish allergy"],
  [/\bhalal\b/i, "halal"],
  [/\bkosher\b/i, "kosher"],
  [/diabet|sugar[- ]free|no sugar/i, "diabetic"],
  [/\begg/i, "egg-free"],
];

export function canonicalDiet(label: string): string {
  const t = label.trim();
  for (const [re, canon] of DIET_SYNONYMS) if (re.test(t)) return canon;
  return t.toLowerCase().replace(/\s+/g, " ").slice(0, 60);
}

const NONE_DIET = /^(none|no|n\/a|na|nothing|no restrictions?|no dietary (requirements?|restrictions?)|anything|eats everything)$/i;

function norm(s: string) {
  return s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
}

export const MAX_PLUS_ONES = 20;

/**
 * Deterministic post-processing of model output. Never adds facts: evidence must be
 * verbatim in the reply, unclear party sizes stay unclear, unquantified dietary needs count once.
 */
export function normalizeParse(raw: RawParse, replyText: string): ParsedReply {
  const text = norm(replyText);
  const notes: string[] = [];
  const evidence = raw.evidence.filter((e) => e.trim() && text.includes(norm(e)));
  if (evidence.length < raw.evidence.length) notes.push("discarded evidence not found verbatim in reply");

  let intent: ParsedReply["intent"] = raw.attendance;
  let reason: string | null = raw.ambiguous ? raw.ambiguity_reason || "reply is ambiguous" : null;
  if (raw.ambiguous) intent = "unclear";
  if (intent !== "unclear" && evidence.length === 0) {
    intent = "unclear";
    reason = "no verbatim evidence supports the extracted intent";
  }

  let plusOnes: number | null = null;
  if (intent === "attending") {
    if (raw.plus_ones === null) {
      if (raw.companions_mentioned) {
        intent = "unclear";
        reason = "guest mentions companions but not how many";
      } else {
        plusOnes = 0;
        notes.push("no companions mentioned; plus_ones = 0");
      }
    } else if (raw.plus_ones < 0 || raw.plus_ones > MAX_PLUS_ONES) {
      intent = "unclear";
      reason = `implausible plus-one count (${raw.plus_ones})`;
    } else plusOnes = raw.plus_ones;
  }

  const dietary: DietaryItem[] = [];
  for (const d of raw.dietary) {
    if (NONE_DIET.test(d.requirement.trim())) continue;
    const quantified = d.count !== null && d.count >= 1;
    dietary.push({
      person: d.person.trim().slice(0, 80) || "unspecified",
      requirement: canonicalDiet(d.requirement),
      count: quantified ? Math.min(d.count!, MAX_PLUS_ONES + 1) : 1,
      quantified,
    });
  }
  if (intent === "attending" && plusOnes !== null) {
    const total = dietary.reduce((a, d) => a + d.count, 0);
    if (total > plusOnes + 1) notes.push("dietary counts exceed party size; report caps them at party size");
  }

  return { intent, plusOnes, optOut: raw.opt_out, ambiguityReason: intent === "unclear" ? reason ?? "reply is unclear" : null, dietary, evidence, notes };
}

/** Removes quoted history ("> ..." lines and "On ... wrote:" blocks) so only the guest's new words are parsed. */
export function stripQuoted(body: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const l of lines) {
    if (/^\s*On .{3,200}wrote:\s*$/i.test(l) || /^-{2,}\s*Original Message\s*-{2,}/i.test(l) || /^\s*From: .+@.+/i.test(l)) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join("\n").trim().slice(0, 4000);
}
