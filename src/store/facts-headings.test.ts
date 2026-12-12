import assert from "node:assert/strict";
import { test } from "node:test";
import { FACTS_TEMPLATE, formAnswersLines, isEmptyProfile, parseFacts, shareableFacts, type Profile } from "./facts.ts";
import { PROTECTED_ANSWER_KEYS } from "../safety/privacy.ts";
import { withoutFormAnswers } from "../server/tools/setup.ts";

/**
 * The facts file is typed by hand, so its headings come in many shapes. Whatever the shape, what the user keeps
 * private stays out of what the model sees, their form answers are read as form answers, and their "Do not contact"
 * list is read as a list. Every case here was a hand-typed file that once got this wrong.
 */

/** A facts file with a public fact before and after the block, as the reviewer's checks write it. */
const around = (block: string): string =>
  "# My facts\n\n<!-- tukole:facts v1 -->\n\n## Contact\n- Name: Test Candidate\n- Email: test@example.com\n\n" +
  "## Work: Engineer | Acme Pay | Jan 2023 - Present | Remote\n- Built a retry service in Go.\n\n" +
  `## Other facts\n- Gave a talk at a meetup BEFORE.\n\n${block}\n\n## More facts\n- Mentors two junior engineers AFTER.\n`;

/** Everything a tool may show the model about the file: the shareable facts, the resume and the notes. */
const shown = (profile: Profile): string => JSON.stringify([shareableFacts(profile.facts), profile.master, profile.notes]);

test("private notes are held back whatever shape their heading or mark takes", () => {
  const blocks: [string, string][] = [
    ["three hashes", "### Private notes\n- Was let go in 2021 HIDDEN."],
    ["four hashes", "#### Private\n- Was let go in 2021 HIDDEN."],
    ["one hash", "# Private\n- Was let go in 2021 HIDDEN."],
    ["no space after the hashes", "##Private notes\n- Was let go in 2021 HIDDEN."],
    ["bold inside the heading", "## **Private notes**\n- Was let go in 2021 HIDDEN."],
    ["closing hashes", "## Private notes ##\n- Was let go in 2021 HIDDEN."],
    ["a bold line", "**Private notes**\n- Was let go in 2021 HIDDEN."],
    ["a bold line with a colon", "**Private notes:**\n- Was let go in 2021 HIDDEN."],
    ["an underlined heading", "Private notes\n-------------\n- Was let go in 2021 HIDDEN."],
    ["a heading underlined with =", "Private notes\n=============\n- Was let go in 2021 HIDDEN."],
    ["a plain line ending in a colon", "Private notes:\n- Was let go in 2021 HIDDEN."],
    ["a short plain line", "Keep these private\n- Was let go in 2021 HIDDEN."],
    ["an italic line", "_Private notes_\n- Was let go in 2021 HIDDEN."],
    ["a sub-heading inside a private section", "## Private\n### Health\n- Had surgery in 2022 HIDDEN."],
    ["a star bullet under a private heading", "## Private\n* Was let go in 2021 HIDDEN."],
    ["the mark on a star bullet", "* [private] Was let go in 2021 HIDDEN."],
    ["the mark with escaped brackets", "- \\[private\\] Was let go in 2021 HIDDEN."],
    ["the mark with escaped round brackets", "- \\(private\\) Was let go in 2021 HIDDEN."],
    ["the mark on a task-list line", "- [ ] [private] Was let go in 2021 HIDDEN."],
    ["the mark, no space before the text", "- [private]Was let go in 2021 HIDDEN."],
    ["an indented bullet under a private bullet", "- [private] Health\n  - Had surgery in 2022 HIDDEN."],
    ["a bullet two levels under a private bullet", "- [private] Health\n - Surgery\n  - In 2022 HIDDEN."],
    ["an indented bullet under an empty private bullet", "- [private]\n  - Had surgery in 2022 HIDDEN."],
    ["the word in capitals as a heading", "## PRIVATE\n- Was let go in 2021 HIDDEN."],
    ["a role marked private, one level down", "### Work: [private] Engineer | Gamma Corp | 2018 - 2020 | Austin, TX\n- Built a billing page HIDDEN."],
    ["a role under a private heading", "## Private\n### Work: Engineer | Gamma Corp | 2018 - 2020 | Austin, TX\n- Built a billing page HIDDEN."],
  ];
  for (const [what, block] of blocks) {
    const profile = parseFacts(around(block));
    const seen = shown(profile);
    assert.doesNotMatch(seen, /HIDDEN/, what);
    assert.match(seen, /BEFORE/, `${what}: the public fact before it is still shown`);
    assert.ok(profile.facts.some((f) => f.isPrivate && /HIDDEN/.test(f.text)), `${what}: read as a private fact, not dropped`);
    // A level-1 heading ("# Private", or a line underlined with "=") holds down to the next level-1 heading.
    if (what !== "one hash" && !/underlined with =/.test(what)) assert.match(seen, /AFTER/, `${what}: the public fact after it is still shown`);
  }
});

test("a private heading holds down to the next heading of the same or a higher level", () => {
  const profile = parseFacts(
    [
      "## Other facts",
      "- Public one.",
      "### Private notes",
      "- HIDDEN-1",
      "#### Health",
      "- HIDDEN-2",
      "### Talks",
      "- Spoke at a meetup.",
      "**Private**",
      "- HIDDEN-3",
      "**Volunteering**",
      "- Taught a coding class.",
      "Private notes:",
      "- HIDDEN-4",
      "### Writing",
      "- Wrote a blog post.",
    ].join("\n"),
  );
  const seen = shown(profile);
  assert.doesNotMatch(seen, /HIDDEN/);
  for (const fact of ["Public one", "Spoke at a meetup", "Taught a coding class", "Wrote a blog post"]) assert.match(seen, new RegExp(fact), fact);
  // A deeper heading keeps the section it is in, so these stay "Other facts" with their ids.
  assert.deepEqual([...new Set(profile.facts.map((f) => f.section))], ["Other facts"]);
});

test("one '#' that says private holds the '##' parts under it, and a note says so by line number", () => {
  const profile = parseFacts(around("# Private\n- Was let go in 2021 HIDDEN."));
  assert.doesNotMatch(shown(profile), /HIDDEN|AFTER/);
  const note = profile.notes.find((n) => /one "#"/.test(n));
  assert.match(note ?? "", /^line \d+: /, profile.notes.join("\n"));
  assert.doesNotMatch(note!, /HIDDEN|More facts/);
});

test("reading more headings changes nothing for headings that are not private", () => {
  // A heading under a job keeps its lines on the resume, as before.
  const job = parseFacts("## Work: Engineer | Acme Pay | 2020 - 2022 | Remote\n### Highlights\n- Built a retry service in Go.\n#### Details\n- Cut failures by 25%.\n");
  assert.deepEqual(job.master.experience[0]!.bullets.map((b) => b.text), ["Built a retry service in Go.", "Cut failures by 25%."]);
  // The file's own title is not a section: a line above the first "##" is not a fact, as before.
  const titled = parseFacts("# My facts\n- A line above every section.\n\n## Other facts\n- A fact.\n");
  assert.deepEqual(titled.facts.map((f) => f.text), ["A fact."]);
  // One "#" after a private part leaves the lines under it private, as they were.
  const after = parseFacts("## Private\n- HIDDEN-1\n# Notes\n- HIDDEN-2\n");
  assert.doesNotMatch(shown(after), /HIDDEN/);
  // A rule under a line of prose is not a heading, so it does not end a private part.
  const ruled = parseFacts("## Private\nThings I keep to myself\n---\n- HIDDEN\n");
  assert.doesNotMatch(shown(ruled), /HIDDEN/);
  // "#1" with no space is not a heading, and does not end a private part either.
  const tag = parseFacts("## Private\n#1 thing to know\n- HIDDEN\n");
  assert.doesNotMatch(shown(tag), /HIDDEN/);
  // Roles one level down, side by side, are each a role; a heading beside them starts its own part.
  const roles = parseFacts("## Experience\n### Work: Engineer | Acme Pay | 2020 - 2022 | Remote\n- Built A.\n### Work: Analyst | Beta Labs | 2018 - 2020 | Austin, TX\n- Built B.\n### Talks\n- Spoke at C.\n");
  assert.deepEqual(roles.master.experience.map((e) => [e.org, e.bullets.map((b) => b.text)]), [["Acme Pay", ["Built A."]], ["Beta Labs", ["Built B."]]]);
  assert.ok(roles.facts.some((f) => f.section === "Talks" && f.text === "Spoke at C."));
  // A plain line that only mentions the word stays a note to the reader.
  const prose = parseFacts("## Other facts\nI worked at a private hospital for two years\n- Led a team of 4 nurses.\n");
  assert.match(shown(prose), /Led a team/);
  // "Private Equity" is a field, not a mark.
  const field = parseFacts("## Work: Analyst | Example Capital | 2020 - 2023 | NYC\n**Private Equity**\n- Built a model of fund returns.\n");
  assert.equal(field.master.experience[0]!.bullets.length, 1);
});

const ANSWERS = [
  "- Authorized to work in the US (Yes or No): Yes",
  "- Will need visa sponsorship now or in the future (Yes or No): No",
  "- Gender: Male",
  "- Home address: 12 Elm Street",
  "- Postal code: 78701",
  "- Country you live in: United States",
  "- Salary I will accept: 85000 MARK-PAY",
  "- Notice period: two weeks MARK-NOTICE",
  "- Reason for leaving: MARK-REASON laid off",
].join("\n");
const KEYS = ["authorized_to_work", "requires_sponsorship", "gender", "home_address", "postal_code", "country"];

test("form answers are read under any heading that says so, at any level, and none of their lines reach the model", () => {
  const headings = [
    "## Private: form answers",
    "## Private: Form Answers",
    "## PRIVATE: FORM ANSWERS",
    "## Private - form answers",
    "## Private – form answers",
    "## Private — form answers",
    "## [private] form answers",
    "## Form answers",
    "## Private: form answers ##",
    "## Private form answers",
    "## Private: form answers (mine)",
    "## Private: my form answers",
    "## Private: answers for forms",
    "## Form answers (private)",
    "## My form answers",
    "## Form answers:",
    "## Private: application form answers",
    "## Application answers",
    "## Form Answers - private",
    "### Private: form answers",
    "#### Private: form answers",
    "# Private: form answers",
    "##Private: form answers",
    "Private: form answers\n---------------------",
  ];
  for (const heading of headings) {
    const file = `# My facts\n\n## Contact\n- Name: Test Candidate\n\n## Work: Engineer | Beta Labs | 2020 - 2022 | Austin, TX\n- Built a fraud model in Python.\n\n${heading}\n${ANSWERS}\n`;
    const profile = parseFacts(file);
    assert.deepEqual(KEYS.filter((k) => profile.answers.get(k)?.value), KEYS, heading);
    // Every one of them is held back from what a fill report shows, whatever the heading says.
    for (const key of KEYS) assert.ok(profile.privateAnswers.has(key), `${heading}: ${key}`);
    assert.doesNotMatch(shown(profile), /12 Elm Street|78701|MARK-|Male/, heading);
    // The role above is still a role.
    assert.equal(profile.master.experience.length, 1, heading);
    // The approve tool leaves out exactly these lines: the heading and the nine under it.
    const { text, dropped } = withoutFormAnswers(file);
    assert.equal(dropped, 9, heading);
    assert.doesNotMatch(text, /12 Elm Street|MARK-|form answers|application answers|answers for forms/i, heading);
    assert.match(text, /Built a fraud model/, heading);
  }
});

test("a role, project or school named for form answers is read as one, and is not left out of an import", () => {
  const file = [
    "## Work: Form Answers Specialist | Initech | Mar 2017 - Dec 2019 | Dallas, TX",
    "- Answered 40 support tickets a day.",
    "## Project: Form answers bot | TypeScript",
    "- Fills in a sample form.",
    "## Education: Form Answers Academy | Certificate | 2016 | Dallas, TX",
    "## Experience: Application answers reviewer | Example Co | 2015 - 2016 | Austin, TX",
    "- Reviewed 10 forms a day.",
  ].join("\n");
  const profile = parseFacts(file);
  assert.deepEqual(profile.master.experience.map((e) => e.title), ["Form Answers Specialist", "Application answers reviewer"]);
  assert.equal(profile.master.projects[0]?.name, "Form answers bot");
  assert.equal(profile.master.education[0]?.school, "Form Answers Academy");
  // Contact and school answers are derived from the resume; none of the protected answers is.
  assert.deepEqual([...profile.answers.keys()].filter((key) => PROTECTED_ANSWER_KEYS.has(key)), []);
  assert.deepEqual(profile.notes, []);
  assert.deepEqual(formAnswersLines(file), []);
  assert.deepEqual(withoutFormAnswers(file), { text: file, dropped: 0 });
});

test("a heading that looks like the form answers but is not read as them gets a note by line number", () => {
  const profile = parseFacts("## Other facts\n- A fact.\n\n## My answers\n- Pay: SENTINEL-PAY\n\n## Private answers\n- Pay: SENTINEL-PAY-2\n\n## Interview answers\n- Why payments: I like them.\n\n**My form answers**\n- Notice: SENTINEL-NOTICE\n");
  const notes = profile.notes.filter((n) => /not read as your form answers/.test(n));
  assert.deepEqual(notes.map((n) => Number(/^line (\d+):/.exec(n)?.[1])), [4, 7, 13], profile.notes.join("\n"));
  // The chat app is told whether it can see the lines; the private one says nothing of the kind.
  assert.match(notes[0]!, /chat app can see them/);
  assert.doesNotMatch(notes[1]!, /chat app can see/);
  assert.doesNotMatch(JSON.stringify(profile.notes), /SENTINEL|My answers|Private answers|Pay/);
});

test("a note about a form answers line gives its line number, never what the user typed", () => {
  const file = [
    "## Private: form answers",
    "- Authorized to work in the US (Yes or No): Yes",
    "- OPT end date: SENTINEL-DATE",
    "- H-1B transfer needed: SENTINEL-H1B",
    "- I am a US citizen: SENTINEL-CITIZEN",
    "- Salary I will accept: SENTINEL-PAY",
    "- A line with no answer in it",
    "",
    "## Form answers",
    "- Notice period: SENTINEL-NOTICE",
  ].join("\n");
  const profile = parseFacts(file);
  assert.deepEqual(
    profile.notes.map((n) => Number(/^line (\d+):/.exec(n)?.[1])),
    [3, 4, 5, 6, 7, 10],
    profile.notes.join("\n"),
  );
  assert.doesNotMatch(JSON.stringify(profile.notes), /SENTINEL|OPT|H-1B|citizen|Salary|Notice|no answer in it/i);
});

test('companies under "Do not contact" are read with or without a dash, and the starter\'s own lines are not', () => {
  const file = FACTS_TEMPLATE.replace(
    "is added by itself.\n",
    "is added by itself.\nGamma Corp\n- Initech\n* Hooli\n1. Umbrella Labs\n**Wonka Industries**\n[private] Soylent Co\n---\n\n",
  );
  const profile = parseFacts(file);
  assert.deepEqual(profile.blocked, ["Gamma Corp", "Initech", "Hooli", "Umbrella Labs", "Wonka Industries", "Soylent Co"]);
  assert.deepEqual(profile.doNotContact, profile.blocked);
  assert.deepEqual(profile.notes, []);
  // The starter file alone blocks nobody.
  assert.deepEqual(parseFacts(FACTS_TEMPLATE).blocked, []);
});

test("a file holding only a Do not contact list or Additional lines is not empty, so an import never replaces it", () => {
  assert.equal(isEmptyProfile(parseFacts(FACTS_TEMPLATE)), true);
  assert.equal(isEmptyProfile(parseFacts(FACTS_TEMPLATE.replace("is added by itself.\n", "is added by itself.\nGamma Corp\n"))), false);
  assert.equal(isEmptyProfile(parseFacts(`${FACTS_TEMPLATE}\n## Additional\n- Languages: Spanish\n`)), false);
});
