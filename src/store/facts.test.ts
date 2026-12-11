import assert from "node:assert/strict";
import { test } from "node:test";
import { FACTS_TEMPLATE, isEmptyProfile, parseFacts, proposeFacts, shareableFacts } from "./facts.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { showsPrivate } from "../safety/privacy.ts";
import { privateValues } from "../server/tools.ts";

test("the template is an empty profile, with no facts and no notes", () => {
  const p = parseFacts(FACTS_TEMPLATE);
  assert.equal(isEmptyProfile(p), true);
  assert.equal(p.master.experience.length, 0);
  assert.equal(p.answers.size, 0);
  assert.deepEqual(p.notes, []);
  // The examples in the template are indented, so they are not read as entries.
  assert.equal(p.facts.length, 0);
});

test("work, projects, education, skills and contact are read with stable ids", () => {
  const p = parseFacts(SAMPLE_FACTS);
  assert.equal(isEmptyProfile(p), false);
  assert.equal(p.contact["full_name"], "Test Candidate");
  assert.equal(p.master.basics.name, "Test Candidate");
  assert.equal(p.master.experience.length, 2);
  const acme = p.master.experience[0]!;
  assert.equal(acme.title, "Senior Engineer");
  assert.equal(acme.org, "Acme Pay");
  assert.match(acme.dates, /Present/);
  assert.equal(acme.bullets.length, 2);
  assert.ok(acme.bullets[0]!.id.length > 0);
  // The same file read again gives the same ids.
  assert.deepEqual(parseFacts(SAMPLE_FACTS).master.experience[0]!.bullets.map((b) => b.id), acme.bullets.map((b) => b.id));
  assert.equal(p.master.projects.length, 1);
  assert.equal(p.master.education[0]!.school, "State University");
  assert.ok(p.master.skills.some((s) => /Go/.test(s.items.join(" "))));
});

test("private lines stay out of the resume and out of what is shared", () => {
  const p = parseFacts(SAMPLE_FACTS);
  const beta = p.master.experience[1]!;
  assert.equal(beta.bullets.length, 1, "the [private] bullet is not on the resume");
  const shared = JSON.stringify(shareableFacts(p.facts));
  assert.doesNotMatch(shared, /SENTINEL/);
  assert.doesNotMatch(shared, /family matter/);
  // A line about the user's visa is held back even when not marked private.
  assert.doesNotMatch(shared, /sponsorship/);
  assert.match(shared, /meetup/);
});

test("form answers are read by key, empty lines are left for the user, and the current employer is blocked", () => {
  const p = parseFacts(SAMPLE_FACTS);
  assert.equal(p.answers.get("authorized_to_work")?.value, "SENTINEL-AUTH-YES");
  assert.equal(p.answers.get("requires_sponsorship")?.value, "SENTINEL-SPONSOR");
  assert.equal(p.answers.has("gender"), false);
  assert.equal(p.answers.get("country")?.value, "United States");
  assert.equal(p.answers.get("current_company")?.value, "Acme Pay");
  assert.ok(p.blocked.includes("Acme Pay"));
  assert.ok(p.blocked.includes("Gamma Corp"));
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

test("private values are found as whole words; a plain yes or no hides nothing", () => {
  const profile = parseFacts(`## Private: form answers
- Authorized to work in the US (Yes or No): No
- Will need visa sponsorship now or in the future (Yes or No): Yes
- Country of citizenship: Kenya
- Home address: 100 Example Street
`);
  const values = privateValues(profile);
  assert.deepEqual(values.sort(), ["100 Example Street", "Kenya"]);
  assert.equal(showsPrivate("no saved answer; you have not saved it", values), false);
  assert.equal(showsPrivate("typed 100 Example Street, Austin", values), true);
  assert.equal(showsPrivate("Citizenship: Kenya", values), true);
  assert.equal(showsPrivate("Kenyan Shillings", values), false);
});

test("the first school's month and year are form answers", () => {
  const p = parseFacts(SAMPLE_FACTS.replace("| 2016 - 2020 |", "| Aug 2016 - May 2020 |"));
  assert.equal(p.answers.get("education_start_month")?.value, "August");
  assert.equal(p.answers.get("education_start_year")?.value, "2016");
  assert.equal(p.answers.get("education_end_month")?.value, "May");
  assert.equal(p.answers.get("education_end_year")?.value, "2020");
  // Years alone give no month.
  const years = parseFacts(SAMPLE_FACTS);
  assert.equal(years.answers.get("education_start_year")?.value, "2016");
  assert.equal(years.answers.has("education_start_month"), false);
});
