import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFacts } from "../store/facts.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { blockedRecipient, checkOutreach } from "./checks.ts";
import { findPeople, scannable, type PeopleDeps } from "./people.ts";

/** A recorded web search: two recruiters who name Delta AI, one of them at the user's current employer. */
const search: PeopleDeps = {
  webSearch: async () => ({
    provider: "recorded",
    results: [
      { title: "Jane Roe - Technical Recruiter - Delta AI | LinkedIn", url: "https://www.linkedin.com/in/jane-roe" },
      { title: "Kim Doe - Recruiter at Acme Pay, hiring for Delta AI | LinkedIn", url: "https://www.linkedin.com/in/kim-doe" },
    ],
  }),
  fetchText: async () => null,
};

test("the user's current employer, read from their facts, is checked wherever outreach could reach it", async () => {
  // SAMPLE_FACTS: a Work entry at Acme Pay that runs to the present, and Gamma Corp on the "Do not contact" list.
  const { blocked } = parseFacts(SAMPLE_FACTS);
  assert.deepEqual(blocked, ["Gamma Corp", "Acme Pay"]);

  // find_people: someone whose headline names the employer is left out, even when it names the company searched too.
  const found = await findPeople("Delta AI", null, { blocked }, search, new AbortController().signal);
  assert.deepEqual(
    found.people.map((p) => p.name),
    ["Jane Roe"],
  );
  assert.ok(found.notes.some((n) => /1 person was left out/.test(n)), JSON.stringify(found.notes));
  assert.doesNotMatch(JSON.stringify(found), /Kim Doe/);

  // draft_outreach: the person, the employer their title names, and any address in the draft.
  assert.equal(blockedRecipient({ name: "Pat Doe", title: "Recruiter at Acme Pay", company: "Staffing Partners" }, blocked), "Acme Pay");
  const draft = checkOutreach("Hi Jordan, I applied for the role. Please copy pat@acmepay.com.", "email", "Jordan", "", { to: { name: "Jordan Lee", company: "Delta AI" }, blocked });
  assert.match(draft.problems.join(";"), /"pat@acmepay\.com", at Acme Pay: the user's current employer/);
});

test("a job held now is the current employer however its dates say so", () => {
  const employer = (dates: string): string[] => parseFacts(`## Work: Engineer | Acme Pay | ${dates} | Remote\n- Built a retry service.\n`).blocked;
  for (const dates of ["Jan 2023 - Present", "2021 – current", "Since 2022", "Jan 2023 -", "2023 –", "2022 - Ongoing"]) assert.deepEqual(employer(dates), ["Acme Pay"], dates);
  for (const dates of ["2019 - 2021", "Jan 2020 - Dec 2022", "2018"]) assert.deepEqual(employer(dates), [], dates);
});

test("a posting with one long unbroken run of letters is cut before the link and address patterns read it", () => {
  const text = `Apply at https://acme.example/jobs or write to jobs@acme.example ${"a-".repeat(40_000)} end`;
  const kept = scannable(text);
  assert.match(kept, /https:\/\/acme\.example\/jobs/);
  assert.match(kept, /jobs@acme\.example/);
  assert.doesNotMatch(kept, /a-a-a-a-/);
  assert.ok(scannable("word ".repeat(50_000)).length <= 100_000);
});
