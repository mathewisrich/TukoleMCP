import assert from "node:assert/strict";
import { test } from "node:test";
import { formChanges } from "./form-browser.ts";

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
