import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { toolResult } from "../server.ts";
import { SubmitResultSchema } from "./apply.ts";

const job = { job_id: 7, job: "Clerk at Acme", submitted: false, note: "a note" };

test("every branch of a submit reply fits its declared shape", () => {
  const branches = {
    confirmed: { ...job, submitted: true, button_pressed: true, in_the_tracker: true, stage: "applied" },
    unconfirmed: { ...job, button_pressed: true, in_the_tracker: true, stage: "sent, not confirmed", the_page_says: ["We have your details."] },
    turnedDown: { ...job, button_pressed: true, in_the_tracker: false, the_form_says: ["Please enter a valid email."] },
    code: { ...job, button_pressed: true, in_the_tracker: true, needs_code: true, stage: "waiting for the emailed code" },
    personCheck: { ...job, button_pressed: true, in_the_tracker: false, checks_the_user_must_clear: ["I'm not a robot"] },
    notPressed: { ...job, button_pressed: false, in_the_tracker: false },
    alreadyApplied: { ...job, button_pressed: false, in_the_tracker: true },
    stopped: { ...job, button_pressed: false, in_the_tracker: false },
    brokePartWay: { ...job, button_pressed: "not known", in_the_tracker: false },
  };
  for (const [branch, result] of Object.entries(branches)) assert.equal(SubmitResultSchema.safeParse(result).success, true, branch);
  assert.equal(SubmitResultSchema.safeParse({ ...job, button_pressed: "maybe", in_the_tracker: false }).success, false);
});

test("a result off its schema still comes back whole, as text, and is logged", () => {
  const schema = z.object({ done: z.boolean() });
  const logged: string[] = [];
  const fits = toolResult("t", { done: true }, schema, (line) => logged.push(line));
  assert.deepEqual(fits.structuredContent, { done: true });
  const off = toolResult("t", { done: "yes", receipt: "job 7 was sent" }, schema, (line) => logged.push(line));
  assert.equal(off.isError, true);
  assert.equal(off.structuredContent, undefined);
  assert.match(String((off.content[0] as { text: string }).text), /job 7 was sent/);
  assert.equal(logged.length, 1);
});
