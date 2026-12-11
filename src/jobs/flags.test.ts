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
    "says it sponsors work visas (such as H-1B, O-1, E-3 or a green card)",
    "says students on OPT, STEM OPT or CPT are welcome",
  ]);
  assert.deepEqual(flagWords(["citizenship", "e_verify"]), ["asks for US citizenship", "says the employer uses E-Verify (needed for a STEM OPT extension)"]);
});

test("a flag with no wording of its own is still readable", () => {
  assert.deepEqual(flagWords(["some_new_flag"]), ["some new flag"]);
});
