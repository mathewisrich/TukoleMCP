import { writeFile } from "node:fs/promises";
import { checkDraft, entryHeadings, factsByEntry, type ResumeCheck } from "./draft-check.ts";
import { entriesOf, type MasterResume } from "./master.ts";
import { checkParse } from "./parse-check.ts";
import { pdfSession } from "./pdf.ts";
import { renderResume } from "./template.ts";
import { Vocabulary } from "./vocabulary.ts";
import { WritingStyle } from "../writing/style.ts";
import type { Profile } from "../store/facts.ts";
import { DATA } from "../data.ts";

/**
 * The tailored resume: the chat model rewords the user's bullets, and Tukole
 * checks every line against the user's own facts before it goes on a page. A
 * line that adds a number, a skill or a name the user's facts do not hold is
 * not used; the user's own wording is used in its place. The PDF is printed
 * with Tukole's own Chromium.
 */

interface Checkers {
  vocabulary: Vocabulary;
  writing: WritingStyle;
}

let checkers: Promise<Checkers> | null = null;
const loadCheckers = (): Promise<Checkers> => (checkers ??= Promise.all([Vocabulary.load(DATA.skillsFile), WritingStyle.load(DATA.writingFile)]).then(([vocabulary, writing]) => ({ vocabulary, writing })));

/** How Tukole helps write for the user (data/writing.json): the resume editor's method and the outreach method. */
export async function writingStyle(): Promise<WritingStyle> {
  return (await loadCheckers()).writing;
}

/** Fact-checks drafted lines against the user's resume and the rest of their facts. Nothing is saved. */
export async function checkLines(profile: Profile, lines: readonly { id: string; text: string }[]): Promise<ResumeCheck> {
  const { vocabulary, writing } = await loadCheckers();
  // The user's own skills lines count as known skills, so a skill they list is recognised wherever it is written.
  vocabulary.add(profile.master.skills.flatMap((s) => s.items).filter((s) => s.length >= 2 && s.length <= 40), "Your skills");
  // A line under a role's or project's own heading is a fact about that entry only.
  const entryOf = new Map(entriesOf(profile.master).flatMap((e) => e.bullets.map((b) => [b.id, e.id] as const)));
  const notes = profile.facts.filter((f) => !f.isPrivate).map((f) => ({ section: f.section, text: f.text, entry: entryOf.get(f.id) ?? null }));
  return checkDraft(profile.master, lines, {
    vocabulary,
    tells: (text, original) => writing.tells(text, original),
    facts: factsByEntry(entryHeadings(profile.master, (word) => vocabulary.knows(word)), notes),
  });
}

export interface Rendered {
  pages: number;
  parseProblems: string[];
  /** Each line on the page, with whether it is the user's wording or a checked rewording. */
  lines: { id: string; text: string; status: "yours" | "reworded" | "kept the user's wording"; why?: string }[];
  leftOutToFit: string[];
}

/**
 * The master resume with the lines that passed, the ones left out taken away. `check.lines` holds one result for
 * each written line, in the same order: each line is paired with its own result by position, so a line that failed
 * never borrows the pass of another line with the same id. A bullet written more than once keeps the user's wording.
 */
export function tailored(master: MasterResume, check: ResumeCheck, written: readonly { id: string; text: string }[], leaveOut: ReadonlySet<string>): { resume: MasterResume; lines: Rendered["lines"] } {
  const tries = new Map<string, { text: string; ok: boolean; why: string | null }[]>();
  written.forEach((w, i) => {
    const result = check.lines[i];
    const own = result !== undefined && result.id === w.id;
    const ok = own && result.ok;
    tries.set(w.id, [...(tries.get(w.id) ?? []), { text: w.text.trim(), ok, why: ok ? null : own && result.reason ? result.reason : "failed the fact check" }]);
  });
  const lines: Rendered["lines"] = [];
  const take = (bullets: readonly { id: string; text: string }[]): { id: string; text: string }[] =>
    bullets
      .filter((b) => !leaveOut.has(b.id))
      .map((b) => {
        const mine = tries.get(b.id) ?? [];
        const why = mine.length > 1 ? "it was written more than once, so which wording was meant is not known" : (mine[0]?.why ?? null);
        const text = mine.length === 1 && mine[0]!.ok ? mine[0]!.text : b.text;
        const reworded = text !== b.text;
        lines.push({ id: b.id, text, status: reworded ? "reworded" : why ? "kept the user's wording" : "yours", ...(why ? { why } : {}) });
        return { id: b.id, text };
      });
  const resume: MasterResume = {
    ...master,
    experience: master.experience.map((e) => ({ ...e, bullets: take(e.bullets) })).filter((e) => e.bullets.length > 0),
    projects: master.projects.map((p) => ({ ...p, bullets: take(p.bullets) })).filter((p) => p.bullets.length > 0),
  };
  return { resume, lines };
}

/** The bullet to leave out next when the page runs over: from the entry with the most bullets, its last; projects first. */
export function nextToDrop(resume: MasterResume): string | null {
  const entries = [...resume.projects, ...resume.experience].filter((e) => e.bullets.length > 1);
  const most = entries.reduce<(typeof entries)[number] | null>((best, e) => (!best || e.bullets.length > best.bullets.length ? e : best), null);
  return most?.bullets.at(-1)?.id ?? null;
}

const drop = (resume: MasterResume, id: string): MasterResume => ({
  ...resume,
  experience: resume.experience.map((e) => ({ ...e, bullets: e.bullets.filter((b) => b.id !== id) })),
  projects: resume.projects.map((p) => ({ ...p, bullets: p.bullets.filter((b) => b.id !== id) })),
});

/**
 * Prints the resume to one page with Tukole's Chromium. When it runs over, the least needed bullet is left out and
 * the page is printed again. The PDF and a picture of it are written to the given files.
 */
export async function renderPdf(start: MasterResume, lines: Rendered["lines"], pdfFile: string, pngFile: string): Promise<Rendered> {
  return pdfSession(async (render) => {
    let resume = start;
    const leftOutToFit: string[] = [];
    for (let tries = 0; ; tries++) {
      const out = await render(renderResume(resume));
      const over = out.pages > 1 ? nextToDrop(resume) : null;
      if (over === null || tries >= 12) {
        await writeFile(pdfFile, out.pdf);
        if (out.png.length > 0) await writeFile(pngFile, out.png);
        const kept = new Set([...resume.experience, ...resume.projects].flatMap((e) => e.bullets.map((b) => b.id)));
        return { pages: out.pages, parseProblems: checkParse(resume, out.text), lines: lines.filter((l) => kept.has(l.id)), leftOutToFit };
      }
      leftOutToFit.push(over);
      resume = drop(resume, over);
    }
  });
}
