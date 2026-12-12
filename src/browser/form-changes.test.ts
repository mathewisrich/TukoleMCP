import assert from "node:assert/strict";
import { test } from "node:test";
import { DENIED, formChanges } from "./form-browser.ts";

test("what a page changed after the review is named by question, never by answer", () => {
  const shown = new Map<string, string | null>([["Email", "test@example.com"], ["Phone", "555-555-0100"], ["Gender", "Female"]]);
  assert.deepEqual(formChanges(shown, new Map(shown)), []);
  const now = new Map<string, string | null>([["Email", "someone-else@example.org"], ["Gender", "Female"], ["Share with partners", "ticked"], ["How did you hear?", null]]);
  const changes = formChanges(shown, now);
  assert.deepEqual(changes, [
    "changed by the page: Email",
    "added by the page: Share with partners (already answered)",
    "added by the page: How did you hear?",
    "removed by the page: Phone",
  ]);
  assert.doesNotMatch(changes.join(" "), /example|555|Female/);
});

test("only words that deny the send itself count as a refusal after the press", () => {
  for (const said of [
    "Your application could not be submitted. Please try again later.",
    "We were unable to process this. Your application was not sent.",
    "Something went wrong.",
    "There was a problem submitting your application.",
    "Your session has expired. Reload the page and start again.",
    "Too many requests. Slow down.",
    "Submission failed. Nothing was sent.",
    "Oops! We hit a snag. Give it another go in a few minutes.",
  ]) assert.equal(DENIED.test(said), true, said);
  for (const said of [
    "We have your details. Please check your email for next steps.",
    "Thanks for applying, we are unable to reply to every applicant.",
    "Your application is in. We will not share your details with anyone.",
    "Got it! You must confirm your email address within 24 hours.",
    "No errors were found.",
  ]) assert.equal(DENIED.test(said), false, said);
});
