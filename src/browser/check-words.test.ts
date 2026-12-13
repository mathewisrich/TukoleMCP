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
import { homePaths } from "../store/home.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { FormBrowser } from "./form-browser.ts";
import { KEPT_EMPTY } from "./match.ts";

/**
 * Questions that only mention the words of a robot check, and a box the form asks everyone to leave empty, in
 * Tukole's own headless Chromium against made-up forms served from 127.0.0.1. An ordinary question is answered
 * and sent; a box to leave empty stays empty and does not hold the form; a real check still does. No request
 * leaves this machine. Skipped when Tukole's Chromium is not installed.
 */

const NOW = new Date();
const FORM = (action: string, extra: string): string => `<!doctype html><html><head><title>Apply: Clerk</title></head><body>
<h1>Clerk</h1>
<form action="${action}" method="post">
  <label for="fn">First Name *</label><input id="fn" name="first_name" required>
  <label for="ln">Last Name *</label><input id="ln" name="last_name" required>
  <label for="em">Email *</label><input id="em" name="email" type="email" required>
  ${extra}
  <button type="submit">Submit application</button>
</form></body></html>`;
const ORDINARY = FORM(
  "/send-ordinary",
  `<label for="sc">Are you willing to undergo a background and security check?</label><select id="sc" name="security"><option value="">Select...</option><option>Yes</option><option>No</option></select>
  <label for="pc">Percentage in 10+2</label><input id="pc" name="percentage">
  <label for="hp">Leave this field empty</label><input id="hp" name="trap">`,
);
const CHECKED = FORM("/send-checked", `<label for="code">Security code</label><input id="code" name="code">`);
const ROBOT_BOX = FORM(
  "/send-robot",
  `<label><input id="robot" name="robot" type="checkbox" onclick="fetch('/robot-clicked',{method:'POST'})"> I am not a robot</label>`,
);
const THANKS = `<!doctype html><html><body><h1>Thank you for applying!</h1><p>Your application has been received.</p></body></html>`;

let site: Server;
const posts: { path: string; body: string }[] = [];
let dir: string;
let client: Client;
let closeServer: () => Promise<void>;

before(async () => {
  if (NO_BROWSER) return;
  const root = process.env["TUKOLE_TEST_BROWSER_TMP"] ?? tmpdir();
  await mkdir(root, { recursive: true });
  dir = await mkdtemp(path.join(root, "tukole-words-"));
  process.env["TMPDIR"] = dir;

  site = createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "POST") {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString("latin1")));
      req.on("end", () => {
        posts.push({ path: url, body });
        res.writeHead(303, { location: "/thanks" }).end();
      });
      return;
    }
    const page = url.startsWith("/ordinary") ? ORDINARY : url.startsWith("/checked") ? CHECKED : url.startsWith("/robot") ? ROBOT_BOX : url.startsWith("/thanks") ? THANKS : null;
    if (page === null) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html" }).end(page);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

  const home = homePaths(path.join(dir, "Tukole"));
  await mkdir(home.dir, { recursive: true });
  await writeFile(home.factsFile, SAMPLE_FACTS.replace("SENTINEL-AUTH-YES", "Yes").replace("SENTINEL-SPONSOR", "No"));
  const listing = (title: string, url: string, company: string) => ({
    title, company, location: "Remote - Austin, TX", remote: true, url, postedAt: NOW.toISOString(), pay: null, yearsRequired: null, flags: [],
    postingRead: true, source: { kind: "listing" as const, feed: "fixture" }, foundBy: ["listings" as const], score: 1, why: [], matched: [],
  });
  const data: OfflineJobs = { jobs: [listing("Clerk", `${base}/ordinary`, "Alpha Words"), listing("Clerk", `${base}/checked`, "Bravo Words"), listing("Clerk", `${base}/robot`, "Charlie Robot")], postings: {} };
  const made = await createTukole({
    home,
    env: { TUKOLE_ALLOW_LOCAL_FORMS: "1" },
    findLive: offlineFinder(data, () => NOW),
    readPosting: offlinePostingReader(data),
    readLink: offlineLinkReader(data, true),
    people: { webSearch: null, fetchText: async () => null },
    browser: new FormBrowser({ allowLocal: true, download: false, env: process.env, jobSystemHosts: ["127.0.0.1"] }),
  });
  closeServer = made.close;
  client = await connectClient(made, "check-words-test");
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

async function jobAt(company: string): Promise<number> {
  const found = await call("find_jobs", { companies: [company] });
  assert.equal(found.body["listed"], 1, found.text);
  return found.body["jobs"][0]["id"] as number;
}

test("a question that only mentions a security check or a sum is answered and sent, and a box to leave empty stays empty", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const jobId = await jobAt("Alpha Words");
  const filled = await call("fill_application", { job_id: jobId });
  assert.ok(filled.ok, filled.text);
  assert.doesNotMatch(filled.text, /a check that a person is there/);

  const security = await call("change_form_answer", { job_id: jobId, question: "Are you willing to undergo a background and security check?", answer: "Yes" });
  assert.equal(security.body["done"], true, security.text);
  const percentage = await call("change_form_answer", { job_id: jobId, question: "Percentage in 10+2", answer: "86" });
  assert.equal(percentage.body["done"], true, percentage.text);
  // The box the form asks everyone to leave empty is never typed into, whoever asks.
  const trap = await call("change_form_answer", { job_id: jobId, question: "Leave this field empty", answer: "anything" });
  assert.equal(trap.body["done"], false, trap.text);
  assert.equal(trap.body["note"], KEPT_EMPTY);

  const sent = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(sent.ok, sent.text);
  assert.equal(sent.body["results"][0]["button_pressed"], true, sent.text);
  assert.equal(sent.body["results"][0]["submitted"], true, sent.text);
  const arrived = posts.filter((p) => p.path === "/send-ordinary");
  assert.equal(arrived.length, 1);
  const body = new URLSearchParams(arrived[0]!.body);
  assert.equal(body.get("security"), "Yes");
  assert.equal(body.get("percentage"), "86");
  assert.equal(body.get("trap"), "");
});

test("a box that is only a security code still waits for the user, required or not", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const jobId = await jobAt("Bravo Words");
  const filled = await call("fill_application", { job_id: jobId });
  assert.ok(filled.ok, filled.text);
  assert.match(filled.body["checks_the_user_must_clear"]?.[0] ?? "", /Security code.*only you clear it/, filled.text);
  const typed = await call("change_form_answer", { job_id: jobId, question: "Security code", answer: "1234" });
  assert.equal(typed.body["done"], false, typed.text);
  assert.match(typed.body["note"], /only you clear it/);
  const tried = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(tried.ok, tried.text);
  assert.equal(tried.body["results"][0]["button_pressed"], false, tried.text);
  assert.match(tried.body["results"][0]["note"], /only the user clears/);
  assert.equal(posts.filter((p) => p.path === "/send-checked").length, 0);
});

test("an inline 'I am not a robot' checkbox is reported in checks_the_user_must_clear at fill time and never ticked", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const jobId = await jobAt("Charlie Robot");
  const filled = await call("fill_application", { job_id: jobId });
  assert.ok(filled.ok, filled.text);
  const checks = (filled.body["checks_the_user_must_clear"] as string[]) ?? [];
  assert.ok(checks.some((c) => /I am not a robot/i.test(c) && /never ticks/i.test(c)), filled.text);
  assert.match(String(filled.body["next"] ?? ""), /visible: true/, filled.text);
  assert.equal(posts.filter((p) => p.path === "/robot-clicked").length, 0, "Tukole must never tick an inline robot checkbox");

  const tried = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(tried.ok, tried.text);
  assert.equal(tried.body["results"][0]["button_pressed"], false, tried.text);
  assert.equal(posts.filter((p) => p.path === "/send-robot").length, 0);
  assert.equal(posts.filter((p) => p.path === "/robot-clicked").length, 0);
});
