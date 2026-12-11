import { writeFile } from "node:fs/promises";
import { checkDraft, entryHeadings, factsByEntry, type ResumeCheck } from "./draft-check.ts";
import type { MasterResume } from "./master.ts";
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
  const notes = profile.facts.filter((f) => !f.isPrivate).map((f) => ({ section: f.section, text: f.text }));
  return checkDraft(profile.master, lines, {
    vocabulary,
    tells: (text, original) => writing.tells(text, original),
    facts: factsByEntry(entryHeadings(profile.master), notes),
  });
}

export interface Rendered {
  pages: number;
  parseProblems: string[];
  /** Each line on the page, with whether it is the user's wording or a checked rewording. */
  lines: { id: string; text: string; status: "yours" | "reworded" | "kept the user's wording"; why?: string }[];
  leftOutToFit: string[];
}

/** The master resume with the lines that passed, the ones left out taken away. */
export function tailored(master: MasterResume, check: ResumeCheck, written: readonly { id: string; text: string }[], leaveOut: ReadonlySet<string>): { resume: MasterResume; lines: Rendered["lines"] } {
  const passed = new Map(written.filter((w) => check.lines.find((l) => l.id === w.id)?.ok).map((w) => [w.id, w.text.trim()]));
  const failed = new Map(check.lines.filter((l) => !l.ok).map((l) => [l.id, l.reason ?? "failed the fact check"]));
  const lines: Rendered["lines"] = [];
  const take = (bullets: readonly { id: string; text: string }[]): { id: string; text: string }[] =>
    bullets
      .filter((b) => !leaveOut.has(b.id))
      .map((b) => {
        const mine = passed.get(b.id);
        const reworded = mine !== undefined && mine !== b.text;
        lines.push({ id: b.id, text: reworded ? mine : b.text, status: reworded ? "reworded" : failed.has(b.id) ? "kept the user's wording" : "yours", ...(failed.has(b.id) ? { why: failed.get(b.id)! } : {}) });
        return { id: b.id, text: reworded ? mine : b.text };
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
