import assert from "node:assert/strict";
import { test } from "node:test";
import { companyKey, companyLimit } from "./company-limit.ts";

test("a third application at one company is refused; the same job twice is not a new one", () => {
  const app = (id: number, jobId: number, company: string) => ({ id, jobId, company, title: "Engineer" });
  assert.equal(companyLimit([], { id: 9, company: "Acme" }).refusal, null);
  assert.equal(companyLimit([app(1, 1, "Acme")], { id: 9, company: "Acme" }).refusal, null);
  const third = companyLimit([app(1, 1, "Acme"), app(2, 2, "ACME ")], { id: 9, company: "acme" });
  assert.match(third.refusal!, /at most 2 applications at one company/);
  assert.equal(third.atCompany, 2);
  const again = companyLimit([app(1, 1, "Acme"), app(2, 2, "Acme")], { id: 2, company: "Acme" });
  assert.equal(again.refusal, null);
  assert.equal(again.already?.id, 2);
});

test("one company however its name is written, and a job recorded by hand is the same job", () => {
  for (const name of ["Acme Pay", "acme pay", "Acme Pay, Inc.", "ACME-PAY LLC", "acmepay.com", "jobs.acmepay.com", "www.acmepay.io"]) assert.equal(companyKey(name), "acmepay", name);
  assert.notEqual(companyKey("Acme"), companyKey("Acme Pay"));
  const app = (id: number, jobId: number | null, company: string, title?: string) => ({ id, jobId, company, title });
  // Recorded by hand (no job id) under the same title: the same job, not a second one.
  const byHand = companyLimit([app(1, null, "Acme Pay, Inc.", "Software Engineer")], { id: 9, company: "Acme Pay", title: "software  engineer" });
  assert.equal(byHand.already?.id, 1);
  assert.equal(byHand.atCompany, 0);
  const third = companyLimit([app(1, 1, "Acme Pay"), app(2, null, "acmepay.com", "Designer")], { id: 9, company: "ACME PAY", title: "Engineer" });
  assert.match(third.refusal!, /at most 2/);
});
