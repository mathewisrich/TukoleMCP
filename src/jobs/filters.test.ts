import assert from "node:assert/strict";
import { test } from "node:test";
import { anyOf, cleanPhrases, passes } from "./filters.ts";

test("a filter is plain phrases; a star stands for a few words in between", () => {
  const filter = { phrases: ["AI-focused exercise", "interview * with AI tools"], notPhrases: ["without * AI"] };
  assert.equal(passes("As part of the interview process, you'll complete a brief AI focused exercise.", filter), true);
  assert.equal(passes("Our interview is done with AI tools at hand.", filter), true);
  assert.equal(passes("Complete interviews on your own, without real-time AI tools. Our interview is done with AI tools? No.", filter), false);
  assert.equal(passes("We build AI products.", filter), false);
  assert.equal(passes("The interview is long. Later you may train with AI tools.", filter), false);
});

test("phrases are escaped, cleaned and capped, so nothing written by a model becomes a pattern", () => {
  assert.equal(passes("pay is $200k (base)", { phrases: ["$200k (base)"], notPhrases: [] }), true);
  assert.equal(passes("aaaaaaaaaaaaaaaaaaaaaaaaaaaa", { phrases: ["(a+)+$"], notPhrases: [] }), false);
  assert.deepEqual(cleanPhrases(["  four-day   week ", "Four-day week", "a", "*", "x".repeat(90)]), ["four-day week"]);
  assert.equal(anyOf([]), null);
});
