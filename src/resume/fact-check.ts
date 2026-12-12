import { escapeRegExp } from "../strings.ts";
import type { Vocabulary } from "./vocabulary.ts";

/**
 * The fact check for a reworded resume bullet. A rewording may change words,
 * but it may not add anything checkable that its source does not contain:
 * no new number, no new skill, no new name. Anything that fails is thrown
 * away and the user's original wording is used instead.
 */

export interface FactCheck {
  ok: boolean;
  reason: string | null;
}

const NUMBER = /\d[\d,]*(?:\.\d+)?\s?(?:%|[kKmMbB]\b)?/g;
/** A capitalised word or product-style token: Stripe, PostgreSQL, Next.js, CI/CD. */
const NAME = /\b[A-Z][A-Za-z0-9]*(?:[.+#/-][A-Za-z0-9]+)*\b/g;

export function numbersIn(text: string): string[] {
  return [...text.matchAll(NUMBER)].map((m) => m[0].replace(/[,\s]/g, "").toLowerCase());
}

/** Capitalised tokens other than the first word of each sentence. */
export function namesIn(text: string): string[] {
  const names: string[] = [];
  for (const sentence of text.split(/(?<=[.;:])\s+/)) {
    const tokens = [...sentence.matchAll(NAME)];
    for (const token of tokens) {
      if (token.index === sentence.search(/\S/)) continue; // a sentence's opening word is capitalised anyway
      names.push(token[0]);
    }
  }
  return names;
}

/** Number words and what they are worth. */
const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
/** Scale words, written the way a number with digits writes them: "3 million" is "3m", as "3M" is. */
const SCALES: Record<string, { value: number; suffix: string }> = { thousand: { value: 1e3, suffix: "k" }, million: { value: 1e6, suffix: "m" }, billion: { value: 1e9, suffix: "b" } };
/** Words that are a number by themselves: "doubled" is 2x, "halved" is half. "Dozens" or "thousands" is a claim of size too. */
const SAYS: Record<string, string> = {
  half: "50%", halved: "50%", halves: "50%", halving: "50%",
  double: "2", doubled: "2", doubles: "2", doubling: "2", twice: "2",
  triple: "3", tripled: "3", triples: "3", tripling: "3", thrice: "3", quadruple: "4", quadrupled: "4",
  dozens: "dozens", hundreds: "hundreds", thousands: "thousands", millions: "millions", billions: "billions",
};

const longestFirst = (words: string[]): string => [...words].sort((a, b) => b.length - a.length).join("|");
const RUN_WORD = longestFirst([...Object.keys(UNITS), "hundred", "dozen", ...Object.keys(SCALES)]);
const PERCENT = String.raw`(?:\s*%|[\s-]+per\s?cent\b)`;
/** A number with digits (and its %, k/m/b or scale word), a run of number words ("twenty-five", "three million"), or a word that is a number. */
const SAID = new RegExp(
  String.raw`(?<digits>\d[\d,]*(?:\.\d+)?)(?:[\s-]+(?<scale>hundred|${longestFirst(Object.keys(SCALES))})\b|\s?(?<suffix>%|[kmb]\b))?(?<dpercent>${PERCENT})?` +
    String.raw`|\b(?<words>(?:${RUN_WORD})(?:[\s-]+(?:${RUN_WORD}))*)\b(?<wpercent>${PERCENT})?` +
    String.raw`|\b(?<says>${longestFirst(Object.keys(SAYS))})\b`,
  "gi",
);

/** What a run of number words is worth: "twenty-five" is "25", "two hundred thousand" is "200k". */
function wordsWorth(run: string): string {
  let total = 0;
  let current = 0;
  let lead = 0;
  let suffix = "";
  let scales = 0;
  for (const word of run.toLowerCase().split(/[\s-]+/)) {
    if (word in UNITS) current += UNITS[word]!;
    else if (word === "hundred") current = (current || 1) * 100;
    else if (word === "dozen") current = (current || 1) * 12;
    else {
      const scale = SCALES[word]!;
      lead = current || 1;
      total += lead * scale.value;
      current = 0;
      suffix = scale.suffix;
      scales++;
    }
  }
  return scales === 1 && current === 0 ? `${lead}${suffix}` : String(total + current);
}

/** A number a line states, worth `value`, written with digits or in words. */
export interface SaidNumber {
  value: string;
  inWords: boolean;
  /** As the line writes it. */
  text: string;
}

/**
 * Every number a line states, with digits or in words: "ninety percent" is "90%", "twelve" is "12", "3 million" is
 * "3m" and not "3", "doubled" is "2". A number with digits alone reads as numbersIn reads it.
 */
export function numbersSaid(text: string): SaidNumber[] {
  return [...text.matchAll(SAID)].map((m): SaidNumber => {
    const g = m.groups!;
    const said = m[0].trim();
    if (g["digits"] !== undefined) {
      const digits = g["digits"].replace(/,/g, "");
      const scale = g["scale"]?.toLowerCase();
      let value = digits;
      if (scale === "hundred") value = String(Number((Number(digits) * 100).toPrecision(12)));
      else if (scale) value = `${digits}${SCALES[scale]!.suffix}`;
      else if (g["suffix"]) value = `${digits}${g["suffix"].toLowerCase()}`;
      if (g["dpercent"] && !value.endsWith("%")) value += "%";
      return { value, inWords: false, text: said };
    }
    if (g["words"] !== undefined) return { value: `${wordsWorth(g["words"])}${g["wpercent"] ? "%" : ""}`, inWords: true, text: said };
    return { value: SAYS[g["says"]!.toLowerCase()]!, inWords: true, text: said };
  });
}

/** Whether a text holds a word or name whole, not inside a longer word: "Uber" is not in "Kubernetes", nor "AI" in "failed". A plural or possessive ending is allowed. */
export function holdsWord(text: string, word: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(word)}(?:s|es|'s|’s)?(?![A-Za-z0-9])`, "i").test(text);
}

/** Small words a sentence may open with that are never a name. */
const PLAIN_OPENERS = new Set([
  "a", "an", "the", "this", "that", "these", "those", "it", "its", "we", "our", "they", "their", "he", "she", "his", "her", "there", "here",
  "then", "also", "and", "but", "or", "so", "as", "in", "on", "at", "by", "for", "from", "to", "with", "of", "after", "before", "while", "when",
  "which", "where", "each", "every", "all", "both", "now",
]);

/**
 * The capitalised words of a reworded line that must trace to the user's facts. Only the line's first word is let
 * through, as a capital there says nothing, unless it is a possessive ("Uber's"). A word that opens a later sentence,
 * after a full stop, semicolon or colon, is checked like any other, unless it is a small word such as "The" or "It".
 */
export function namesToTrace(text: string): string[] {
  const first = text.search(/\S/);
  const names: string[] = [];
  for (const m of text.matchAll(NAME)) {
    const word = m[0];
    if (word === "I") continue;
    const possessive = /^['’]s\b/.test(text.slice(m.index + word.length));
    if (m.index === first && !possessive) continue;
    const opensSentence = /[.;:!?]["')\]]*$/.test(text.slice(0, m.index).trimEnd());
    if (opensSentence && PLAIN_OPENERS.has(word.toLowerCase())) continue;
    names.push(word);
  }
  return names;
}

export interface RewriteContext {
  /** The user's own wording of this bullet. */
  source: string;
  /** Everything the same role or project says, plus the resume's skills lines. */
  entryContext: string;
  vocabulary: Vocabulary;
  /** More of the user's own facts about the same role or project, from their facts file. A rewording may draw on these too. */
  facts?: string;
}

/** How much longer than its source a rewording may be. */
const MAX_GROWTH = 1.3;

export function checkRewrite(rewritten: string, ctx: RewriteContext): FactCheck {
  const text = rewritten.trim();
  const fail = (reason: string): FactCheck => ({ ok: false, reason });

  if (text === "") return fail("empty");
  const facts = ctx.facts ?? "";
  // With more facts to draw on, a bullet may grow a little further, but it is still one resume line.
  if (text.length > Math.max(ctx.source.length * (facts ? 1.6 : MAX_GROWTH) + 20, facts ? 230 : 0)) return fail("much longer than the original");

  // A number comes from this bullet or the user's facts about the same work. One written with digits needs digits
  // there: "double-entry" or "one codebase" is no ground for a "2" or a "1". One written in words may match either.
  const fromSource = [...numbersSaid(ctx.source), ...numbersSaid(facts)];
  const withDigits = new Set(fromSource.filter((n) => !n.inWords).map((n) => n.value));
  const anyForm = new Set(fromSource.map((n) => n.value));
  const newNumber = numbersSaid(text).find((n) => !(n.inWords ? anyForm : withDigits).has(n.value));
  // Named as written when words are part of it ("ninety percent", "3 million"); as a plain number otherwise ("5000").
  if (newNumber) return fail(`adds the number "${/[a-z]{2}/i.test(newNumber.text) ? newNumber.text.toLowerCase() : newNumber.value}"`);

  const allowedSkills = new Set(ctx.vocabulary.names(`${ctx.entryContext}\n${facts}`));
  const newSkill = ctx.vocabulary.names(text).find((skill) => !allowedSkills.has(skill));
  if (newSkill) return fail(`adds the skill "${newSkill}"`);

  const known = `${ctx.entryContext}\n${facts}`;
  const knownLower = known.toLowerCase();
  const isAllowedSkill = (name: string): boolean => {
    const skills = ctx.vocabulary.names(name);
    return skills.length > 0 && skills.every((skill) => allowedSkills.has(skill));
  };
  const traced = (name: string): boolean =>
    holdsWord(known, name) ||
    // "Kubernetes-based": each capitalised part is a name the facts hold.
    (name.includes("-") && name.split("-").every((part) => !/^[A-Z]/.test(part) || holdsWord(known, part))) ||
    // A shorter way of writing a skill the facts hold: "Postgres" for PostgreSQL.
    (knownLower.includes(name.toLowerCase()) && isAllowedSkill(name));
  const newName = namesToTrace(text).find((name) => !traced(name));
  if (newName) return fail(`adds the name "${newName}"`);

  return { ok: true, reason: null };
}
