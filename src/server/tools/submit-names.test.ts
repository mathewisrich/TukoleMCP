import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredJob } from "../../store/store.ts";
import { wordNotPassed } from "./apply.ts";

const job = (id: number, title: string, company: string) => ({ id, title, company }) as StoredJob;

test("a submit names only jobs that were passed: any other company, title word or id stops it", () => {
  const passed = [job(2, "Software Engineer", "Beta Labs")];
  for (const words of ["Submit it", "Submit the Beta Labs application", "Submit the software engineer one", "Submit job 2", "Yes, go ahead and submit it now please", "Submit it, then show me the tracker"]) {
    assert.equal(wordNotPassed(words, passed), null, words);
  }
  assert.equal(wordNotPassed("Submit the Stripe application", passed), "stripe");
  assert.equal(wordNotPassed("Submit the senior software engineer application", passed), "senior");
  assert.equal(wordNotPassed("Submit jobs 2 and 3", passed), "3");
  assert.equal(wordNotPassed("Submit the nursing application", passed), "nursing");
});

test("a company is said whole and an id after job or # is an id, while a title may be said short", () => {
  assert.equal(wordNotPassed("Submit the Datadog application", [job(4, "Data Engineer", "Databricks")]), "datadog");
  assert.equal(wordNotPassed("Submit the Databricks application", [job(4, "Data Engineer", "Databricks")]), null);
  const one = [job(3, "Machine Learning Engineer", "Acme")];
  for (const words of ["Submit job 1", "Submit number 1", "Submit #1"]) assert.equal(wordNotPassed(words, one), "1", words);
  assert.equal(wordNotPassed("Submit the 1 application", one), null);
  assert.equal(wordNotPassed("Submit the machine engineer one", one), null);
  assert.equal(wordNotPassed("Submit the Software Engineer 2 application", [job(5, "Software Engineer 2", "Beta")]), null);
  assert.equal(wordNotPassed("Submit these 2 applications", [job(5, "Designer", "Beta"), job(6, "Writer", "Beta")]), null);
  // "both" and "all" lead a name; they do not end the order.
  const two = [job(2, "Software Engineer", "Beta Labs"), job(3, "Designer", "Acme")];
  for (const words of ["Submit all the Stripe applications", "Submit both Stripe applications", "Submit both of the Stripe ones"]) assert.equal(wordNotPassed(words, two), "stripe", words);
  assert.equal(wordNotPassed("Submit both", two), null);
});
