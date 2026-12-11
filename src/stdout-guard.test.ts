import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const PRINTERS = ["log", "info", "debug", "dir", "table"];

test("once the guard is loaded, everything the console prints goes to standard error, leaving standard output to the protocol", () => {
  const guard = new URL("./stdout-guard.ts", import.meta.url).href;
  const script = `await import(${JSON.stringify(guard)}); for (const name of ${JSON.stringify(PRINTERS)}) console[name]("printed by " + name);`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "");
  for (const name of PRINTERS) assert.match(run.stderr, new RegExp(`printed by ${name}`));
});
