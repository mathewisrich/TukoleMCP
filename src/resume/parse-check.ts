import type { MasterResume } from "./master.ts";

/**
 * Checks that a resume's PDF reads back correctly: the name, the contact
 * details, every section heading in order, and the opening of every bullet
 * must all be present in the extracted text, in the order they were written.
 * A resume that fails this would be garbled in an applicant tracking system.
 */

const squash = (text: string): string => text.replace(/­/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/** The first few words of a bullet: enough to find it, short enough to survive line wrapping. */
const opening = (text: string): string => squash(text).split(" ").slice(0, 5).join(" ");

export function checkParse(resume: MasterResume, pdfText: string): string[] {
  const haystack = squash(pdfText);
  const problems: string[] = [];
  let cursor = 0;

  const expectInOrder = (label: string, needle: string): void => {
    const at = haystack.indexOf(squash(needle), cursor);
    if (at === -1) {
      problems.push(haystack.includes(squash(needle)) ? `${label} is out of order` : `${label} is missing`);
      return;
    }
    cursor = at;
  };

  expectInOrder("the name", resume.basics.name);
  for (const contact of [...(resume.basics.location ? [resume.basics.location] : []), ...resume.basics.contacts]) {
    if (!haystack.includes(squash(contact))) problems.push(`contact "${contact}" is missing`);
  }

  const education = (): void => {
    expectInOrder('the "Education" heading', "Education");
    for (const e of resume.education) expectInOrder(`school "${e.school}"`, e.school);
  };
  if (resume.educationFirst) education();

  expectInOrder('the "Experience" heading', "Experience");
  for (const e of resume.experience) {
    expectInOrder(`role "${e.title}"`, e.title);
    for (const b of e.bullets) expectInOrder(`bullet ${b.id}`, opening(b.text));
  }

  if (resume.projects.length > 0) {
    expectInOrder('the "Projects" heading', "Projects");
    for (const p of resume.projects) {
      expectInOrder(`project "${p.name}"`, p.name);
      for (const b of p.bullets) expectInOrder(`bullet ${b.id}`, opening(b.text));
    }
  }

  expectInOrder('the "Technical Skills" heading', "Technical Skills");
  for (const s of resume.skills) expectInOrder(`skills line "${s.label}"`, `${s.label}:`);
  if (!resume.educationFirst) education();

  return problems;
}
