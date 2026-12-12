import assert from "node:assert/strict";
import { test } from "node:test";
import type { FilledField } from "../browser/fill.ts";
import type { MasterResume } from "../resume/master.ts";
import { shareableFields, shareableResume, shareableText, showsPrivate, touchesProtectedTopic } from "./privacy.ts";

test("every line about work authorization, sponsorship, citizenship, gender, veteran, race or disability is held back", () => {
  for (const text of [
    "Authorized to work in the US: Yes",
    "Requires visa sponsorship: No",
    "Will need H-1B sponsorship later.",
    "On CPT now, OPT next year.",
    "STEM OPT extension pending.",
    "An EB-2 petition is pending.",
    "Green card holder since 2020.",
    "Country of citizenship: Brazil",
    "Gender: Female",
    "Pronouns: she/her",
    "Veteran status: not a protected veteran",
    "Race / ethnicity: Asian",
    "Hispanic or Latino: No",
    "Disability: Prefer not to say",
    "Work authorization details are in another file.",
  ]) {
    assert.equal(touchesProtectedTopic(text), true, text);
    assert.match(shareableText(text), /^\(held back/, text);
  }
});

test("ordinary engineering words do not trip the filter", () => {
  for (const text of [
    "Fixed a race condition in the payout worker.",
    "Raised the model's F1 score on the eval set.",
    "Integrated Visa and Mastercard card payments.",
    "Wrote CPT codes mapping for a clinic billing app.",
    "Opted users in to email receipts.",
    "Built Visa card tokenization for the checkout.",
    "Work: Engineer | Visa | 2020 - 2022 | Austin, TX\nBuilt the Visa Direct payouts integration.",
  ]) {
    assert.equal(touchesProtectedTopic(text), false, text);
    assert.equal(shareableText(text), text);
  }
});

test("a line about the user's own visa is held back, however it is written", () => {
  for (const text of ["Visa: F-1", "Contact\nVisa: needs one", "Visa\nYes", "My visa ends in June.", "visa type F1", "On a J-1 visa until May", "H-4 status, EAD pending"]) {
    assert.equal(touchesProtectedTopic(text), true, text);
  }
});

test("lines of the resume about a protected answer are left out, the rest kept", () => {
  const master: MasterResume = {
    basics: { name: "Test Candidate", contacts: ["test@example.com", "US Citizen"], location: "Austin, TX" },
    education: [{ school: "State University", location: "Austin", degree: "BS Computer Science", dates: "2024" }],
    experience: [
      {
        id: "acme",
        title: "Engineer",
        dates: "2023 - Present",
        org: "Acme",
        location: "Remote",
        bullets: [
          { id: "acme-1", text: "Built card payments for 300 merchants." },
          { id: "acme-2", text: "Eligible to work on OPT without sponsorship." },
        ],
      },
    ],
    projects: [],
    skills: [{ label: "Languages", items: ["TypeScript", "Go"] }],
    additional: [
      { label: "Work Authorization", text: "F-1 student, OPT eligible" },
      { label: "Certifications", text: "Certified Kubernetes Administrator" },
    ],
  };
  const { resume, heldBack } = shareableResume(master);
  assert.equal(heldBack, 3);
  assert.deepEqual(resume.basics.contacts, ["test@example.com"]);
  assert.deepEqual(resume.experience[0]!.bullets.map((b) => b.id), ["acme-1"]);
  assert.deepEqual(resume.additional.map((a) => a.label), ["Certifications"]);
  assert.equal(resume.basics.location, "Austin, TX");
});

test("a resume heading that names a visa status is held back, and its entry kept", () => {
  const master: MasterResume = {
    basics: { name: "Test Candidate", contacts: [] },
    education: [],
    experience: [{ id: "w1", title: "Software Engineer Intern (CPT)", org: "Acme Pay", dates: "2025 - Present", location: "Remote", bullets: [{ id: "w1-1", text: "Built a retry service in Go." }] }],
    projects: [{ id: "p1", name: "Visa: F-1 tracker", stack: "TypeScript", bullets: [] }],
    skills: [],
    additional: [],
  };
  const { resume, heldBack } = shareableResume(master);
  assert.equal(resume.experience[0]!.title, "(held back)");
  assert.equal(resume.experience[0]!.org, "Acme Pay");
  assert.equal(resume.experience[0]!.bullets.length, 1);
  assert.equal(resume.projects[0]!.name, "(held back)");
  assert.equal(heldBack, 2);
  assert.doesNotMatch(JSON.stringify(resume), /CPT|F-1/);
});

test("what the filler typed into a private question is never shown", () => {
  const fields: FilledField[] = [
    { label: "First name", kind: "text", required: true, action: "filled", answerKey: "first_name", note: "First name", sensitive: false, ask: false },
    { label: "Are you legally allowed to work here?", kind: "select", required: true, action: "filled", answerKey: "authorized_to_work", note: "Authorized to work: SENTINEL-YES", sensitive: true, ask: false },
    { label: "Self-identify", kind: "select", required: false, action: "filled", answerKey: "gender", note: "SENTINEL-GENDER", sensitive: false, ask: false },
    { label: "Why us?", kind: "textarea", required: true, action: "needs_you", answerKey: null, note: "an open question; left for you", sensitive: false, ask: true },
  ];
  const shared = shareableFields(fields);
  assert.ok(!JSON.stringify(shared).includes("SENTINEL"));
  assert.equal(shared[0]!.note, "First name");
  assert.equal(shared[1]!.done, "filled");
  assert.equal(shared[3]!.done, "left for the user");
});

test("a private value is found only as a whole word", () => {
  assert.equal(showsPrivate("Citizenship: Brazil", ["Brazil"]), true);
  assert.equal(showsPrivate("Brazilian Real", ["Brazil"]), false);
  assert.equal(showsPrivate("anything", []), false);
});

test("age, pregnancy, faith, orientation and a criminal record are held back like the other protected facts", async () => {
  const { touchesProtectedTopic } = await import("./privacy.ts");
  for (const text of [
    "Date of birth: 1990-01-01",
    "Age: 34",
    "I'm 34 years old",
    "I am pregnant and due in May",
    "On maternity leave in 2023",
    "Religion: Example",
    "Sexual orientation: Example",
    "I am gay",
    "No criminal record",
    "Convicted in 2015",
  ]) {
    assert.equal(touchesProtectedTopic(text), true, text);
  }
  // Ordinary work words do not trip it.
  for (const text of ["Cut page load time by 30%", "Built an age-out job for stale caches", "Managed the stage gate review", "Led a team of 5 engineers"]) {
    assert.equal(touchesProtectedTopic(text), false, text);
  }
});
