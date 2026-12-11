import { escapeRegExp } from "../strings.ts";

/**
 * Filters written as phrases. The user says what they want in words ("jobs that interview with AI",
 * "four-day week", "no on-call"); the chat model passes the phrases a posting would use (find_jobs's
 * posting_has and posting_lacks). A phrase is plain words; a star stands for a few words in between
 * ("interview * with AI"). Phrases are never used as raw patterns: every character is escaped, so nothing a
 * model writes can become a slow or harmful pattern.
 */
export interface PhraseFilter {
  phrases: readonly string[];
  notPhrases: readonly string[];
}

export const MAX_PHRASES = 40;

/** Phrases worth keeping: trimmed, 3 to 80 characters, with at least one word, no repeats. */
export function cleanPhrases(list: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const item of list) {
    const phrase = String(item).replace(/\s+/g, " ").replace(/^[*\s]+|[*\s]+$/g, "").trim();
    const key = phrase.toLowerCase();
    if (phrase.length < 3 || phrase.length > 80 || !/[a-z0-9]{2}/i.test(phrase) || seen.has(key)) continue;
    seen.add(key);
    kept.push(phrase);
    if (kept.length >= MAX_PHRASES) break;
  }
  return kept;
}

/** One phrase as a pattern, whole words at its edges. */
function phrasePattern(phrase: string): string {
  const body = phrase
    .split("*")
    .map((part) =>
      part
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((word) => escapeRegExp(word).replace(/['’]/g, "['’]").replace(/-/g, "[- ]?"))
        .join("\\s+"),
    )
    .filter(Boolean)
    .join("[^.]{0,90}");
  const edge = (side: string): string => (/^\w/.test(side) ? "\\b" : "");
  return `${edge(phrase.trim())}${body}${edge(phrase.trim().split("").reverse().join(""))}`;
}

/** All of a list's phrases as one pattern (any of them), or null when the list is empty. */
export function anyOf(phrases: readonly string[]): string | null {
  const parts = phrases.map(phrasePattern).filter(Boolean);
  return parts.length > 0 ? `(${parts.join("|")})` : null;
}

/** Whether a posting's text passes a filter: one of its phrases is there, and none of the ruled-out ones. */
export function passes(text: string, filter: PhraseFilter): boolean {
  const has = anyOf(filter.phrases);
  const not = anyOf(filter.notPhrases);
  return has !== null && new RegExp(has, "i").test(text) && !(not !== null && new RegExp(not, "i").test(text));
}
