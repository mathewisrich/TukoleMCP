import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

/**
 * Reading a resume PDF in a Node process of its own, as plain Node and made to look like Claude Desktop's built-in
 * Node: an Electron utility process, which pdf.js takes for a web page.
 */

const PDF = new URL("./pdf.ts", import.meta.url).href;
const RESUME = new URL("./fixtures/import/classic.pdf", import.meta.url);
const ELECTRON_LIKE = `Object.defineProperty(process.versions, "electron", { value: "45.7.0", enumerable: true }); process.type = "utility";`;

function readIn(electron: boolean): string {
  const run = `const { readFile } = await import("node:fs/promises");
    const { readPdf } = await import(${JSON.stringify(PDF)});
    const { pages, text } = await readPdf(await readFile(new URL(${JSON.stringify(RESUME.href)})));
    process.stderr.write("\\n" + JSON.stringify({ pages, text }));`;
  const args = [...(electron ? ["--import", `data:text/javascript,${encodeURIComponent(ELECTRON_LIKE)}`] : []), "--input-type=module", "--eval", run];
  // pdf.js writes its warnings to standard output, so the result goes to standard error, on a line of its own.
  const { stderr } = spawnSync(process.execPath, args, { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
  return stderr.trim().split("\n").at(-1) ?? "";
}

test("a resume PDF reads the same on Claude Desktop's built-in Node as on plain Node", () => {
  const node = JSON.parse(readIn(false)) as { pages: number; text: string };
  assert.equal(node.pages, 1);
  assert.match(node.text, /^Test Candidate\n/);
  assert.deepEqual(JSON.parse(readIn(true)), node);
});
