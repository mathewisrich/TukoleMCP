import assert from "node:assert/strict";
import { test } from "node:test";
import { saysSubmit } from "./submit-words.ts";

test("plain instructions to submit pass", () => {
  for (const words of [
    "submit",
    "Submit it.",
    "yes submit",
    "go ahead and submit job 3",
    "send these 5",
    "Looks good, send it",
    "submit both",
    "ok send them",
    "send the application",
    "I checked it, submit it",
    "Yes, I want you to submit it.",
    "Submit it. Then send me the picture.",
    "I put in the missing answer in the window. Submit.",
  ]) {
    assert.equal(saysSubmit(words).ok, true, words);
  }
});

test("anything that is not a plain instruction to submit is refused", () => {
  for (const words of [
    "",
    "looks good",
    "fill it in",
    "don't submit yet",
    "do not submit until I check",
    "not yet, I want to look first",
    "wait before you submit",
    "should I submit this?",
    "can you submit it?",
    "submit it tomorrow",
    "never submit anything without asking",
    "hold off on submitting",
    // The user will send it themselves.
    "I'll submit it myself",
    "I will submit it myself.",
    "I'll send it myself",
    "Let me submit it",
    "I'm going to submit it on the site",
    // A question, even with more words after it.
    "Did you submit it? I want to know.",
    "The page says submit. Should I?",
    "what does submit mean? ok",
    "submit? no",
    "why did it not submit",
    // Someone else's words, and conditions.
    "The recruiter told me to submit by Friday",
    "Wait. Submit after I fix the answer",
    "If it looks right, submit it",
    "don't submit job 4, submit job 3",
    // Filled and sent in one breath: the user never saw the form filled.
    "Fill and submit job 3",
    "fill it in and send it",
  ]) {
    assert.equal(saysSubmit(words).ok, false, words);
  }
});
