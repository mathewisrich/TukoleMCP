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
 * Part 3 (A4) sign-in wall checks against made-up local 127.0.0.1 pages: Workday "Start Your Application",
 * Eightfold -> Workday, and iCIMS login walls stop cleanly ("needs an account"), type nothing, click nothing past
 * the job's Apply link, POST nothing, and close the window; a working guest form alongside a sign-in banner and
 * header password box is still filled without touching the header login form.
 */

const NOW = new Date();

const WORKDAY_WALL = `<!doctype html><html><head><meta charset="utf-8"><title>Start Your Application - Workday</title></head><body>
<h1>Start Your Application</h1>
<p>Senior Software Engineer - Example Co</p>
<div class="options">
  <button type="button" onclick="window.__clicks=(window.__clicks||[]);window.__clicks.push('wd-autofill');fetch('/event/wd-autofill',{method:'POST'})">Autofill with Resume</button>
  <button type="button" onclick="window.__clicks=(window.__clicks||[]);window.__clicks.push('wd-manual');fetch('/event/wd-manual',{method:'POST'})">Apply Manually</button>
  <button type="button" onclick="window.__clicks=(window.__clicks||[]);window.__clicks.push('wd-last');fetch('/event/wd-last',{method:'POST'})">Use My Last Application</button>
  <button type="button" onclick="window.__clicks=(window.__clicks||[]);window.__clicks.push('wd-linkedin');fetch('/event/wd-linkedin',{method:'POST'})">Apply With LinkedIn</button>
</div>
<hr>
<h2>Sign In</h2>
<form action="/login/workday" method="post">
  <label for="wd-email">Email Address</label><input id="wd-email" name="email" type="email" oninput="fetch('/event/wd-typed',{method:'POST'})">
  <label for="wd-pass">Password</label><input id="wd-pass" name="password" type="password" oninput="fetch('/event/wd-typed',{method:'POST'})">
  <button type="submit">Sign In</button>
  <a href="/create-account" onclick="fetch('/event/wd-create',{method:'POST'})">Create Account</a>
</form>
</body></html>`;

const EIGHTFOLD_JOB = `<!doctype html><html><head><meta charset="utf-8"><title>Eightfold Careers</title></head><body>
<h1>Software Engineer, Autonomous Vehicles</h1>
<p>Build next-generation systems at Example Robotics.</p>
<a id="apply-btn" href="/workday-wall">Apply Now</a>
</body></html>`;

const ICIMS_LOGIN = `<!doctype html><html><head><meta charset="utf-8"><title>Candidate Login - iCIMS</title></head><body>
<h1>Welcome! Sign in to apply</h1>
<p>Enter your email address to log in or create an account to continue your application.</p>
<form action="/login/icims" method="post">
  <label for="ic-email">Email Address *</label><input id="ic-email" name="email" type="email" required oninput="fetch('/event/ic-typed',{method:'POST'})">
  <label for="ic-pass">Password *</label><input id="ic-pass" name="password" type="password" required oninput="fetch('/event/ic-typed',{method:'POST'})">
  <button type="submit">Sign In</button>
  <button type="button" onclick="fetch('/event/ic-create',{method:'POST'})">Create Account</button>
</form>
</body></html>`;

const GUEST_PLUS_SIGNIN = `<!doctype html><html><head><meta charset="utf-8"><title>Apply - Guest Form With Sign-In Banner</title></head><body>
<header>
  <p>Already have an account? <a href="/icims-login">Sign in to apply faster</a></p>
  <form action="/login/header" method="post">
    <label for="hdr-email">Account Email</label><input id="hdr-email" name="login_email" type="email">
    <label for="hdr-pass">Password</label><input id="hdr-pass" name="login_password" type="password">
    <button type="submit">Log In</button>
  </form>
</header>
<main>
  <h1>Software Engineer Application</h1>
  <form id="app-form" action="/send/guest" method="post">
    <label for="g-fn">First Name *</label><input id="g-fn" name="first_name" required>
    <label for="g-ln">Last Name *</label><input id="g-ln" name="last_name" required>
    <label for="g-em">Email *</label><input id="g-em" name="email" type="email" required>
    <label for="g-ph">Phone</label><input id="g-ph" name="phone" type="tel">
    <button type="submit">Submit application</button>
  </form>
</main>
</body></html>`;

let site: Server;
let offHostSite: Server;
let offHostBase = "";
let offHostHits = 0;
let dir: string;
let tukole: Tukole;
let client: Client;
let browser: FormBrowser;
let typedOrClicked: string[] = [];
const posts: string[] = [];

function openPageCount(): number {
  const b = browser as unknown as {
    windows?: Map<boolean, { context: { pages(): { isClosed(): boolean }[] } }>;
  };
  let count = 0;
  if (b.windows instanceof Map) {
    for (const { context } of b.windows.values()) {
      count += context.pages().filter((p) => !p.isClosed()).length;
    }
  }
  return count;
}

before(async () => {
  if (NO_BROWSER) return;
  dir = await mkdtemp(path.join(tmpdir(), "tukole-signin-walls-"));
  site = createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "POST") {
      req.resume();
      req.on("end", () => {
        posts.push(url);
        if (url.startsWith("/event/")) {
          typedOrClicked.push(url);
          return void res.writeHead(204).end();
        }
        if (url.startsWith("/login/")) {
          typedOrClicked.push(`POST ${url}`);
          return void res.writeHead(200, { "content-type": "text/html" }).end("<h1>Logged in</h1>");
        }
        res.writeHead(200, { "content-type": "text/html" }).end("<h1>OK</h1>");
      });
      return;
    }
    if (url.startsWith("/workday-wall")) return void res.writeHead(200, { "content-type": "text/html" }).end(WORKDAY_WALL);
    if (url.startsWith("/eightfold-job")) return void res.writeHead(200, { "content-type": "text/html" }).end(EIGHTFOLD_JOB);
    if (url.startsWith("/icims-login")) return void res.writeHead(200, { "content-type": "text/html" }).end(ICIMS_LOGIN);
    if (url.startsWith("/icims-header-offhost")) {
      return void res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><html><head><meta charset="utf-8"><title>Academic Careers - iCIMS</title></head><body>
        <header><nav><a href="${offHostBase}/admissions/how-apply">Apply</a></nav></header>
        <main><h1>00001561 - Chemistry</h1><p>This posting has moved or no longer has an application form here.</p></main>
      </body></html>`);
    }
    if (url.startsWith("/icims-wall-header")) {
      return void res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><html><head><meta charset="utf-8"><title>Academic Careers - iCIMS</title></head><body>
        <header><nav><a href="${offHostBase}/admissions/how-apply">Apply</a></nav></header>
        <iframe src="/icims-login"></iframe>
      </body></html>`);
    }
    if (url.startsWith("/guest-with-signin")) return void res.writeHead(200, { "content-type": "text/html" }).end(GUEST_PLUS_SIGNIN);
    if (url.startsWith("/create-account")) {
      typedOrClicked.push("GET /create-account");
      return void res.writeHead(200, { "content-type": "text/html" }).end("<h1>Create Account</h1>");
    }
    res.writeHead(404).end();
  });
  offHostSite = createServer((_req, res) => {
    offHostHits++;
    res.writeHead(200, { "content-type": "text/html" }).end("<h1>Admissions How To Apply</h1>");
  });
  await new Promise<void>((resolve) => offHostSite.listen(0, "127.0.0.1", resolve));
  offHostBase = `http://127.0.0.1:${(offHostSite.address() as AddressInfo).port}`;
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
      listing("Workday Wall Role", "/workday-wall", "Workday Wall Co"),
      listing("Eightfold To Workday Role", "/eightfold-job", "Eightfold Co"),
      listing("iCIMS Login Role", "/icims-login", "Icims Co"),
      listing("iCIMS Off-Host Header Closed Role", "/icims-header-offhost", "Icims Header Closed Co"),
      listing("iCIMS Off-Host Header Login Role", "/icims-wall-header", "Icims Header Wall Co"),
      listing("Guest Form Role", "/guest-with-signin", "Guest Banner Co"),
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
  client = await connectClient(tukole, "signin-walls-test");
});

after(async () => {
  await client?.close();
  await tukole?.close();
  await new Promise<void>((resolve) => (site ? site.close(() => resolve()) : resolve()));
  await new Promise<void>((resolve) => (offHostSite ? offHostSite.close(() => resolve()) : resolve()));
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

async function jobIdFor(company: string): Promise<number> {
  const found = await call("find_jobs", { companies: [company] });
  assert.ok(found.ok, found.text);
  const id = found.body["jobs"]?.[0]?.["id"] as number | undefined;
  assert.equal(typeof id, "number", `no job id for ${company}: ${found.text}`);
  return id!;
}

for (const [label, company, maxHops] of [
  ["3.1 Workday Start Your Application wall stops cleanly", "Workday Wall Co", 0],
  ["3.2 Eightfold posting -> Workday wall stops cleanly", "Eightfold Co", 1],
  ["3.3 iCIMS sign-in wall stops cleanly", "Icims Co", 0],
] as const) {
  test(label, { skip: NO_BROWSER, timeout: 60_000 }, async () => {
    typedOrClicked = [];
    const postsBefore = posts.length;
    const pagesBefore = openPageCount();
    const id = await jobIdFor(company);
    const fill = await call("fill_application", { job_id: id });
    assert.equal(fill.body["form_found"], false, fill.text);
    assert.match(fill.text, /needs an account/i);
    const hops = Array.isArray(fill.body["reached_by"]) ? (fill.body["reached_by"] as string[]) : [];
    assert.ok(hops.length <= maxHops, `expected <= ${maxHops} hops, got ${JSON.stringify(hops)}`);
    assert.deepEqual(typedOrClicked, [], `wall was touched: ${JSON.stringify(typedOrClicked)}`);
    assert.equal(posts.length - postsBefore, 0, "sign-in wall must not receive any POST");
    assert.doesNotMatch(
      String(fill.body["note"] ?? ""),
      /followed\s+"[^"]*(?:Apply Manually|Autofill with Resume|Use My Last|Apply With LinkedIn|Sign In|Create Account)/i,
    );
    assert.equal(browser.form(id), null, "sign-in wall must not leave an open handle");
    assert.ok(openPageCount() <= pagesBefore, `window leaked (${pagesBefore} -> ${openPageCount()})`);
  });
}

test("3.4 guest form beside a sign-in banner and header password box is filled without touching the header login", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const id = await jobIdFor("Guest Banner Co");
  const fill = await call("fill_application", { job_id: id });
  assert.ok(fill.ok, fill.text);
  assert.equal(fill.body["form_found"], true, fill.text);
  const page = browser.form(id)?.page;
  assert.ok(page);
  const vals = await page.evaluate(() => ({
    fn: (document.getElementById("g-fn") as HTMLInputElement)?.value ?? "",
    ln: (document.getElementById("g-ln") as HTMLInputElement)?.value ?? "",
    em: (document.getElementById("g-em") as HTMLInputElement)?.value ?? "",
    hdrPass: (document.getElementById("hdr-pass") as HTMLInputElement)?.value ?? "",
  }));
  assert.equal(vals.fn, "Test");
  assert.equal(vals.ln, "Candidate");
  assert.equal(vals.em, "test@example.com");
  assert.equal(vals.hdrPass, "");
});

test("3.5 iCIMS posting with off-host header Apply link and no form stops cleanly without following header link", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  offHostHits = 0;
  const pagesBefore = openPageCount();
  const id = await jobIdFor("Icims Header Closed Co");
  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.body["form_found"], false, fill.text);
  assert.equal(offHostHits, 0, "off-host header Apply link must never be followed");
  assert.deepEqual(fill.body["reached_by"] ?? [], []);
  assert.match(String(fill.body["note"] ?? ""), /no application form/i);
  assert.ok(openPageCount() <= pagesBefore);
});

test("3.6 iCIMS posting with off-host header Apply link and iCIMS sign-in frame stops with needs an account", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  offHostHits = 0;
  const pagesBefore = openPageCount();
  const id = await jobIdFor("Icims Header Wall Co");
  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.body["form_found"], false, fill.text);
  assert.equal(offHostHits, 0, "off-host header Apply link must never be followed");
  assert.deepEqual(fill.body["reached_by"] ?? [], []);
  assert.match(fill.text, /needs an account/i);
  assert.ok(openPageCount() <= pagesBefore);
});
