import { checkRewrite } from "./fact-check.ts";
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

/** The names that tie a fact to one role or project: the employer or product, and product names written in its bullets. */
function namesOf(heading: string, bullets: { text: string }[]): string[] {
  const fromHeading = heading.match(/[A-Z][A-Za-z0-9]{3,}|[A-Z]{3,}\d*/g) ?? [];
  // Product names written inside the bullets: "LedgerLite", "PayFlow", "ACME".
  const fromBullets = bullets.flatMap((b) => b.text.match(/\b[A-Z][a-z]+[A-Z][A-Za-z]+\b|\b[A-Z]{4,}\b/g) ?? []);
  return [...new Set([...fromHeading, ...fromBullets])].filter((n) => !GENERIC.test(n));
}

/** For each role and project in the user's resume, the names a fact must mention to belong to it. */
export function entryHeadings(master: MasterResume): Map<string, string[]> {
  return new Map<string, string[]>([
    ...master.experience.map((e) => [e.id, namesOf(e.org, e.bullets)] as const),
    ...master.projects.map((p) => [p.id, namesOf(p.name, p.bullets)] as const),
  ]);
}

/**
 * Shares the user's other facts out among their roles and projects. A fact belongs to an entry only when it
 * names that employer or product, so nothing crosses from one piece of work to another. At most six an entry.
 */
export function factsByEntry(headings: ReadonlyMap<string, string[]>, facts: readonly { section: string; text: string }[]): Map<string, string[]> {
  const byEntry = new Map<string, string[]>([...headings.keys()].map((id) => [id, []]));
  for (const fact of facts) {
    const where = `${fact.section} ${fact.text}`.toLowerCase();
    for (const [id, names] of headings) {
      const list = byEntry.get(id)!;
      if (list.length < 6 && fact.text.length > 30 && names.some((n) => where.includes(n.toLowerCase()))) list.push(fact.text.slice(0, 320));
    }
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
