import { checkRewrite, holdsWord } from "./fact-check.ts";
import { entriesOf, type MasterResume } from "./master.ts";
import type { Vocabulary } from "./vocabulary.ts";

/** One drafted resume line, checked against the user's own bullet it rewords and their facts about the same work. */
export interface ResumeCheckLine {
  /** The id of the user's bullet the line rewords. */
  id: string;
  ok: boolean;
  /** Why it fails, when it does. */
  reason: string | null;
  /** The user's own wording of that bullet. Null when there is no such bullet. */
  original: string | null;
}

export interface ResumeCheck {
  checked: number;
  passed: number;
  failed: number;
  lines: ResumeCheckLine[];
}

/** Heading words too common to tie a fact to one role or project. */
const GENERIC = /^(software|engineer|engineering|developer|development|lead|senior|staff|full|stack|systems|data|infrastructure|contract|part|time|university|college|institute|school|office|group|team|remote|present)$/i;

/** The employer or product a heading names. */
const headingNames = (heading: string): string[] => (heading.match(/[A-Z][A-Za-z0-9]{3,}|[A-Z]{3,}\d*/g) ?? []).filter((n) => !GENERIC.test(n));
/** Product names written inside an entry's bullets: "LedgerLite", "PayFlow", "ACME". */
const PRODUCT = /\b[A-Z][a-z]+[A-Z][A-Za-z]+\b|\b[A-Z]{4,}\b/g;

/**
 * For each role and project in the user's resume, the names a fact must mention to belong to it: the employer or
 * product in its heading, and product names written in its bullets. A skill ("TypeScript") names no one piece of
 * work, and neither does a word written in the bullets of two entries.
 */
export function entryHeadings(master: MasterResume, isSkill: (word: string) => boolean = () => false): Map<string, string[]> {
  const entries = [
    ...master.experience.map((e) => ({ id: e.id, heading: e.org, bullets: e.bullets })),
    ...master.projects.map((p) => ({ id: p.id, heading: p.name, bullets: p.bullets })),
  ];
  const products = entries.map((e) => new Set(e.bullets.flatMap((b) => b.text.match(PRODUCT) ?? []).filter((n) => !GENERIC.test(n) && !isSkill(n))));
  const inOneEntry = (name: string): boolean => products.filter((p) => p.has(name)).length === 1;
  return new Map(entries.map((e, i) => [e.id, [...new Set([...headingNames(e.heading), ...[...products[i]!].filter(inOneEntry)])]]));
}

/**
 * Shares the user's other facts out among their roles and projects. A line written under a role's or project's
 * own heading (`entry`) belongs to that entry alone. Any other fact belongs to an entry only when it names that
 * employer or product as a whole word, so nothing crosses from one piece of work to another. At most six an entry.
 */
export function factsByEntry(headings: ReadonlyMap<string, string[]>, facts: readonly { section: string; text: string; entry?: string | null }[]): Map<string, string[]> {
  const byEntry = new Map<string, string[]>([...headings.keys()].map((id) => [id, []]));
  const add = (id: string, text: string): void => {
    const list = byEntry.get(id);
    if (list && list.length < 6 && text.length > 30) list.push(text.slice(0, 320));
  };
  for (const fact of facts) {
    if (fact.entry) {
      add(fact.entry, fact.text);
      continue;
    }
    const where = `${fact.section}\n${fact.text}`;
    for (const [id, names] of headings) if (names.some((n) => holdsWord(where, n))) add(id, fact.text);
  }
  return byEntry;
}

export interface DraftCheckDeps {
  vocabulary: Vocabulary;
  /** Giveaways of machine-written text that the user's own wording does not have. */
  tells: (text: string, original: string) => string[];
  /** The user's other facts about each role or project, by entry id. */
  facts?: ReadonlyMap<string, string[]>;
}

/**
 * Checks resume lines drafted outside Tukole (by the chat model in the user's own app) before any of them is
 * used. Each line must reword one bullet of the user's resume, and may not add a number, a skill or a name that
 * the bullet, its role or the user's facts about that work do not contain. Nothing is saved.
 */
export function checkDraft(master: MasterResume, lines: readonly { id: string; text: string }[], deps: DraftCheckDeps): ResumeCheck {
  const entries = entriesOf(master);
  const skillsText = master.skills.map((s) => s.items.join(", ")).join("\n");
  const checked = lines.map((line): ResumeCheckLine => {
    const entry = entries.find((e) => e.bullets.some((b) => b.id === line.id));
    const original = entry?.bullets.find((b) => b.id === line.id);
    if (!entry || !original) {
      return { id: line.id, ok: false, reason: `there is no bullet called ${line.id} in the user's resume; every line must reword one of the user's own bullets`, original: null };
    }
    const text = line.text.trim();
    if (text === original.text) return { id: line.id, ok: true, reason: null, original: original.text };
    const check = checkRewrite(text, {
      source: original.text,
      entryContext: `${entry.context}\n${skillsText}`,
      vocabulary: deps.vocabulary,
      facts: (deps.facts?.get(entry.id) ?? []).join("\n"),
    });
    if (!check.ok) return { id: line.id, ok: false, reason: check.reason, original: original.text };
    const tells = deps.tells(text, original.text);
    if (tells.length > 0) return { id: line.id, ok: false, reason: `reads as machine-written (${tells.join(", ")})`, original: original.text };
    return { id: line.id, ok: true, reason: null, original: original.text };
  });
  const passed = checked.filter((l) => l.ok).length;
  return { checked: checked.length, passed, failed: checked.length - passed, lines: checked };
}
