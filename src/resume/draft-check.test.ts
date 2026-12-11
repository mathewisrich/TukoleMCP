import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDraft, entryHeadings, factsByEntry } from "./draft-check.ts";
import type { MasterResume } from "./master.ts";
import { Vocabulary } from "./vocabulary.ts";

const vocabulary = new Vocabulary({ x: { Payments: ["payment", "payments"], Webhooks: ["webhook", "webhooks"], Kubernetes: ["kubernetes"] } });
const master: MasterResume = {
  basics: { name: "Test Candidate", contacts: ["test@example.com"] },
  education: [],
  experience: [
    {
      id: "acme",
      title: "Software Engineer",
      dates: "2022 - Present",
      org: "Acme Payments",
      location: "Remote",
      bullets: [{ id: "acme-1", text: "Built card payments with signed webhooks for 300 merchants." }],
    },
  ],
  projects: [{ id: "tool", name: "LedgerLite", stack: "TypeScript", bullets: [{ id: "tool-1", text: "Wrote a small ledger app for a local bakery." }] }],
  skills: [{ label: "Languages", items: ["TypeScript"] }],
  additional: [],
};
const noTells = (): string[] => [];

test("a faithful rewording passes and an unchanged line passes", () => {
  const result = checkDraft(master, [
    { id: "acme-1", text: "Built signed webhooks and card payments for 300 merchants." },
    { id: "tool-1", text: "Wrote a small ledger app for a local bakery." },
  ], { vocabulary, tells: noTells });
  assert.equal(result.passed, 2);
  assert.equal(result.failed, 0);
  assert.equal(result.lines[0]!.original, "Built card payments with signed webhooks for 300 merchants.");
});

test("a line that adds a number, a skill or a name fails, with the reason", () => {
  const result = checkDraft(master, [
    { id: "acme-1", text: "Built card payments with signed webhooks for 900 merchants." },
    { id: "acme-1", text: "Built card payments on Kubernetes with signed webhooks for 300 merchants." },
    { id: "acme-1", text: "Built Stripe card payments with signed webhooks for 300 merchants." },
  ], { vocabulary, tells: noTells });
  assert.equal(result.failed, 3);
  assert.deepEqual(result.lines.map((l) => l.reason), ['adds the number "900"', 'adds the skill "Kubernetes"', 'adds the name "Stripe"']);
});

test("a line for a bullet that does not exist fails", () => {
  const [line] = checkDraft(master, [{ id: "made-up", text: "Led a team of 40." }], { vocabulary, tells: noTells }).lines;
  assert.equal(line!.ok, false);
  assert.equal(line!.original, null);
  assert.match(line!.reason!, /no bullet called made-up/);
});

test("a line that reads as machine-written fails", () => {
  const [line] = checkDraft(master, [{ id: "acme-1", text: "Built signed webhooks and card payments for 300 merchants." }], { vocabulary, tells: () => ["a stock phrase"] }).lines;
  assert.equal(line!.ok, false);
  assert.equal(line!.reason, "reads as machine-written (a stock phrase)");
});

test("a fact about the same work lets a line say more; one about other work does not", () => {
  const facts = factsByEntry(entryHeadings(master), [
    { section: "Acme", text: "At Acme the payments service handled 2,000 refunds a day without a double charge." },
    { section: "Other", text: "A different job where the team shipped 7,000 releases in one year of work." },
  ]);
  assert.equal(facts.get("acme")!.length, 1);
  assert.equal(facts.get("tool")!.length, 0);
  const result = checkDraft(master, [
    { id: "acme-1", text: "Built card payments with signed webhooks for 300 merchants, handling 2,000 refunds a day." },
    { id: "tool-1", text: "Wrote a small ledger app for a local bakery, used for 7,000 releases." },
  ], { vocabulary, tells: noTells, facts });
  assert.deepEqual(result.lines.map((l) => l.ok), [true, false]);
});
