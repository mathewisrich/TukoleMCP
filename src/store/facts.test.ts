import assert from "node:assert/strict";
import { test } from "node:test";
import { FACTS_TEMPLATE, isEmptyProfile, parseFacts, shareableFacts } from "./facts.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { showsPrivate } from "../safety/privacy.ts";
import { privateValues } from "../server/tools/apply.ts";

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

test("skills lines under one label are one group, in the order written, each skill once", () => {
  const p = parseFacts("# My facts\n\n## Skills\n- Go, Python\n- Kafka, Postgres, Go\n- Cloud: AWS\n- cloud: Terraform\n");
  assert.deepEqual(p.master.skills, [
    { label: "Skills", items: ["Go", "Python", "Kafka", "Postgres"] },
    { label: "Cloud", items: ["AWS", "Terraform"] },
  ]);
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

test("a job held now is the current employer however its end is written, and a past one is not", () => {
  const held = (dates: string): boolean => parseFacts(`# My facts\n\n## Work: Store Manager | Example Mart Limited | ${dates} | Lagos\n`).blocked.includes("Example Mart Limited");
  for (const dates of ["Jan 2019 - Present", "2019 - current", "Since 2019", "2019 -", "June 2018 – Till Date", "2018 to date", "January 2019 – Date"]) {
    assert.ok(held(dates), dates);
  }
  for (const dates of ["2015 - 2019", "Feb. 2016 – Dec. 2018", "March 2013 – December 2015"]) assert.ok(!held(dates), dates);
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

test("a line is private however the mark is written, and the word alone gets a note by line number", () => {
  const facts = [
    "## Contact",
    "- Name: Test Candidate",
    "## Notes",
    "- My salary is 85k [private]",
    "- (private) salary two is 86k",
    "- private: salary three is 87k",
    "- [ private ] salary four is 88k",
    "- **[private]** salary five is 89k",
    "- _(private)_ salary six is 90k",
    "- This one is private too, but has no mark",
    "## Work: Analyst | Private Equity Group, Example Capital | 2020 - 2023",
    "- Built a model of fund returns.",
    "## Private key facts",
    "- KEYFACT-123",
    "## Work: Private Duty Nurse | Home Care Inc | 2018 - 2020",
    "- Built a model of fund returns.",
  ].join("\n");
  const profile = parseFacts(facts);
  const shown = JSON.stringify(shareableFacts(profile.facts));
  for (const n of ["85k", "86k", "87k", "88k", "89k", "90k"]) assert.doesNotMatch(shown, new RegExp(n), n);
  assert.equal(profile.facts.filter((f) => f.isPrivate && f.section === "Notes").length, 6);
  // The mark is taken off the text it keeps.
  assert.ok(profile.facts.some((f) => f.isPrivate && f.text === "My salary is 85k"));
  // The unmarked line is named by its number only, never by its words.
  const note = profile.notes.find((n) => /has the word "private"/.test(n));
  assert.ok(note, profile.notes.join("\n"));
  assert.match(note!, /^line 10: /);
  assert.doesNotMatch(note!, /has no mark,? so|too, but/);
  // A "Private Equity" or "Private Duty Nurse" job is a job; a "Private key facts" heading is private.
  assert.match(shown, /fund returns/);
  assert.doesNotMatch(shown, /KEYFACT/);
  assert.ok(profile.master.experience.length >= 2, JSON.stringify(profile.master.experience.map((e) => e.org)));
});

test("a comma inside brackets stays inside one skill", () => {
  const profile = parseFacts("## Skills\n\n- AI: Claude API (tool use, prompt caching), RAG; Python\n");
  assert.deepEqual(profile.master.skills.find((g) => g.label === "AI")?.items, ["Claude API (tool use, prompt caching)", "RAG", "Python"]);
});
