import assert from "node:assert/strict";
import { test } from "node:test";
import { DATA } from "../data.ts";
import { WritingStyle } from "./style.ts";

const style = await WritingStyle.load(DATA.writingFile);

test("plain writing passes", () => {
  assert.deepEqual(style.tells("I built a payments app that 100 schools use to collect fees. I would like to do that work at a larger scale."), []);
  assert.deepEqual(style.tells("Hi Sam, I saw the role on your team. Could we talk for ten minutes this week?"), []);
});

test("the usual giveaways are caught", () => {
  const caught = (text: string): string => style.tells(text).join("; ");
  assert.match(caught("I built the app — and shipped it."), /dash/);
  assert.match(caught("I am excited to apply."), /i am excited/);
  assert.match(caught("This is not just a job, it is a calling."), /not just/);
  assert.match(caught("It isn't a tool. It's a platform."), /it's not X/);
  assert.match(caught("I leverage Postgres daily."), /leverage/);
  assert.match(caught("I shipped it, highlighting my commitment to quality."), /-ing/);
  assert.match(caught("The best part: it works."), /colon reveal/);
  assert.match(caught("Great role!"), /exclamation/);
});

test("words inside other words, and the person's own words, are not held against the text", () => {
  assert.deepEqual(style.tells("We unlocked the door."), []);
  assert.deepEqual(style.tells("Built a robust queue.", "Built a robust queue on Postgres."), []);
});

test("the editor's method and the outreach method are given as written", () => {
  assert.match(style.editorGuide(), /^HOW A CAREFUL RESUME EDITOR THINKS/);
  assert.match(style.editorGuide(), /1\. Read what the job asks for first/);
  assert.ok(style.outreachGuide().some((rule) => /at most 7 plain words/.test(rule)));
});

test("an empty style gives no guides and finds nothing", () => {
  const empty = WritingStyle.from({ rules: [], phrases: [], patterns: [] });
  assert.equal(empty.editorGuide(), "");
  assert.deepEqual(empty.outreachGuide(), []);
  assert.deepEqual(empty.tells("Anything at all!"), []);
});
