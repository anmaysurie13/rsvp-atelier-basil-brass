import { fallbackParse } from "./fallback";
import { AiError, geminiModel, geminiParse } from "./gemini";
import type { ParsedReply } from "./schema";

export interface Interpretation {
  parsed: ParsedReply | null; // null = could not interpret (retry later or treat as unclear)
  source: string;
  error: string | null;
}
export type ReplyInterpreter = (text: string) => Promise<Interpretation>;

/** Gemini first; on any AI failure use the conservative rule parser, which only answers clear replies. */
export const defaultInterpreter: ReplyInterpreter = async (text) => {
  try {
    return { parsed: await geminiParse(text), source: `gemini:${geminiModel()}`, error: null };
  } catch (e) {
    const err = e instanceof AiError ? `${e.kind}: ${e.message}` : (e as Error).message;
    const fb = fallbackParse(text);
    return { parsed: fb, source: fb ? "rules-fallback" : "none", error: err };
  }
};

let current: ReplyInterpreter = defaultInterpreter;
export function setInterpreter(fn: ReplyInterpreter | null) {
  current = fn ?? defaultInterpreter;
}
export function interpretReply(text: string) {
  return current(text);
}
