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

  const sourceNumbers = new Set([...numbersIn(ctx.source), ...numbersIn(facts)]);
  const newNumber = numbersIn(text).find((n) => !sourceNumbers.has(n));
  if (newNumber) return fail(`adds the number "${newNumber}"`);

  const allowedSkills = new Set(ctx.vocabulary.names(`${ctx.entryContext}\n${facts}`));
  const newSkill = ctx.vocabulary.names(text).find((skill) => !allowedSkills.has(skill));
  if (newSkill) return fail(`adds the skill "${newSkill}"`);

  const known = `${ctx.entryContext}\n${facts}`.toLowerCase();
  const newName = namesIn(text).find((name) => !known.includes(name.toLowerCase()));
  if (newName) return fail(`adds the name "${newName}"`);

  return { ok: true, reason: null };
}
