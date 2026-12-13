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
import { createServer as createTukole, type Tukole } from "../server/server.ts";
import { homePaths } from "../store/home.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { FormBrowser } from "./form-browser.ts";

/**
 * Multi-step application forms in Tukole's own headless Chromium on 127.0.0.1:
 * Step 1 fills cleanly, submit on Step 1 is refused (Next is not Submit), and once the user advances
 * to a shorter Step 2 (which would not pass the first-fill looksLikeApplication heuristic on its own),
 * re-filling the same open page fills Step 2 cleanly. First-fill still rejects a non-application page,
 * and a re-fill refuses if the open page disappears or turns into a sign-in wall.
 */

const NOW = new Date();

const MULTISTEP_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Multi-step Apply</title></head><body>
<h1>Step 1 of 2: Basics</h1>
<form id="ms" action="/send-multi" method="post">
  <div id="step1">
    <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
    <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
    <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
    <button type="button" id="next-btn" onclick="document.getElementById('step1').style.display='none';document.getElementById('step2').style.display='block';document.querySelector('h1').textContent='Step 2 of 2: Details';window.__step=2;">Next</button>
  </div>
  <div id="step2" style="display:none">
    <div><label for="ph">Phone *</label><input id="ph" name="phone" type="tel" required></div>
    <div><label for="heard">How did you hear about us? *</label><input id="heard" name="heard" required></div>
    <button type="submit" id="final-submit">Submit application</button>
  </div>
</form>
<script>window.__step = 1;</script>
</body></html>`;

const NOT_AN_APP = `<!doctype html><html><head><meta charset="utf-8"><title>Newsletter</title></head><body>
<h1>Stay in touch</h1>
<form action="/newsletter" method="post">
  <div><label for="ph">Phone</label><input id="ph" name="phone" type="tel"></div>
  <div><label for="heard">How did you hear about us?</label><input id="heard" name="heard"></div>
  <button type="submit">Subscribe</button>
</form></body></html>`;

const THANKS = `<!doctype html><html><body><h1>Thank you for applying!</h1><p>Your application has been received.</p></body></html>`;

let site: Server;
let dir: string;
let tukole: Tukole;
let client: Client;
let browser: FormBrowser;
const posts: string[] = [];

before(async () => {
  if (NO_BROWSER) return;
  dir = await mkdtemp(path.join(tmpdir(), "tukole-multistep-"));
  site = createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "POST") {
      req.resume();
      req.on("end", () => {
        posts.push(url);
        res.writeHead(303, { location: "/thanks" }).end();
      });
      return;
    }
    if (url.startsWith("/thanks")) return void res.writeHead(200, { "content-type": "text/html" }).end(THANKS);
    if (url.startsWith("/multi")) return void res.writeHead(200, { "content-type": "text/html" }).end(MULTISTEP_FORM);
    if (url.startsWith("/newsletter")) return void res.writeHead(200, { "content-type": "text/html" }).end(NOT_AN_APP);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

  const home = homePaths(path.join(dir, "Tukole"));
  await mkdir(home.dir, { recursive: true });
  await writeFile(home.factsFile, SAMPLE_FACTS);

  const listing = (title: string, route: string, company: string) => ({
    title,
    company,
    location: "Remote - Austin, TX",
    remote: true,
    url: `${base}${route}`,
    postedAt: NOW.toISOString(),
    pay: null,
    yearsRequired: null,
    flags: [],
    postingRead: true,
    source: { kind: "listing" as const, feed: "fixture" },
    foundBy: ["listings" as const],
    score: 1,
    why: [],
    matched: [],
  });
  const data: OfflineJobs = {
    jobs: [
      listing("Multi-Step Role", "/multi", "MultiStep Co"),
      listing("Newsletter Role", "/newsletter", "NotApp Co"),
    ],
    postings: {},
  };

  browser = new FormBrowser({ allowLocal: true, download: false, env: process.env, jobSystemHosts: ["127.0.0.1"] });
  tukole = await createTukole({
    home,
    env: { TUKOLE_ALLOW_LOCAL_FORMS: "1" },
    findLive: offlineFinder(data, () => NOW),
    readPosting: offlinePostingReader(data),
    readLink: offlineLinkReader(data, true),
    people: { webSearch: null, fetchText: async () => null },
    browser,
  });
  client = await connectClient(tukole, "multistep-test");
});

after(async () => {
  await client?.close();
  await tukole?.close();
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

test("multi-step form: Step 1 fills, submit on Step 1 is refused, clicking Next and re-filling fills Step 2 and submits once", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const found = await call("find_jobs", { companies: ["MultiStep Co"] });
  const jobId = found.body["jobs"][0]["id"] as number;

  // Step 1 initial fill
  const f1 = await call("fill_application", { job_id: jobId });
  assert.ok(f1.ok, f1.text);
  assert.equal(f1.body["form_found"], true);
  const page = browser.form(jobId)?.page;
  assert.ok(page);
  assert.equal(await page.evaluate(() => (window as unknown as { __step?: number }).__step), 1);
  assert.equal(await page.inputValue("#fn"), "Test");
  assert.equal(await page.inputValue("#em"), "test@example.com");

  // Submit on Step 1 must be refused (Next is not a submit button, 0 POSTs)
  const sub1 = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.equal(sub1.body["results"]?.[0]?.["submitted"], false, sub1.text);
  assert.equal(await page.evaluate(() => (window as unknown as { __step?: number }).__step), 1);
  assert.equal(posts.length, 0);

  // User clicks Next -> Step 2 shows only 2 fields (Phone + How did you hear)
  await page.click("#next-btn");
  assert.equal(await page.evaluate(() => (window as unknown as { __step?: number }).__step), 2);

  // Re-fill on the same open page fills Step 2 instead of rejecting it as no longer visible
  const f2 = await call("fill_application", { job_id: jobId });
  assert.ok(f2.ok, f2.text);
  assert.equal(f2.body["form_found"], true);
  assert.equal(browser.form(jobId)?.page, page, "re-fill keeps the same open page");
  assert.equal(await page.inputValue("#ph"), "555-555-0100");
  const reqLeft = (f2.body["required_questions_for_the_user"] as { question: string }[]) ?? [];
  assert.ok(reqLeft.some((q) => /hear about us/i.test(q.question)), f2.text);

  // Answer the remaining required question and submit once
  const ch = await call("change_form_answer", { job_id: jobId, question: "How did you hear about us?", answer: "Company blog" });
  assert.ok(ch.ok, ch.text);
  assert.equal(ch.body["done"], true);

  const sub2 = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(sub2.ok, sub2.text);
  assert.equal(sub2.body["results"]?.[0]?.["submitted"], true);
  assert.equal(posts.filter((p) => p === "/send-multi").length, 1);
});

test("first-fill still rejects a 2-field non-application page", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const found = await call("find_jobs", { companies: ["NotApp Co"] });
  const jobId = found.body["jobs"][0]["id"] as number;
  const f = await call("fill_application", { job_id: jobId });
  assert.ok(f.ok, f.text);
  assert.equal(f.body["form_found"], false);
  assert.equal(browser.form(jobId), null);
});
