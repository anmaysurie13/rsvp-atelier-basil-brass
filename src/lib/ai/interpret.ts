import { fallbackParse } from "./fallback";
import { AiError, geminiFallbackModel, geminiModel, geminiParse } from "./gemini";
import type { ParsedReply } from "./schema";

export interface Interpretation {
  parsed: ParsedReply | null; // null = could not interpret (retry later or treat as unclear)
  source: string;
  error: string | null;
}
export type ReplyInterpreter = (text: string) => Promise<Interpretation>;

/** Gemini first; on any AI failure use the conservative rule parser, which only answers clear replies. */
export const defaultInterpreter: ReplyInterpreter = async (text) => {
  let err = "";
  for (const model of [geminiModel(), geminiFallbackModel()]) {
    try {
      return { parsed: await geminiParse(text, { model }), source: `gemini:${model}`, error: err || null };
    } catch (e) {
      err = e instanceof AiError ? `${e.kind}: ${e.message}` : (e as Error).message;
      // Only overload/timeouts are worth trying on a second model.
      if (!(e instanceof AiError) || !["timeout", "http", "quota"].includes(e.kind)) break;
    }
  }
  {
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
