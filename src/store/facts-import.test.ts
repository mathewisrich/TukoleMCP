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

async function importPdf(name: string): Promise<{ profile: Profile; html: string; markdown: string; toCheck: string[] }> {
  const { text } = await readPdf(await readFile(path.join(CORPUS, `${name}.pdf`)));
  const { markdown, toCheck } = proposeFacts(text, "2026-12-11");
  return { profile: parseFacts(markdown), html: await readFile(path.join(CORPUS, `${name}.html`), "utf8"), markdown, toCheck };
}

type Role = [title: string, org: string, dates: string, location: string, bullets: number];
type Project = [name: string, stack: string, bullets: number];
type School = [school: string, degree: string, dates: string, location: string];
/** What a layout should read as. `contact` is [name, phone, location] when they differ from the usual. */
interface Layout {
  work: Role[];
  projects: Project[];
  education: School[];
  skills: string[];
  contact?: [name: string, phone: string, location: string];
  /** What the import should ask the user to check, in order. */
  check?: string[];
}

const LAYOUTS: Record<string, Layout> = {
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
  // Finance, US: "Title, Company, City, ST" in one line with the dates on the right, a three-word company, and a
  // degree before its school.
  "finance-us": {
    work: [
      ["Senior Financial Analyst", "Lakeshore Health Partners", "March 2017 – Present", "Chicago, IL", 2],
      ["Financial Analyst", "Midwest Grain Cooperative", "June 2011 – February 2017", "Peoria, IL", 1],
      ["Staff Accountant", "Brightline Insurance", "Aug. 2008 – May 2011", "Normal, IL", 1],
    ],
    projects: [],
    education: [["Central Illinois University", "B.S. in Accounting", "2008", "Normal, IL"]],
    skills: ["Oracle Hyperion"],
    contact: ["Test Candidate", "555-555-0100", "Chicago, IL"],
  },
  // Nursing, UK, two columns: "Company — City", a county after the town, "Part-time" with the title, a sidebar whose
  // skills wrap after commas. One town Tukole does not know is kept with its company for the user to check.
  "nursing-uk": {
    work: [
      ["Senior Staff Nurse", "Riverside NHS Foundation Trust", "Sept 2019 – Present", "Leeds", 2],
      ["Staff Nurse, Part-time", "Meadowbank Hospital", "Jan 2016 – Aug 2019", "Wetherby, West Yorkshire", 1],
      ["Healthcare Assistant", "Greenway Care Homes Ltd — Harrogate", "Jun 2013 – Dec 2015", "", 1],
    ],
    projects: [],
    education: [["Example Northern University", "BSc (Hons) Adult Nursing", "2013 – 2016", ""]],
    skills: ["NEWS2", "mentoring students"],
    contact: ["Test Candidate", "+44 555 555 0100", "Leeds, UK"],
    check: [
      'Work: Tukole could not tell which part of "Greenway Care Homes Ltd — Harrogate" is the company and which is the place or team, so it kept them together as the company.',
    ],
  },
  // Sales, Canada: "Company | City, Province", a province written out, a place of three parts, "Ltd." in a name.
  "sales-canada": {
    work: [
      ["Account Executive", "Northern Office Supply", "Jan 2020 – Present", "Toronto, ON", 2],
      ["Territory Sales Representative", "Prairie Farm Equipment Ltd.", "05/2016 – 12/2019", "Regina, Saskatchewan", 1],
      ["Inside Sales Associate", "Maple Example Telecom", "2014 – 2016", "Halifax, NS, Canada", 1],
    ],
    projects: [],
    education: [["University of the Prairies", "Bachelor of Commerce, Marketing", "2010 – 2014", "Winnipeg, MB"]],
    skills: ["Salesforce", "French"],
    contact: ["Test Candidate", "555-555-0100", "Toronto, ON"],
  },
  // Teaching, India, two columns: "Curriculum Vitae" over the name, "Till Date", a city with no state, a school's
  // name wrapped after its comma, and personal details that stay private.
  "teaching-india": {
    work: [
      ["Post Graduate Teacher (Mathematics)", "Example Public School", "June 2018 – Till Date", "Bengaluru, Karnataka", 2],
      ["Trained Graduate Teacher", "Example Vidyalaya", "Jul 2014 – May 2018", "Mysuru", 1],
    ],
    projects: [],
    education: [
      ["Example University", "M.Sc. Mathematics", "2012 – 2014", "Mysuru"],
      ["Example College of Education", "B.Ed.", "2011 – 2012", "Mysuru"],
    ],
    skills: ["GeoGebra", "Excel"],
    contact: ["TEST CANDIDATE", "+91 555 555 0100", "Bengaluru, Karnataka"],
  },
  // Retail, Nigeria: the company, its place and the dates each on a line, "– Date" for a job held now, states written
  // "Rivers State", and referees kept private.
  "retail-nigeria": {
    work: [
      ["Store Manager", "Example Mart Limited", "January 2019 – Date", "Ikeja, Lagos", 2],
      ["Assistant Store Manager", "Example Mart Limited", "Feb. 2016 – Dec. 2018", "Abuja", 1],
      ["Sales Attendant", "Bright Example Stores", "March 2013 – December 2015", "Port Harcourt, Rivers State", 1],
    ],
    projects: [],
    education: [["Example University", "B.Sc. Business Administration", "2012", "Ibadan"]],
    skills: ["Inventory control"],
    contact: ["Test Candidate", "+234 555 555 0100", "Ikeja, Lagos"],
  },
};

for (const [name, want] of Object.entries(LAYOUTS)) {
  test(`a PDF resume in the "${name}" layout is proposed as it reads, every line copied from it`, async () => {
    const { profile, html, markdown, toCheck } = await importPdf(name);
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
    // Skills listed a few to a line (the sidebar of "two-column") are one group, not a "Skills" line each.
    assert.equal(new Set(master.skills.map((s) => s.label)).size, master.skills.length, JSON.stringify(master.skills));
    const [fullName, phone, location] = want.contact ?? ["Test Candidate", "555-555-0100", undefined];
    assert.equal(contact["full_name"], fullName);
    assert.equal(contact["email"], "test@example.com");
    assert.equal(contact["phone"], phone);
    if (location !== undefined) assert.equal(contact["location"], location);
    assert.deepEqual(profile.notes, [], markdown);
    assert.deepEqual(toCheck, want.check ?? [], markdown);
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

test("a heading written with commas keeps a company of three words and finds the city and state at the end", () => {
  // As pasted from a word processor: "Title, Company, City, ST", and a degree before its school on one line.
  const resume = `Test Candidate
Chicago, IL | test@example.com | 555-555-0100

Experience
Senior Financial Analyst, Lakeshore Health Partners, Chicago, IL
March 2017 - Present
- Run the annual budget for 12 clinics.
Staff Accountant, Brightline Insurance, Peoria, IL
August 2008 - May 2011
- Handled accounts payable.

Education
B.S. in Accounting, Illinois State University, 2008
`;
  const p = parseFacts(proposeFacts(resume, "2026-12-11").markdown);
  assert.deepEqual(
    p.master.experience.map((e) => [e.title, e.org, e.dates, e.location]),
    [
      ["Senior Financial Analyst", "Lakeshore Health Partners", "March 2017 - Present", "Chicago, IL"],
      ["Staff Accountant", "Brightline Insurance", "August 2008 - May 2011", "Peoria, IL"],
    ],
  );
  assert.deepEqual(
    p.master.education.map((e) => [e.school, e.degree, e.dates, e.location]),
    [["Illinois State University", "B.S. in Accounting", "2008", ""]],
  );
  assert.equal(p.contact["location"], "Chicago, IL");
});

test("dates in brackets after the place leave the company and the place clean", () => {
  const resume = `Test Candidate
Chicago, IL | test@example.com | 555-555-0100

Experience
Senior Financial Analyst at Lakeshore Health Partners, Chicago, IL (2017 - Present)
- Run the annual budget for 12 clinics.
Financial Analyst at Midwest Grain Cooperative, Peoria, IL [June 2011 - February 2017]
- Prepared month-end reports.
`;
  const proposal = proposeFacts(resume, "2026-12-11");
  const p = parseFacts(proposal.markdown);
  assert.deepEqual(
    p.master.experience.map((e) => [e.title, e.org, e.dates, e.location]),
    [
      ["Senior Financial Analyst", "Lakeshore Health Partners", "2017 - Present", "Chicago, IL"],
      ["Financial Analyst", "Midwest Grain Cooperative", "June 2011 - February 2017", "Peoria, IL"],
    ],
  );
  assert.deepEqual(proposal.toCheck, []);
});

const TODAY = "2026-12-11";

/** For each Work or Education heading of a proposal, in order, whether a Check note sits under it. */
function checkedHeadings(markdown: string, kind: "Work" | "Education"): boolean[] {
  const lines = markdown.split("\n");
  return lines.flatMap((line, i) => (line.startsWith(`## ${kind}:`) ? [lines[i + 1]?.startsWith("<!-- Check:") === true] : []));
}

for (const name of [...Object.keys(LAYOUTS), "classic"]) {
  test(`the "${name}" resume copied out of a PDF viewer, wide gaps now single spaces, reads the same or is marked to check`, async () => {
    const { text } = await readPdf(await readFile(path.join(CORPUS, `${name}.pdf`)));
    const fromPdf = parseFacts(proposeFacts(text, TODAY).markdown).master;
    const pasted = proposeFacts(text.replace(/\t/g, " "), TODAY);
    const back = parseFacts(pasted.markdown).master;
    const shape = (e: { title?: string; org?: string; school?: string; degree?: string; dates: string; location: string }) => [e.title ?? e.school, e.org ?? e.degree, e.dates, e.location];
    for (const [kind, from, got] of [
      ["Work", fromPdf.experience, back.experience],
      ["Education", fromPdf.education, back.education],
    ] as const) {
      assert.equal(got.length, from.length, pasted.markdown);
      const marked = checkedHeadings(pasted.markdown, kind);
      got.forEach((entry, i) => {
        if (!marked[i]) assert.deepEqual(shape(entry), shape(from[i]!), `${kind} ${i + 1} changed with no Check note:\n${pasted.markdown}`);
      });
    }
  });
}

type TextResume = {
  work: [title: string, org: string, dates: string, location: string][];
  education: School[];
  contact: [name: string, phone: string, location: string];
  check: string[];
  facts?: string[];
};

/** Resumes as people paste them, and as a chat app passes on a file attached in the chat. All made up. */
const TEXTS: Record<string, TextResume> = {
  // Finance, US, as a tester pasted it from a word processor: "Title, Company, City, ST" over the dates.
  "finance-commas": {
    work: [
      ["Senior Financial Analyst", "Lakeshore Health Partners", "March 2017 - Present", "Chicago, IL"],
      ["Financial Analyst", "Midwest Grain Cooperative", "June 2011 - February 2017", "Peoria, IL"],
      ["Staff Accountant", "Brightline Insurance", "August 2008 - May 2011", "Normal, IL"],
    ],
    education: [["Illinois State University", "B.S. in Accounting", "2008", ""]],
    contact: ["Test Candidate", "555-555-0100", "Chicago, IL"],
    check: [],
  },
  // Nursing, US: credentials after the name, and the company, "City, ST" and the dates each on a line of their own.
  "nursing-own-lines": {
    work: [
      ["Charge Nurse", "Mercy Example Medical Center", "05/2020 – Present", "Cedar Rapids, IA"],
      ["Registered Nurse", "Example Valley Hospital", "06/2016 – 04/2020", "Iowa City, IA"],
    ],
    education: [["Example State University", "Bachelor of Science in Nursing", "2012 – 2016", "Ames, IA"]],
    contact: ["Test Candidate", "555-555-0100", ""],
    check: [],
    facts: ["RN, BSN", "Registered Nurse, Iowa Board of Nursing, 2016"],
  },
  // Sales, UK: "Curriculum Vitae" over a name in capitals, "Company — City", "2015 to 2019", and a town Tukole does
  // not know written after the company with a comma, which the user checks.
  "sales-uk-dashes": {
    work: [
      ["Area Sales Manager", "Example Building Supplies Ltd", "Sept 2019 – Present", "Leeds"],
      ["Sales Representative", "Harbor Timber, Wetherby", "2015 to 2019", ""],
    ],
    education: [["Example University", "BA (Hons) Business Management", "2011 – 2014", ""]],
    contact: ["TEST CANDIDATE", "+44 555 555 0100", "Wetherby, West Yorkshire"],
    check: ['Work: Tukole could not tell which part of "Harbor Timber, Wetherby" is the company and which is the place or team, so it kept them together as the company.'],
  },
  // Teaching, US: "Title | Company | City, ST | Dates" on one line, and "Since August 2019".
  "teaching-pipes": {
    work: [
      ["Third Grade Teacher", "Example Unified School District", "Since August 2019", "Fresno, CA"],
      ["Student Teacher", "Sunnyside Example Elementary", "Jan 2019 – May 2019", "Clovis, CA"],
    ],
    education: [
      ["Example State University", "Multiple Subject Teaching Credential", "2019", ""],
      ["Example State University", "B.A. Liberal Studies", "2014 – 2018", ""],
    ],
    contact: ["Test Candidate", "555-555-0100", "Fresno, CA"],
    check: [],
  },
  // Retail, US, as a chat app writes out a resume file attached in the chat: Markdown headings, bold and italics,
  // links, a rule, "*" bullets and "Inc." after a comma.
  "retail-chat": {
    work: [
      ["Store Manager", "Example Outfitters", "April 2018 – Present", "Phoenix, AZ"],
      ["Assistant Store Manager", "Desert Example Goods, Inc.", "Jan. 2014 – Mar. 2018", "Mesa, AZ"],
    ],
    education: [["Example Community College", "Associate of Applied Science, Business Management", "2013", "Tempe, AZ"]],
    contact: ["Test Candidate", "555-555-0100", "Phoenix, AZ"],
    check: [],
  },
};

for (const [name, want] of Object.entries(TEXTS)) {
  test(`a pasted resume, "${name}", is proposed as it reads, every piece copied from it`, async () => {
    const source = await readFile(path.join(CORPUS, `${name}.txt`), "utf8");
    const { markdown, toCheck } = proposeFacts(source, TODAY);
    const profile = parseFacts(markdown);
    const { master, contact } = profile;
    assert.deepEqual(master.experience.map((e) => [e.title, e.org, e.dates, e.location]), want.work, markdown);
    assert.deepEqual(master.education.map((e) => [e.school, e.degree, e.dates, e.location]), want.education, markdown);
    assert.deepEqual([contact["full_name"], contact["email"], contact["phone"], contact["location"] ?? ""], [want.contact[0], "test@example.com", want.contact[1], want.contact[2]]);
    assert.deepEqual(toCheck, want.check, markdown);
    assert.deepEqual(profile.notes, [], markdown);
    for (const fact of want.facts ?? []) assert.ok(profile.facts.some((f) => f.text === fact), `${fact}\n${markdown}`);
    // Nothing is made up: every piece is words of the text, and every bullet a whole line of it.
    const shown = squash(source);
    for (const piece of importedPieces(profile)) assert.ok(shown.includes(squash(piece)), `"${piece}" is not in the text`);
    for (const e of master.experience) for (const b of e.bullets) assert.ok(source.split("\n").some((line) => line.endsWith(b.text)), b.text);
    // Every role has its bullets: none was lost to a heading line, and no heading line became a bullet.
    assert.ok(master.experience.every((e) => e.bullets.length > 0), markdown);
  });
}

/** One role read from a heading line written by itself under "Experience", with what the user is asked to check. */
function oneRole(heading: string): { role: string[]; check: string[] } {
  const { markdown, toCheck } = proposeFacts(`Test Candidate\ntest@example.com\n\nExperience\n${heading}\n- Did the work.\n`, TODAY);
  const e = parseFacts(markdown).master.experience[0]!;
  return { role: [e.title, e.org, e.dates, e.location], check: toCheck };
}

test("a heading's company and place are read only where the heading shows which is which; the rest is marked to check", () => {
  const sure: [heading: string, title: string, org: string, dates: string, place: string][] = [
    ["Senior Financial Analyst, Lakeshore Health Partners, Chicago, IL", "Senior Financial Analyst", "Lakeshore Health Partners", "", "Chicago, IL"],
    ["Staff Accountant, Brightline Insurance, IL", "Staff Accountant", "Brightline Insurance", "", "IL"],
    ["Area Sales Manager — Example Building Supplies Ltd — Leeds", "Area Sales Manager", "Example Building Supplies Ltd", "", "Leeds"],
    ["Registered Nurse | Example Valley Hospital | Iowa City, IA", "Registered Nurse", "Example Valley Hospital", "", "Iowa City, IA"],
    ["Store Manager, Example Mart Limited, Ikeja, Lagos, Nigeria", "Store Manager", "Example Mart Limited", "", "Ikeja, Lagos, Nigeria"],
    ["Teacher, Example Public School, Pune, Maharashtra, India", "Teacher", "Example Public School", "", "Pune, Maharashtra, India"],
    ["Sales Representative, Example Telecom, Halifax, NS, Canada", "Sales Representative", "Example Telecom", "", "Halifax, NS, Canada"],
    // A company first, and a title Tukole knows by its last word.
    ["Example Mart, Cashier", "Cashier", "Example Mart", "", ""],
    ["Lead Teacher, Example County Head Start", "Lead Teacher", "Example County Head Start", "", ""],
    // "Inc." after a comma stays with its company.
    ["Marketing Manager, Acme, Inc., Dallas, TX", "Marketing Manager", "Acme, Inc.", "", "Dallas, TX"],
    // With one space where the page had a gap: the city's words are split off when the city is known in that state.
    ["Account Executive, Acme Pay New York, NY", "Account Executive", "Acme Pay", "", "New York, NY"],
    ["Data Engineer, Delta AI Remote", "Data Engineer", "Delta AI", "", "Remote"],
    ["Analyst, Example Bank, Remote (US)", "Analyst", "Example Bank", "", "Remote (US)"],
    // A postcode is left off the place, and "Remote" inside a title is not a place.
    ["Bank Teller, Example Bank, London SW1A 1AA", "Bank Teller", "Example Bank", "", "London"],
    ["Remote Patient Monitoring Specialist, Example Health", "Remote Patient Monitoring Specialist", "Example Health", "", ""],
    // Dates written the many ways resumes write them.
    ["Teller, Example Bank, Leeds, March, 2017 – Present", "Teller", "Example Bank", "March, 2017 – Present", "Leeds"],
    ["Teller, Example Bank, Leeds, 03.2019 – 11.2021", "Teller", "Example Bank", "03.2019 – 11.2021", "Leeds"],
    ["Teller, Example Bank, Leeds, Mar-2019 to date", "Teller", "Example Bank", "Mar-2019 to date", "Leeds"],
    ["Teacher, Example School, Mysuru, 2015 – Till Date", "Teacher", "Example School", "2015 – Till Date", "Mysuru"],
    ["Store Manager, Example Mart Limited, Abuja, January 2019 – Date", "Store Manager", "Example Mart Limited", "January 2019 – Date", "Abuja"],
  ];
  for (const [heading, ...want] of sure) {
    const { role, check } = oneRole(heading);
    assert.deepEqual(role, want, heading);
    assert.deepEqual(check, [], heading);
  }

  const unsure: [heading: string, title: string, org: string, place: string, says: RegExp][] = [
    // A town Tukole does not know, after a comma: it may be part of the company's name.
    ["Sales Representative, Harbor Timber, Wetherby", "Sales Representative", "Harbor Timber, Wetherby", "", /which part of "Harbor Timber, Wetherby" is the company/],
    ["Healthcare Assistant | Greenway Care Homes Ltd | Harrogate", "Healthcare Assistant", "Greenway Care Homes Ltd | Harrogate", "", /kept them together as the company/],
    // A state alone after a name that may hold its town: "Hamilton" is a city, but not in Virginia.
    ["Account Executive, Booz Example Hamilton, VA", "Account Executive", "Booz Example Hamilton", "VA", /where the company ends and the place begins/],
    ["Store Manager, Example Mart Agege, Lagos", "Store Manager", "Example Mart Agege", "Lagos", /where the company ends and the place begins/],
    // A known city at the end of the only name there is, with no mark before it.
    ["Store Manager, Harbor Foods Leeds", "Store Manager", "Harbor Foods Leeds", "", /if "Leeds" is the place/],
    // No word of a job title in either piece.
    ["Example Coffee, Example Roasters", "Example Coffee", "Example Roasters", "", /took "Example Coffee" as the job title/],
    // One line of words where the title and company ran together.
    ["Teaching Assistant State University", "Teaching Assistant State University", "", "", /found no company/],
  ];
  for (const [heading, title, org, place, says] of unsure) {
    const { role, check } = oneRole(heading);
    // The facts file writes "|" in a name as "/".
    assert.deepEqual([role[0], role[1], role[3]], [title, org.replace(/\|/g, "/"), place], heading);
    assert.equal(check.length, 1, heading);
    assert.match(check[0]!, says, heading);
  }
});

test("a school's heading finds the school even with no word like University in it, and marks a town it does not know", () => {
  const school = (lines: string): { read: string[]; check: string[] } => {
    const { markdown, toCheck } = proposeFacts(`Test Candidate\ntest@example.com\n\nEducation\n${lines}\n`, TODAY);
    const e = parseFacts(markdown).master.education[0]!;
    return { read: [e.school, e.degree, e.dates, e.location], check: toCheck };
  };
  assert.deepEqual(school("B.Tech, IIT Example, 2016"), { read: ["IIT Example", "B.Tech", "2016", ""], check: [] });
  assert.deepEqual(school("B.Tech, Example Institute of Technology, Pune, 2012 – 2016"), { read: ["Example Institute of Technology", "B.Tech", "2012 – 2016", "Pune"], check: [] });
  assert.deepEqual(school("HND Business Administration, Example Polytechnic, Ibadan, 2012").read, ["Example Polytechnic", "HND Business Administration", "2012", "Ibadan"]);
  const town = school("B.Ed., Example University, Smalltown, 2012");
  assert.deepEqual(town.read, ["Example University, Smalltown", "B.Ed.", "2012", ""]);
  assert.match(town.check[0]!, /^Education: Tukole could not tell if "Smalltown" is the place/);
  // Two schools each with its degree first and no bullets: each degree stays with its own school.
  const two = proposeFacts("Test Candidate\n\nEducation\nM.Sc. Mathematics\nExample University, Mysuru\n2012 – 2014\nB.Ed.\nExample College of Education,\nMysuru\n2011 – 2012\n", TODAY);
  assert.deepEqual(
    parseFacts(two.markdown).master.education.map((e) => [e.school, e.degree, e.dates, e.location]),
    [
      ["Example University", "M.Sc. Mathematics", "2012 – 2014", "Mysuru"],
      ["Example College of Education", "B.Ed.", "2011 – 2012", "Mysuru"],
    ],
  );
});

test("what the user is asked to check never quotes a heading about a private subject", () => {
  // A title with no company after it: the note would quote the title, which names the user's visa.
  const { markdown, toCheck } = proposeFacts("Test Candidate\n\nExperience\nSoftware Engineer Intern (CPT)\n- Built a stock report.\n", TODAY);
  assert.deepEqual(toCheck, ['Work: Tukole was not sure how to read one of these headings. It is marked "Check" in the file.']);
  // The note in the file, which stays on this computer and is never read as a fact, says what to fix.
  assert.match(markdown, /<!-- Check: Tukole found no company in "Software Engineer Intern \(CPT\)"\. -->/);
  assert.doesNotMatch(JSON.stringify(shareableFacts(parseFacts(markdown).facts)), /CPT/);
});

test("personal details and references are proposed as private lines, never shared", async () => {
  const india = await importPdf("teaching-india");
  const shared = JSON.stringify(shareableFacts(india.profile.facts));
  for (const line of ["Date of birth: 1 January 1990", "Marital status: Married"]) {
    assert.ok(india.profile.facts.some((f) => f.text === line && f.isPrivate), line);
    assert.ok(!shared.includes(line), line);
  }
  const nigeria = await importPdf("retail-nigeria");
  assert.ok(nigeria.profile.facts.some((f) => f.section === "Referees" && f.isPrivate));
  assert.ok(!JSON.stringify(shareableFacts(nigeria.profile.facts)).includes("Available on request"));
});

test("a job held now, written the Indian or Nigerian way, makes its company the current employer, never contacted", async () => {
  assert.ok((await importPdf("teaching-india")).profile.blocked.includes("Example Public School"));
  assert.ok((await importPdf("retail-nigeria")).profile.blocked.includes("Example Mart Limited"));
});

type Pasted = {
  work: [title: string, org: string, dates: string, location: string, bullets: number][];
  projects: [name: string, stack: string, bullets: number][];
  education: School[];
  /** Each skills line of the proposal, whole. */
  skills: string[];
  certifications: string;
  check: string[];
};

/**
 * Resumes copied out of a PDF viewer and pasted into a chat: no bullet marks, long bullets that run on to the next
 * line, and a job's title, company and dates on one line with its place on the next. All made up.
 */
const PDF_PASTES: Record<string, Pasted> = {
  // "Title Company LLC Dates" over "City, ST"; "Title (Contract) Dates" over "Company City, ST (Remote)"; a title with
  // a comma run into its company, kept together; "Name | tools" projects, one name in small letters; skills with
  // commas inside brackets.
  "software-pdf-paste": {
    work: [
      ["Senior Software Engineer", "Example Payments LLC", "Mar 2022 to Present", "Austin, TX", 4],
      ["Backend Engineer (Contract)", "Northwind Example Labs", "Jan 2020 to Feb 2022", "Denver, CO (Remote)", 3],
      ["", "Software Engineer, Platform Team Sample Data Systems", "Jun 2017 to Dec 2019", "Seattle, WA", 2],
    ],
    projects: [
      ["ledger-lens", "TypeScript, Postgres, React", 2],
      ["queue-pilot", "Go, Redis", 1],
    ],
    education: [["State University", "Bachelor of Science in Computer Science", "Aug 2013 to May 2017", "Austin, TX"]],
    skills: [
      "Languages: Go, TypeScript, Python, SQL (Postgres, SQLite), Bash",
      "Cloud and tools: AWS (Lambda, S3, SQS), Kubernetes, Terraform, Docker, GitHub Actions, Grafana, Prometheus, OpenTelemetry, Kafka",
      "Practices: code review, on-call, design docs (RFCs, ADRs), incident reviews",
    ],
    certifications: "AWS Certified Solutions Architect Associate | Certified Kubernetes Administrator | HashiCorp Certified Terraform Associate",
    check: ['Work: Tukole could not tell where the job title ends and the company begins in "Software Engineer, Platform Team Sample Data Systems", so it kept them together as the company.'],
  },
  // A summary, "Inc." ending a company run into its title, a title alone over "Company City, ST", and a cooperative
  // run into its title, kept together.
  "finance-pdf-paste": {
    work: [
      ["Senior Financial Analyst", "Lakeshore Example Health Inc.", "Apr 2021 to Present", "Chicago, IL", 4],
      ["Financial Analyst", "Midwest Example Credit Union", "Jun 2017 to Mar 2021", "Peoria, IL", 3],
      ["", "Staff Accountant Example Grain Cooperative", "Aug 2015 to May 2017", "Normal, IL", 2],
    ],
    projects: [],
    education: [["Illinois Example University", "B.S. in Accounting", "Aug 2011 to May 2015", "Normal, IL"]],
    skills: ["Software: Excel (Power Query, pivot tables), Oracle Hyperion, SQL, Power BI, Tableau", "Methods: three-statement models, variance analysis, rolling forecasts, DCF valuation"],
    certifications: "Certified Public Accountant (Illinois) | Financial Modeling and Valuation Analyst | Excel Expert Certification",
    check: ['Work: Tukole could not tell where the job title ends and the company begins in "Staff Accountant Example Grain Cooperative", so it kept them together as the company.'],
  },
  // Letters after the name, a medical center run into its title and kept together, "(Night Shift)" with a title, and
  // a "Clinical Skills" section.
  "nursing-pdf-paste": {
    work: [
      ["", "Charge Nurse Example Valley Medical Center", "Jun 2021 to Present", "Columbus, OH", 3],
      ["Registered Nurse (Night Shift)", "Riverside Example Hospital", "Jul 2018 to May 2021", "Dayton, OH", 3],
      ["Patient Care Technician", "Example Health Partners LLC", "May 2016 to Jun 2018", "Akron, OH", 2],
    ],
    projects: [],
    education: [["Example State University", "Bachelor of Science in Nursing", "Aug 2014 to May 2018", "Columbus, OH"]],
    skills: ["Clinical: patient assessment, IV therapy (peripheral, PICC care), wound care, telemetry, sepsis screening", "Systems: Epic (charting, eMAR), Pyxis, Omnicell"],
    certifications: "BLS (American Heart Association) | ACLS (American Heart Association) | PALS | Certified Medical-Surgical Registered Nurse (CMSRN)",
    check: ['Work: Tukole could not tell where the job title ends and the company begins in "Charge Nurse Example Valley Medical Center", so it kept them together as the company.'],
  },
};

for (const [name, want] of Object.entries(PDF_PASTES)) {
  test(`a resume copied out of a PDF viewer, "${name}", finds each job and its bullets, each wrapped bullet joined back word for word`, async () => {
    const source = await readFile(path.join(CORPUS, `${name}.txt`), "utf8");
    const { markdown, toCheck } = proposeFacts(source, TODAY);
    const profile = parseFacts(markdown);
    const { master } = profile;
    assert.deepEqual(master.experience.map((e) => [e.title, e.org, e.dates, e.location, e.bullets.length]), want.work, markdown);
    assert.deepEqual(master.projects.map((p) => [p.name, p.stack, p.bullets.length]), want.projects, markdown);
    assert.deepEqual(master.education.map((e) => [e.school, e.degree, e.dates, e.location]), want.education, markdown);
    assert.deepEqual(toCheck, want.check, markdown);
    assert.deepEqual(profile.notes, [], markdown);
    assert.deepEqual([profile.contact["full_name"], profile.contact["email"]], ["Test Candidate", "test@example.com"]);
    // Each bullet is whole: it starts a sentence and ends one, and is the text's lines joined with one space.
    const joined = source.split("\n").map((line) => line.trim()).join(" ");
    for (const b of [...master.experience, ...master.projects].flatMap((e) => e.bullets)) {
      assert.match(b.text, /^[\p{Lu}\d]/u, b.text);
      assert.match(b.text, /\.$/, b.text);
      assert.ok(joined.includes(b.text), b.text);
    }
    // A skills line stays whole, commas inside its brackets too; the certifications go on the resume as written.
    const skills = markdown.slice(markdown.indexOf("## Skills"));
    assert.deepEqual(skills.split("\n\n")[0]!.split("\n").slice(1), want.skills.map((line) => `- ${line}`));
    assert.deepEqual(master.additional, [{ label: "Certifications", text: want.certifications }]);
    // The job held now keeps its employer from being contacted, even when its title and company were kept together.
    const now = master.experience.find((e) => e.dates.endsWith("Present"))!;
    assert.ok(profile.blocked.includes(now.org), JSON.stringify(profile.blocked));
    // Nothing is made up: every piece is words of the text.
    const shown = squash(source);
    for (const piece of importedPieces(profile)) assert.ok(shown.includes(squash(piece)), `"${piece}" is not in the text`);
  });
}

test("a pasted job's title and company, with no mark between, are cut apart only where a legal ending shows the company", () => {
  const read = (heading: string, place: string): { role: string[]; check: string[] } => {
    const text = `Test Candidate\ntest@example.com\n\nExperience\n${heading}\n${place}\nBuilt a retry service in Go that cut failed card payments by a quarter.\nLed the move of 40 services to Kubernetes.\n`;
    const { markdown, toCheck } = proposeFacts(text, TODAY);
    const roles = parseFacts(markdown).master.experience;
    assert.deepEqual(roles.map((e) => e.bullets.length), [2], markdown);
    return { role: [roles[0]!.title, roles[0]!.org, roles[0]!.dates, roles[0]!.location], check: toCheck };
  };
  const sure: [heading: string, place: string, title: string, org: string, dates: string, location: string][] = [
    ["Data Analyst Example Foods Ltd Jan 2023 to Present", "Leeds", "Data Analyst", "Example Foods Ltd", "Jan 2023 to Present", "Leeds"],
    ["Software Engineer II Example Pay Inc. 2021 - 2023", "Austin, TX", "Software Engineer II", "Example Pay Inc.", "2021 - 2023", "Austin, TX"],
    ["Store Manager (Part-time) Example Mart Limited Jan 2019 to Present", "Ikeja, Lagos", "Store Manager (Part-time)", "Example Mart Limited", "Jan 2019 to Present", "Ikeja, Lagos"],
    ["Member of Technical Staff Example Research Labs LLC Jan 2024 to Present", "Remote", "Member of Technical Staff", "Example Research Labs LLC", "Jan 2024 to Present", "Remote"],
  ];
  for (const [heading, place, ...want] of sure) assert.deepEqual(read(heading, place), { role: want, check: [] }, heading);
  // No legal ending, a comma after the title, a title word inside the company, or a title that runs on past its first
  // title word: kept together as the company, and the user is asked.
  const unsure: [heading: string, place: string, kept: string][] = [
    ["Teaching Assistant State University Jan 2024 to May 2024", "Austin, TX", "Teaching Assistant State University"],
    ["Software Engineer, Payments Acme Pay LLC Jan 2022 to Present", "Remote", "Software Engineer, Payments Acme Pay LLC"],
    ["Product Lead Example Lead Generation LLC 2020 - 2022", "Denver, CO", "Product Lead Example Lead Generation LLC"],
    ["Lead Software Engineer Acme LLC 2020 - 2022", "Denver, CO (Hybrid)", "Lead Software Engineer Acme LLC"],
  ];
  for (const [heading, place, kept] of unsure) {
    const { role, check } = read(heading, place);
    assert.deepEqual([role[0], role[1], role[3]], ["", kept, place], heading);
    assert.deepEqual(check, [`Work: Tukole could not tell where the job title ends and the company begins in "${kept}", so it kept them together as the company.`], heading);
  }
});

test("pasted bullets with no full stop are joined only where a line plainly runs on", () => {
  const text = `Test Candidate
test@example.com
EXPERIENCE
Senior Engineer Example Pay Inc. Jan 2023 to Present
Austin, TX
Built the retry service in Go that recovers failed payments for 1,200 merchants and
cut declined renewals by 18%
Led the move of 40 services to Kubernetes
Data Engineer Example Foods Ltd 2019 to 2022
Leeds
Wrote the nightly loaders for the warehouse
`;
  const roles = parseFacts(proposeFacts(text, TODAY).markdown).master.experience;
  assert.deepEqual(
    roles.map((e) => [e.title, e.org, e.bullets.map((b) => b.text)]),
    [
      ["Senior Engineer", "Example Pay Inc.", ["Built the retry service in Go that recovers failed payments for 1,200 merchants and cut declined renewals by 18%", "Led the move of 40 services to Kubernetes"]],
      ["Data Engineer", "Example Foods Ltd", ["Wrote the nightly loaders for the warehouse"]],
    ],
  );
});

test("parenthesized dates and place on a heading unpack cleanly with no dangling punctuation", () => {
  const text = `Jordan Rivera
jordan@example.invalid | 555-555-0199 | Austin, TX

Experience
Staff Engineer, Orbit Systems (Jan 2023 - Present, Austin, TX)
- Built a Go ledger pipeline processing 12,000 events per second.

Senior Engineer, Harbor Data (Austin, TX, 2020 - 2022)
- Shipped a TypeScript search service.

Engineer, Beacon Labs [2018 - 2020, Remote]
- Maintained Postgres clusters.

Education
B.S. Computer Science, State University (2014 - 2018, Austin, TX)
`;
  const { markdown, toCheck } = proposeFacts(text, TODAY);
  const profile = parseFacts(markdown);
  assert.deepEqual(
    profile.master.experience.map((e) => [e.title, e.org, e.dates, e.location]),
    [
      ["Staff Engineer", "Orbit Systems", "Jan 2023 - Present", "Austin, TX"],
      ["Senior Engineer", "Harbor Data", "2020 - 2022", "Austin, TX"],
      ["Engineer", "Beacon Labs", "2018 - 2020", "Remote"],
    ],
    markdown,
  );
  assert.deepEqual(
    profile.master.education.map((e) => [e.school, e.degree, e.dates, e.location]),
    [["State University", "B.S. Computer Science", "2014 - 2018", "Austin, TX"]],
    markdown,
  );
  assert.deepEqual(toCheck, [], markdown);
  assert.ok(profile.blocked.includes("Orbit Systems"), JSON.stringify(profile.blocked));
});
