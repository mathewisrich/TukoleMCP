// page.evaluate() below runs inside the page, so this file needs the browser's types.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { offlineFinder, offlineLinkReader, offlinePostingReader, type OfflineJobs } from "../jobs/finder.ts";
import { createServer as createTukole } from "../server/server.ts";
import { homePaths, type Home } from "../store/home.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { FormBrowser } from "./form-browser.ts";

/**
 * Filling an open application again, in Tukole's own Chromium against a made-up form on 127.0.0.1. What is in a box
 * stays, since the user may have set it by hand. An empty box is filled again: a page that re-draws itself can wipe
 * answers, and a fact saved since the first fill can answer a question that was left. No request leaves this machine.
 */

const NOW = new Date();
const GITHUB = "- GitHub: github.com/test-candidate\n";
const FORM = `<!doctype html><html><head><title>Apply: Clerk</title></head><body>
<h1>Clerk</h1>
<form action="/send" method="post">
  <label for="fn">First Name *</label><input id="fn" name="first_name" required>
  <label for="ln">Last Name *</label><input id="ln" name="last_name" required>
  <label for="em">Email *</label><input id="em" name="email" type="email" required>
  <label for="ph">Phone</label><input id="ph" name="phone" type="tel">
  <label for="gh">GitHub</label><input id="gh" name="github">
  <button type="submit">Submit application</button>
</form></body></html>`;

let site: Server;
let dir: string;
let home: Home;
let client: Client;
let browser: FormBrowser;
let closeServer: () => Promise<void>;

before(async () => {
  if (NO_BROWSER) return;
  dir = await mkdtemp(path.join(tmpdir(), "tukole-refill-"));
  site = createServer((req, res) => {
    if (req.method !== "GET") return void res.writeHead(405).end();
    if (!(req.url ?? "").startsWith("/apply")) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html" }).end(FORM);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

  home = homePaths(path.join(dir, "Tukole"));
  await mkdir(home.dir, { recursive: true });
  // No GitHub at first: the user saves it after the first fill.
  await writeFile(home.factsFile, SAMPLE_FACTS.replace(GITHUB, ""));
  const listing = {
    title: "Clerk", company: "Alpha Words", location: "Remote - Austin, TX", remote: true, url: `${base}/apply`, postedAt: NOW.toISOString(), pay: null, yearsRequired: null,
    flags: [], postingRead: true, source: { kind: "listing" as const, feed: "fixture" }, foundBy: ["listings" as const], score: 1, why: [], matched: [],
  };
  const data: OfflineJobs = { jobs: [listing], postings: {} };
  browser = new FormBrowser({ allowLocal: true, download: false, env: process.env, jobSystemHosts: ["127.0.0.1"] });
  const made = await createTukole({
    home,
    env: { TUKOLE_ALLOW_LOCAL_FORMS: "1" },
    findLive: offlineFinder(data, () => NOW),
    readPosting: offlinePostingReader(data),
    readLink: offlineLinkReader(data, true),
    people: { webSearch: null, fetchText: async () => null },
    browser,
  });
  closeServer = made.close;
  client = await connectClient(made, "refill-test");
});

after(async () => {
  await client?.close();
  await closeServer?.();
  await new Promise<void>((resolve) => (site ? site.close(() => resolve()) : resolve()));
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; text: string; body: Record<string, any> }> {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[]).map((c) => c.text).join("\n");
  let body: Record<string, any> = {};
  try {
    body = JSON.parse(text) as Record<string, any>;
  } catch {
    // A refusal is one plain sentence.
  }
  return { ok: result.isError !== true, text, body };
}

test("filling again puts back what the page wiped, keeps what the user typed, and uses a fact saved since", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const found = await call("find_jobs", { companies: ["Alpha Words"] });
  const jobId = found.body["jobs"][0]["id"] as number;
  const first = await call("fill_application", { job_id: jobId });
  assert.ok(first.ok, first.text);
  const page = browser.form(jobId)?.page;
  assert.ok(page, "the form stays open after the first fill");
  const boxes = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("input")].map((i) => [i.name, i.value])));
  assert.equal((await boxes())["github"], "", "no GitHub is saved yet");

  // The page re-draws and loses the name and email; the user types their own phone number.
  await page.evaluate(() => {
    for (const id of ["fn", "ln", "em"]) (document.getElementById(id) as HTMLInputElement).value = "";
    (document.getElementById("ph") as HTMLInputElement).value = "555-555-0199";
  });
  // The user saves their GitHub.
  await writeFile(home.factsFile, SAMPLE_FACTS);

  const again = await call("fill_application", { job_id: jobId });
  assert.ok(again.ok, again.text);
  assert.equal(browser.form(jobId)?.page, page, "the same page, not a new one");
  const now = await boxes();
  assert.equal(now["first_name"], "Test");
  assert.equal(now["last_name"], "Candidate");
  assert.equal(now["email"], "test@example.com");
  assert.equal(now["phone"], "555-555-0199", "the number the user typed stays");
  assert.equal(now["github"], "github.com/test-candidate", "the fact saved since the first fill is used");
  assert.deepEqual(again.body["required_questions_for_the_user"] ?? [], [], again.text);
});
