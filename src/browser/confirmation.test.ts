import assert from "node:assert/strict";
import { test } from "node:test";
import { looksSubmitted } from "./confirmation.ts";

test("a submitted application is recognised from the job system's own confirmation", () => {
  const form = "https://jobs.lever.co/acme/1/apply";
  assert.equal(looksSubmitted(form, "https://jobs.lever.co/acme/1/thanks", ""), true);
  assert.equal(looksSubmitted(form, form, "Thank you for applying to Acme."), true);
  assert.equal(looksSubmitted(form, form, "Your application has been submitted"), true);
  assert.equal(looksSubmitted(form, form, "Submit application"), false);
  assert.equal(looksSubmitted(form, form, "Thanks for visiting our careers page"), false);
});
