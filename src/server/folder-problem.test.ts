import assert from "node:assert/strict";
import { test } from "node:test";
import { terminalHint } from "./serve-stdio.ts";
import { folderProblem } from "./folder-problem.ts";
import { explain } from "./server.ts";

const fsError = (code: string, path?: string): Error => Object.assign(new Error(`${code}: something, mkdir '${path}'`), { code, ...(path ? { path } : {}) });

test("each folder problem a newcomer can meet says what happened and what to do", () => {
  const cases: [string, RegExp][] = [
    ["EACCES", /^Tukole is not allowed to save files in \/Users\/t\/Documents\/Tukole\. Let your AI app use that folder .* then quit and reopen the app\.$/],
    ["EPERM", /not allowed to save files/],
    ["EROFS", /^\/Users\/t\/Documents\/Tukole is on a drive that cannot be written to\. Set TUKOLE_HOME/],
    ["ENOSPC", /^The disk is full, so Tukole could not save \/Users\/t\/Documents\/Tukole\. Free up some space, then try again\.$/],
    ["ENOTDIR", /because a file is in the way\. Move or rename that file/],
  ];
  for (const [code, said] of cases) {
    const message = folderProblem(fsError(code, "/Users/t/Documents/Tukole"))!;
    assert.match(message, said, code);
    // One or two sentences.
    assert.ok((message.match(/\. /g) ?? []).length <= 1, `${code}: ${message}`);
  }
});

test("SQLite's 'unable to open database file' names the folder; other errors are not folder problems", () => {
  const sqlite = Object.assign(new Error("unable to open database file"), { code: "ERR_SQLITE_ERROR" });
  assert.match(folderProblem(sqlite, "/Users/t/Documents/Tukole")!, /in \/Users\/t\/Documents\/Tukole\. Check that you can save files in that folder/);
  assert.equal(folderProblem(Object.assign(new Error("SQLITE_BUSY"), { code: "ERR_SQLITE_ERROR" })), null);
  assert.equal(folderProblem(new Error("boom")), null);
  assert.equal(folderProblem("EACCES"), null);
  assert.equal(folderProblem(null), null);
});

test("a tool that meets a folder problem answers with the plain words", () => {
  assert.match(explain(fsError("EACCES", "/Users/t/Documents/Tukole/resumes")), /^Tukole is not allowed to save files in \/Users\/t\/Documents\/Tukole\/resumes\./);
  // Any other error is said in plain words, never in its own (explain.test.ts).
  assert.doesNotMatch(explain(new Error("boom\nstack")), /boom|stack/);
});

test("started by hand in a terminal, the server says what it is for; started by an app, nothing", () => {
  assert.match(terminalHint(true)!, /waiting for an AI app such as Claude.*\n.*npx -y tukole-mcp init$/);
  assert.equal(terminalHint(false), null);
});
