import assert from "node:assert/strict";
import { test } from "node:test";
import { flagWords } from "./flags.ts";

test("each flag is said in plain words", () => {
  assert.deepEqual(flagWords(["citizen_or_pr", "clearance", "no_sponsorship"]), [
    "asks for US citizenship or permanent residence (a green card)",
    "asks for a security clearance",
    "says no visa sponsorship",
  ]);
  assert.deepEqual(flagWords(["sponsors_visa", "welcomes_opt_cpt"]), [
    "says it sponsors work visas",
    "says students on OPT, STEM OPT or CPT are welcome",
  ]);
  assert.deepEqual(flagWords(["citizenship", "e_verify"]), ["asks for US citizenship", "says the employer uses E-Verify (needed for a STEM OPT extension)"]);
});

test("a posting that says it sponsors visas is not said to name any visa", () => {
  // The flag is set by "we sponsor visas" alone, so its words must not suggest the posting named H-1B or a green card.
  assert.doesNotMatch(flagWords(["sponsors_visa"])[0]!, /H-1B|O-1|E-3|green card|such as/i);
});

test("hidden text is said to have been found, never to have been removed in full", () => {
  // A class hidden by a style sheet cannot be told from the markup, so some hidden text may stay in.
  const [words] = flagWords(["hidden_text"]);
  assert.match(words!, /hidden text/);
  assert.match(words!, /what could be told apart was removed/);
  assert.doesNotMatch(words!, /which was removed/);
});

test("a flag with no wording of its own is still readable", () => {
  assert.deepEqual(flagWords(["some_new_flag"]), ["some new flag"]);
});
