import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { pdfSession, readPdf } from "../resume/pdf.ts";
import { renderResume } from "../resume/template.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { parseFacts, shareableFacts, type Profile } from "./facts.ts";
import { proposeFacts } from "./facts-import.ts";

/** Resumes in common layouts, printed to PDF from the HTML beside them (resume/fixtures/render.ts). All made up. */
const CORPUS = path.join(import.meta.dirname, "../resume/fixtures/import");

const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The words a page shows, from its HTML: tags, styles and the title left out. */
function shownText(html: string): string {
  const body = html.replace(/<head>[\s\S]*?<\/head>/i, " ").replace(/<[^>]+>/g, " ");
  return squash(body.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'));
}

/** Each list item and paragraph of a page, whole, with a typed bullet taken off its front. */
function sourceItems(html: string): Set<string> {
  const items = [...html.matchAll(/<(li|p)\b[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => shownText(m[2]!).replace(/^[•–-]\s*/, ""));
  return new Set(items);
}

/** Every piece of a profile that came from the resume: headings' pieces, bullets, other facts and contact details. */
function importedPieces(p: Profile): string[] {
  return [
    ...Object.values(p.contact),
    ...p.master.experience.flatMap((e) => [e.title, e.org, e.dates, e.location]),
    ...p.master.projects.flatMap((e) => [e.name, ...e.stack.split(", ")]),
    ...p.master.education.flatMap((e) => [e.school, e.degree, e.dates, e.location]),
    ...p.master.skills.flatMap((s) => [s.label, ...s.items].filter((x) => x !== "Skills")),
    ...p.facts.map((f) => f.text),
  ].filter((piece) => piece !== "");
}

async function importPdf(name: string): Promise<{ profile: Profile; html: string; markdown: string }> {
  const { text } = await readPdf(await readFile(path.join(CORPUS, `${name}.pdf`)));
  const { markdown } = proposeFacts(text, "2026-12-11");
  return { profile: parseFacts(markdown), html: await readFile(path.join(CORPUS, `${name}.html`), "utf8"), markdown };
}

type Role = [title: string, org: string, dates: string, location: string, bullets: number];
type Project = [name: string, stack: string, bullets: number];
type School = [school: string, degree: string, dates: string, location: string];

const LAYOUTS: Record<string, { work: Role[]; projects: Project[]; education: School[]; skills: string[] }> = {
  // A sidebar (contact, skills, education) beside the main column; square CSS bullets that wrap.
  "two-column": {
    work: [
      ["Staff Software Engineer", "Northwind", "Mar 2021 - Present", "Remote", 2],
      ["Software Engineer", "Sample Labs", "Jun 2016 - Feb 2021", "Denver, CO", 2],
    ],
    projects: [["queue-lens", "", 1]],
    education: [["State University", "B.S. Computer Science", "2012 - 2016", ""]],
    skills: ["Kafka", "Terraform"],
  },
  // Bullets typed as characters, "•" with a hanging indent and "–"; "Title, Company" with the dates on the right.
  "typed-bullets": {
    work: [
      ["Senior Software Engineer", "Acme Pay", "Jun 2021 – Present", "Remote", 2],
      ["Software Engineer", "Beta Labs", "Aug 2018 – May 2021", "Austin, TX", 2],
    ],
    projects: [],
    education: [["State University", "B.S. Computer Science", "2014 – 2018", ""]],
    skills: ["Go", "Terraform"],
  },
  // A table per role: the company and place first, then the title and dates; "▸" bullets drawn by CSS as characters.
  "company-first": {
    work: [
      ["Senior Data Engineer", "Example Company", "01/2022 – Present", "Austin, TX", 2],
      ["Data Engineer", "Delta AI", "01/2019 – 12/2021", "Remote", 1],
    ],
    projects: [],
    education: [["State University", "M.S. Data Science", "2017 – 2018", "Austin, TX"]],
    skills: ["dbt"],
  },
  // A student's resume: education first with its GPA, a summer internship, a bold title and italic school on one line.
  "education-first": {
    work: [
      ["Software Engineering Intern", "Sample Labs", "Summer 2025", "Austin, TX", 2],
      ["Teaching Assistant", "State University", "Jan 2024 – Dec 2024", "", 1],
    ],
    projects: [
      ["TaskTrail", "React, Node.js, Postgres", 1],
      ["RouteFinder", "Python", 1],
    ],
    education: [["State University", "Bachelor of Science in Computer Science", "Aug 2023 – May 2027", "Austin, TX"]],
    skills: ["Java", "Git"],
  },
  // Letter-spaced capital headings, icons in the contact line, a wrapped summary, "Title · Company".
  modern: {
    work: [
      ["Machine Learning Engineer", "Delta AI", "Feb 2022 – Present", "New York, NY", 2],
      ["Data Scientist", "Acme Pay", "Jul 2019 – Jan 2022", "Remote", 1],
    ],
    projects: [["tabular-probe", "Python, PyTorch", 1]],
    education: [["State University", "M.S. Statistics", "2017 – 2019", ""]],
    skills: ["PyTorch", "Spark"],
  },
  // Each role on one line, "Title | Company | Dates | Place", with "- " bullets and a "Projects & Open Source" heading.
  pipes: {
    work: [
      ["Platform Engineer", "Northwind", "Jan 2023 – Present", "Remote", 2],
      ["Systems Administrator", "Beta Labs", "2019 – 2022", "Austin, TX", 1],
    ],
    projects: [["cachectl", "Go", 1]],
    education: [["Example College", "A.S. Computer Networking", "2017 – 2019", ""]],
    skills: ["Ansible"],
  },
};

for (const [name, want] of Object.entries(LAYOUTS)) {
  test(`a PDF resume in the "${name}" layout is proposed as it reads, every line copied from it`, async () => {
    const { profile, html, markdown } = await importPdf(name);
    const { master, contact } = profile;
    assert.deepEqual(
      master.experience.map((e) => [e.title, e.org, e.dates, e.location, e.bullets.length]),
      want.work,
      markdown,
    );
    assert.deepEqual(
      master.projects.map((p) => [p.name, p.stack, p.bullets.length]),
      want.projects,
      markdown,
    );
    assert.deepEqual(
      master.education.map((e) => [e.school, e.degree, e.dates, e.location]),
      want.education,
      markdown,
    );
    const skills = master.skills.flatMap((s) => s.items);
    for (const skill of want.skills) assert.ok(skills.includes(skill), `${skill} in ${JSON.stringify(skills)}`);
    assert.equal(contact["full_name"], "Test Candidate");
    assert.equal(contact["email"], "test@example.com");
    assert.equal(contact["phone"], "555-555-0100");
    assert.deepEqual(profile.notes, [], markdown);
    // Nothing is made up: every piece is words the page shows, and every bullet is one whole item of the page.
    const shown = shownText(html);
    for (const piece of importedPieces(profile)) assert.ok(shown.includes(squash(piece)), `"${piece}" is not on the page`);
    const items = sourceItems(html);
    for (const e of [...master.experience, ...master.projects]) for (const b of e.bullets) assert.ok(items.has(squash(b.text)), `"${b.text}" is not a whole item of the page`);
  });
}

test("Tukole's own printed resume reads back as the facts it was printed from", async () => {
  // classic.pdf is template.ts filled from classic.md: CSS bullets (one wraps), dates on the right, small capitals.
  const { profile, markdown } = await importPdf("classic");
  const source = parseFacts(await readFile(path.join(CORPUS, "classic.md"), "utf8")).master;
  const shape = (p: Profile["master"]) => ({
    experience: p.experience.map((e) => [e.title, e.org, e.dates, e.location, e.bullets.map((b) => b.text)]),
    projects: p.projects.map((e) => [e.name, e.stack, e.bullets.map((b) => b.text)]),
    education: p.education,
    skills: p.skills,
  });
  assert.deepEqual(shape(profile.master), shape(source), markdown);
  assert.deepEqual(profile.master.basics, source.basics);
});

test("Tukole's resume template, printed now, reads back as the facts it was printed from", { skip: NO_BROWSER }, async () => {
  const source = parseFacts(SAMPLE_FACTS).master;
  const text = await pdfSession(async (render) => (await render(renderResume(source))).text);
  const back = parseFacts(proposeFacts(text, "2026-12-11").markdown).master;
  assert.deepEqual(
    back.experience.map((e) => [e.title, e.org, e.dates, e.location, e.bullets.map((b) => b.text)]),
    source.experience.map((e) => [e.title, e.org, e.dates, e.location, e.bullets.map((b) => b.text)]),
  );
  assert.deepEqual(
    back.projects.map((p) => [p.name, p.stack, p.bullets.map((b) => b.text)]),
    source.projects.map((p) => [p.name, p.stack, p.bullets.map((b) => b.text)]),
  );
  assert.deepEqual(back.education, source.education);
});

test("a street address on a resume is kept private: a form answer, never a fact the model sees", async () => {
  const { profile } = await importPdf("typed-bullets");
  assert.equal(profile.answers.get("home_address")?.value, "100 Example Street");
  assert.ok(profile.privateAnswers.has("home_address"));
  assert.doesNotMatch(JSON.stringify(shareableFacts(profile.facts)), /Example Street/);
  assert.doesNotMatch(JSON.stringify(profile.contact), /Example Street/);
});

test("a resume's text is proposed as a facts file, every line copied from it, visa lines marked private", () => {
  const resume = `Test Candidate
test@example.com | 555-555-0100 | Austin, TX | github.com/test-candidate

EXPERIENCE
Senior Engineer
Acme Pay                Jan 2023 - Present
- Built a retry service in Go that cut failed card payments by 25%.
- Led the move of 40 services to Kubernetes.

Engineer, Beta Labs, 2020 - 2022, Austin, TX
- Built a fraud model in Python that caught 3x more bad charges.

PROJECTS
LedgerLite
- Open source double-entry ledger used by 300 small shops.

EDUCATION
State University, B.S. Computer Science, 2016 - 2020

SKILLS
Go, Python, TypeScript, Kubernetes

ADDITIONAL
- Authorized to work in the US; will need H-1B sponsorship.
`;
  const { markdown, counts } = proposeFacts(resume, "2026-12-11");
  assert.equal(counts.work, 2, markdown);
  assert.equal(counts.projects, 1, markdown);
  assert.equal(counts.education, 1, markdown);
  assert.ok(counts.markedPrivate >= 1, markdown);
  const p = parseFacts(markdown);
  assert.equal(p.contact["full_name"], "Test Candidate");
  assert.equal(p.contact["email"], "test@example.com");
  assert.equal(p.master.experience[0]!.org, "Acme Pay");
  assert.equal(p.master.experience[0]!.bullets.length, 2);
  // One line holding the title, the company, the dates and the place is split into them.
  const beta = p.master.experience[1]!;
  assert.deepEqual([beta.title, beta.org, beta.dates, beta.location], ["Engineer", "Beta Labs", "2020 - 2022", "Austin, TX"]);
  // Every bullet is a line of the resume, word for word.
  for (const e of [...p.master.experience, ...p.master.projects]) for (const b of e.bullets) assert.ok(resume.includes(b.text), b.text);
  assert.doesNotMatch(JSON.stringify(shareableFacts(p.facts)), /H-1B/);
});

test("pasted heading lines with one space between their pieces are split: dates off the title, the place off the company", () => {
  // Text copied out of a PDF viewer keeps one space where the page had a wide gap.
  const resume = `Test Candidate
test@example.com

Experience
Senior Engineer Jan 2023 - Present
Acme Pay New York, NY
- Built a retry service in Go.
Engineer Intern Summer 2021
Beta Labs Austin, TX
- Built a fraud model in Python.
`;
  const p = parseFacts(proposeFacts(resume, "2026-12-11").markdown);
  assert.deepEqual(
    p.master.experience.map((e) => [e.title, e.org, e.dates, e.location]),
    [
      ["Senior Engineer", "Acme Pay", "Jan 2023 - Present", "New York, NY"],
      ["Engineer Intern", "Beta Labs", "Summer 2021", "Austin, TX"],
    ],
  );
});

test("a school named with \"at\" keeps its whole name", () => {
  const resume = `Test Candidate
test@example.com | Austin, TX

Education
University of Texas at Austin
B.S. Computer Science, 2017 - 2021

Experience
Software Engineer at Example Company, Jan 2023 - Present
- Built a payments retry service in Go.
`;
  const p = parseFacts(proposeFacts(resume, "2026-12-11").markdown);
  assert.equal(p.master.education[0]!.school, "University of Texas at Austin");
  assert.equal(p.master.education[0]!.degree, "B.S. Computer Science");
  // A work line still splits "Title at Company".
  assert.deepEqual([p.master.experience[0]!.title, p.master.experience[0]!.org], ["Software Engineer", "Example Company"]);
});
