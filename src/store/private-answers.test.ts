import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseFacts, shareableFacts } from "./facts.ts";
import { savePrivateAnswers } from "./private-answers.ts";

test("private choices round-trip as private lines, preserving other edits and rejecting Markdown or replacement", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "private-answers-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "facts.md");
  const original = "## Private: form answers\r\n- Gender:\r\n## Other facts\n- Kept this line.\n";
  await writeFile(file, original);
  const picks = new Map([["gender", "PrivatePick"], ["veteran", "OtherPick"]]);
  await savePrivateAnswers(file, picks);
  const after = await readFile(file, "utf8");
  assert.ok(after.startsWith(original.replace("- Gender:", "- Gender: PrivatePick")));
  const profile = parseFacts(after);
  for (const [key, value] of picks) {
    assert.equal(profile.answers.get(key)?.value, value);
    assert.ok(profile.privateAnswers.has(key));
  }
  assert.doesNotMatch(JSON.stringify(shareableFacts(profile.facts)), /PrivatePick|OtherPick/);
  for (const [key, value] of [["gender", "Overwrite"], ["email", "test@example.com"], ["race", "A\n## Other facts\n- B"], ["race", "<!--"], ["race", "A {#id}"]] as const) {
    await assert.rejects(savePrivateAnswers(file, new Map([[key, value]])));
    assert.equal(await readFile(file, "utf8"), after);
  }
});
