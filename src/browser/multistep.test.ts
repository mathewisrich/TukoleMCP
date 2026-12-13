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

const MULTISTEP_RESUME_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Multi-step Resume Apply</title></head><body>
<h1>Step 1 of 2: Upload</h1>
<form id="msr" action="/send-multi-resume" method="post" enctype="multipart/form-data">
  <div id="step1">
    <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
    <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
    <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
    <div><label for="cv">Resume/CV</label><input id="cv" name="resume" type="file"></div>
    <button type="button" id="next-btn" onclick="document.getElementById('step1').style.display='none';document.getElementById('step2').style.display='block';">Next</button>
  </div>
  <div id="step2" style="display:none">
    <div><label for="ph">Phone *</label><input id="ph" name="phone" type="tel" required></div>
    <button type="submit" id="final-submit">Submit application</button>
  </div>
</form></body></html>`;

const SINGLE_OPT_RESUME_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Optional Resume Apply</title></head><body>
<h1>Apply</h1>
<form id="opt" action="/send-opt-resume" method="post" enctype="multipart/form-data">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
  <div><label for="cv">Resume/CV</label><input id="cv" name="resume" type="file"></div>
  <button type="submit">Submit application</button>
</form></body></html>`;

const NOT_AN_APP = `<!doctype html><html><head><meta charset="utf-8"><title>Newsletter</title></head><body>
<h1>Stay in touch</h1>
<form action="/newsletter" method="post">
  <div><label for="ph">Phone</label><input id="ph" name="phone" type="tel"></div>
  <div><label for="heard">How did you hear about us?</label><input id="heard" name="heard"></div>
  <button type="submit">Subscribe</button>
</form></body></html>`;

const THANKS = `<!doctype html><html><body><h1>Thank you for applying!</h1><p>Your application has been received.</p></body></html>`;

const NAV_STEP1 = `<!doctype html><html><head><meta charset="utf-8"><title>Wizard Step 1</title></head><body>
<h1>Step 1 of 2: Basics</h1>
<form action="/nav-step2" method="get">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
  <button type="submit" id="next-nav">Next step</button>
</form></body></html>`;

const NAV_STEP2 = `<!doctype html><html><head><meta charset="utf-8"><title>Wizard Step 2</title></head><body>
<h1>Step 2 of 2: Details</h1>
<form action="/send-nav" method="post">
  <div><label for="ph">Phone *</label><input id="ph" name="phone" type="tel" required></div>
  <div><label for="co">Current Company *</label><input id="co" name="company" required></div>
  <button type="submit" id="sub-nav">Submit application</button>
</form></body></html>`;

const SPA_PUSH_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>SPA PushState Wizard</title>
<style>.s{display:none}.s.on{display:block}</style></head><body>
<h1>SPA Wizard</h1>
<form action="/send-spa" method="post">
  <div id="s1" class="s on">
    <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
    <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
    <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
    <button type="button" id="spa-next">Next</button>
  </div>
  <div id="s2" class="s">
    <div><label for="co">Current Company *</label><input id="co" name="company" required></div>
    <div><label for="ti">Current Job Title *</label><input id="ti" name="title" required></div>
    <button type="submit" id="spa-sub">Submit application</button>
  </div>
</form>
<script>
document.getElementById('spa-next').addEventListener('click', () => {
  history.pushState({}, '', '/spa-step?step=2');
  document.getElementById('s1').classList.remove('on');
  document.getElementById('s2').classList.add('on');
});
</script></body></html>`;

const THANKS_WITH_SURVEY = `<!doctype html><html><head><meta charset="utf-8"><title>Application Received</title></head><body>
<h1>Thank you for applying!</h1>
<p>Your application has been received.</p>
<form action="/survey" method="post">
  <div><label for="em">Email for job alerts</label><input id="em" name="email" type="email" oninput="fetch('/survey-typed',{method:'POST'})"></div>
  <button type="submit">Subscribe</button>
</form></body></html>`;

const OTHER_ORIGIN_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Other Site</title></head><body>
<h1>Unrelated Site</h1>
<form action="/other" method="post">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
  <button type="submit">Submit</button>
</form></body></html>`;

let site: Server;
let otherSite: Server;
let otherBase: string;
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
    if (url.startsWith("/thanks-survey")) return void res.writeHead(200, { "content-type": "text/html" }).end(THANKS_WITH_SURVEY);
    if (url.startsWith("/thanks")) return void res.writeHead(200, { "content-type": "text/html" }).end(THANKS);
    if (url.startsWith("/nav-step2")) return void res.writeHead(200, { "content-type": "text/html" }).end(NAV_STEP2);
    if (url.startsWith("/nav-step1")) return void res.writeHead(200, { "content-type": "text/html" }).end(NAV_STEP1);
    if (url.startsWith("/spa-step")) return void res.writeHead(200, { "content-type": "text/html" }).end(SPA_PUSH_FORM);
    if (url.startsWith("/multi-resume")) return void res.writeHead(200, { "content-type": "text/html" }).end(MULTISTEP_RESUME_FORM);
    if (url.startsWith("/single-opt-resume")) return void res.writeHead(200, { "content-type": "text/html" }).end(SINGLE_OPT_RESUME_FORM);
    if (url.startsWith("/multi")) return void res.writeHead(200, { "content-type": "text/html" }).end(MULTISTEP_FORM);
    if (url.startsWith("/newsletter")) return void res.writeHead(200, { "content-type": "text/html" }).end(NOT_AN_APP);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

  otherSite = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" }).end(OTHER_ORIGIN_PAGE);
  });
  await new Promise<void>((resolve) => otherSite.listen(0, "127.0.0.1", resolve));
  otherBase = `http://127.0.0.1:${(otherSite.address() as AddressInfo).port}`;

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
      listing("Multi-Step Resume Role", "/multi-resume-1", "StepResume Co"),
      listing("Emptied Resume Role", "/multi-resume-2", "EmptyResume Co"),
      listing("Optional Resume Role", "/single-opt-resume", "OptResume Co"),
      listing("Nav Wizard Role", "/nav-step1", "NavWizard Co"),
      listing("SPA PushState Role", "/spa-step", "SpaPush Co"),
      listing("Thanks Nav Role", "/nav-step1?case=ty", "ThanksNav Co"),
      listing("Cross Origin Role", "/nav-step1?case=xo", "CrossOrigin Co"),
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
  await new Promise<void>((resolve) => (otherSite ? otherSite.close(() => resolve()) : resolve()));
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

test("approved resume attached on Step 1 stays reported across Step 1 re-fill, Step 2 re-fill, and tracker resume_sent", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const found = await call("find_jobs", { companies: ["StepResume Co"] });
  const jobId = found.body["jobs"][0]["id"] as number;

  const pdfPath = path.join(dir, "Tukole", "resumes", `step-resume-${jobId}.pdf`);
  await mkdir(path.dirname(pdfPath), { recursive: true });
  await writeFile(pdfPath, "%PDF-1.4 test");
  const saved = tukole.store.addResume({ jobId, file: pdfPath, preview: null, pages: 1, lines: [], leftOut: [], madeAt: NOW.toISOString() });
  const appRes = await call("approve_resume", { resume_id: saved.id });
  assert.ok(appRes.ok, appRes.text);

  // Step 1 fill attaches the approved PDF
  const f1 = await call("fill_application", { job_id: jobId });
  assert.ok(f1.ok, f1.text);
  assert.equal(f1.body["resume_attached"], pdfPath);

  // Re-fill Step 1 keeps the attached resume reported accurately
  const f1Re = await call("fill_application", { job_id: jobId });
  assert.ok(f1Re.ok, f1Re.text);
  assert.equal(f1Re.body["resume_attached"], pdfPath);

  // Advance to Step 2 (no visible file box) and re-fill
  const page = browser.form(jobId)?.page;
  assert.ok(page);
  await page.click("#next-btn");
  const f2 = await call("fill_application", { job_id: jobId });
  assert.ok(f2.ok, f2.text);
  assert.equal(f2.body["resume_attached"], pdfPath, "Step 2 re-fill must carry forward the resume attached on Step 1");

  // Submit on Step 2 and verify tracker records resume_sent
  const sub = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(sub.ok, sub.text);
  assert.equal(sub.body["results"]?.[0]?.["submitted"], true);
  const apps = await call("list_applications");
  const row = (apps.body["applications"] as { job_id: number; resume_sent: string | null }[]).find((a) => a.job_id === jobId);
  assert.equal(row?.resume_sent, pdfPath, "tracker must record the approved resume PDF that went with the multi-step form");
});

test("a resume file box emptied by hand on Step 1 before advancing is not reported as attached or sent", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const found = await call("find_jobs", { companies: ["EmptyResume Co"] });
  const jobId = found.body["jobs"][0]["id"] as number;

  const pdfPath = path.join(dir, "Tukole", "resumes", `empty-resume-${jobId}.pdf`);
  await mkdir(path.dirname(pdfPath), { recursive: true });
  await writeFile(pdfPath, "%PDF-1.4 approved");
  const saved = tukole.store.addResume({ jobId, file: pdfPath, preview: null, pages: 1, lines: [], leftOut: [], madeAt: NOW.toISOString() });
  const appRes = await call("approve_resume", { resume_id: saved.id });
  assert.ok(appRes.ok, appRes.text);

  const f1 = await call("fill_application", { job_id: jobId });
  assert.ok(f1.ok, f1.text);
  assert.equal(f1.body["resume_attached"], pdfPath);

  // User clears the file input by hand on Step 1, then advances to Step 2 and re-fills
  const page = browser.form(jobId)?.page;
  assert.ok(page);
  await page.setInputFiles("#cv", []);
  await page.click("#next-btn");
  const f2 = await call("fill_application", { job_id: jobId });
  assert.ok(f2.ok, f2.text);
  assert.notEqual(f2.body["resume_attached"], pdfPath, "emptied file box must not count as attached on Step 2");

  const sub = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(sub.ok, sub.text);
  assert.equal(sub.body["results"]?.[0]?.["submitted"], true);
  const apps = await call("list_applications");
  const row = (apps.body["applications"] as { job_id: number; resume_sent: string | null }[]).find((a) => a.job_id === jobId);
  assert.equal(row?.resume_sent, null, "tracker must record resume_sent: null when user emptied the file box by hand");
});

test("a resume file box swapped by hand for another file does not count as Tukole's attached resume", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const found = await call("find_jobs", { companies: ["OptResume Co"] });
  const jobId = found.body["jobs"][0]["id"] as number;

  const pdfPath = path.join(dir, "Tukole", "resumes", `opt-resume-${jobId}.pdf`);
  const otherPath = path.join(dir, "Tukole", "resumes", "user-own-cv.pdf");
  await mkdir(path.dirname(pdfPath), { recursive: true });
  await writeFile(pdfPath, "%PDF-1.4 approved");
  await writeFile(otherPath, "%PDF-1.4 other");
  const saved = tukole.store.addResume({ jobId, file: pdfPath, preview: null, pages: 1, lines: [], leftOut: [], madeAt: NOW.toISOString() });
  const appRes = await call("approve_resume", { resume_id: saved.id });
  assert.ok(appRes.ok, appRes.text);

  const f1 = await call("fill_application", { job_id: jobId });
  assert.ok(f1.ok, f1.text);
  assert.equal(f1.body["resume_attached"], pdfPath);

  const page = browser.form(jobId)?.page;
  assert.ok(page);
  await page.setInputFiles("#cv", otherPath);
  const fSwap = await call("fill_application", { job_id: jobId });
  assert.ok(fSwap.ok, fSwap.text);
  assert.notEqual(fSwap.body["resume_attached"], pdfPath, "swapped file must not be reported as Tukole's approved resume");

  const sub = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(sub.ok, sub.text);
  assert.equal(sub.body["results"]?.[0]?.["submitted"], true);
  const apps = await call("list_applications");
  const row = (apps.body["applications"] as { job_id: number; resume_sent: string | null }[]).find((a) => a.job_id === jobId);
  assert.equal(row?.resume_sent, null, "tracker must record resume_sent: null when user replaced Tukole's resume");
});

test("W17a: same-origin multi-page navigation (/nav-step1 -> /nav-step2) fills Step 2 fresh, bumps state, and submits once", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const found = await call("find_jobs", { companies: ["NavWizard Co"] });
  const jobId = found.body["jobs"][0]["id"] as number;

  const f1 = await call("fill_application", { job_id: jobId });
  assert.ok(f1.ok, f1.text);
  const open1 = browser.form(jobId);
  assert.ok(open1);
  const state1 = open1.state;

  // User clicks Next -> real page navigation to /nav-step2 on the same origin
  await open1.page.click("#next-nav");
  await open1.page.waitForURL("**/nav-step2*");

  const f2 = await call("fill_application", { job_id: jobId });
  assert.ok(f2.ok, f2.text);
  assert.equal(f2.body["form_found"], true);
  const open2 = browser.form(jobId);
  assert.ok(open2);
  assert.ok(open2.state > state1, "state must bump so submit requires a fresh review");
  assert.equal(await open2.page.inputValue("#ph"), "555-555-0100");
  assert.equal(await open2.page.inputValue("#co"), "Acme Pay");

  const beforePosts = posts.filter((p) => p === "/send-nav").length;
  const sub = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(sub.ok, sub.text);
  assert.equal(sub.body["results"]?.[0]?.["submitted"], true);
  assert.equal(posts.filter((p) => p === "/send-nav").length - beforePosts, 1);
});

test("W17b: same-origin SPA pushState (/spa-step -> /spa-step?step=2) fills Step 2 fresh, bumps state, and submits once", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const found = await call("find_jobs", { companies: ["SpaPush Co"] });
  const jobId = found.body["jobs"][0]["id"] as number;

  const f1 = await call("fill_application", { job_id: jobId });
  assert.ok(f1.ok, f1.text);
  const open1 = browser.form(jobId);
  assert.ok(open1);
  const state1 = open1.state;

  await open1.page.click("#spa-next");
  assert.match(open1.page.url(), /\/spa-step\?step=2$/);

  const f2 = await call("fill_application", { job_id: jobId });
  assert.ok(f2.ok, f2.text);
  assert.equal(f2.body["form_found"], true);
  const open2 = browser.form(jobId);
  assert.ok(open2);
  assert.ok(open2.state > state1, "state must bump on SPA step re-fill");
  assert.equal(await open2.page.inputValue("#co"), "Acme Pay");
  assert.equal(await open2.page.inputValue("#ti"), "Senior Engineer");

  const beforePosts = posts.filter((p) => p === "/send-spa").length;
  const sub = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(sub.ok, sub.text);
  assert.equal(sub.body["results"]?.[0]?.["submitted"], true);
  assert.equal(posts.filter((p) => p === "/send-spa").length - beforePosts, 1);
});

test("W17 thank-you page: moving to a confirmation page fills nothing and says the user may have sent it by hand", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const found = await call("find_jobs", { companies: ["ThanksNav Co"] });
  const jobId = found.body["jobs"][0]["id"] as number;

  const f1 = await call("fill_application", { job_id: jobId });
  assert.ok(f1.ok, f1.text);
  const open1 = browser.form(jobId);
  assert.ok(open1);

  const baseOrigin = new URL(open1.page.url()).origin;
  await open1.page.goto(`${baseOrigin}/thanks-survey`, { waitUntil: "domcontentloaded" });

  const beforeTyped = posts.filter((p) => p === "/survey-typed").length;
  const f2 = await call("fill_application", { job_id: jobId });
  assert.ok(f2.ok, f2.text);
  assert.equal(f2.body["form_found"], false);
  assert.equal(f2.body["submitted"], false);
  assert.match(String(f2.body["note"] ?? ""), /thank-you|confirmation/i);
  assert.match(String(f2.body["note"] ?? ""), /by hand/i);
  assert.equal(posts.filter((p) => p === "/survey-typed").length, beforeTyped, "must not fill inputs on a confirmation page");
  assert.equal(browser.form(jobId), null, "stale open form must be dropped");
});

test("W17 cross-origin move: returns a plain Refusal, drops the stale open form, and a retry opens fresh", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const found = await call("find_jobs", { companies: ["CrossOrigin Co"] });
  const jobId = found.body["jobs"][0]["id"] as number;

  const f1 = await call("fill_application", { job_id: jobId });
  assert.ok(f1.ok, f1.text);
  const open1 = browser.form(jobId);
  assert.ok(open1);

  // Move the open window to a different origin (different port on 127.0.0.1)
  await open1.page.goto(`${otherBase}/other`, { waitUntil: "domcontentloaded" });

  const fMoved = await call("fill_application", { job_id: jobId });
  assert.equal(fMoved.ok, false, "cross-origin move must be refused");
  assert.doesNotMatch(fMoved.text, /Something went wrong inside Tukole/i, "must be a plain Refusal, not an internal crash");
  assert.match(fMoved.text, /different website/i);
  assert.equal(browser.form(jobId), null, "stale open form must be dropped so retries never stay stuck");

  // Retry opens the application fresh on the original site and fills cleanly
  const fRetry = await call("fill_application", { job_id: jobId });
  assert.ok(fRetry.ok, fRetry.text);
  assert.equal(fRetry.body["form_found"], true);
  assert.equal(fRetry.body["filled"], 3);
});
