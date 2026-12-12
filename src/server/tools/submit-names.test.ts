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
