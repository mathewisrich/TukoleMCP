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
import { FormBrowser, looksClosed } from "./form-browser.ts";

/**
 * End-to-end wrong-fill regression tests on local 127.0.0.1 pages:
 * 1. Never type into a password box (type=password, or a label saying password or passcode) on fill or change_form_answer.
 * 2. Signatures, initials, and "Please type your [FULL NAME] below" (BambooHR) stay blank on the user's list and are never remembered.
 * 3. Alternate / secondary / other email and phone never copy primary email / phone.
 * 4. Referral questions never take employed_before.
 * 5. Repeated work-history rows fill current_title / current_company only in row 0 (both indexed and plain repeated rows, including across re-fill).
 * 6. A page marked as closed stops before typing anything, with a note; an open page with a hidden closed template and a "Similar jobs" sidebar still fills.
 */

const NOW = new Date();

const FACTS = `# My facts

## Contact
- Name: Test Candidate
- Email: test@example.invalid
- Phone: 555-555-0100
- Location: Austin, TX
- GitHub: github.com/test-candidate
- LinkedIn: https://www.linkedin.com/in/example-invalid
- Website: https://example.invalid

## Work: Software Engineer | Example Corp | Jan 2023 - Present | Remote
- Built a retry service in Go that cut failed card payments by 25%.

## Work: Junior Engineer | Prior Labs | 2020 - 2022 | Austin, TX
- Built internal tools in TypeScript.

## Education: State University | Bachelor's | 2016 - 2020 | Austin, TX

## Private: form answers
- Authorized to work in the US (Yes or No): Yes
- Will need visa sponsorship now or in the future (Yes or No): No
- Country you live in: United States
- Ever worked at the company before: No
`;

const TRAPS_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Wrong-Fill Traps</title></head><body>
<h1>Software Engineer at Trap Co</h1>
<form action="/send" method="post">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
  <div><label for="ph">Phone</label><input id="ph" name="phone" type="tel"></div>
  <div><label for="web">Portfolio URL</label><input id="web" name="portfolio_url" type="url"></div>

  <div><label for="pw-real">Account Password</label><input id="pw-real" name="account_password" type="password"></div>
  <div><label for="pw-txt">Portfolio Password</label><input id="pw-txt" name="portfolio_password" type="text"></div>
  <div><label for="pw-code">Application Passcode</label><input id="pw-code" name="passcode" type="text"></div>

  <div><label for="sig">Electronic Signature (Type your full name to sign and attest) *</label><input id="sig" name="signature" required></div>
  <div><label for="init">Applicant Initials</label><input id="init" name="initials"></div>
  <div><label for="bamboo">Please type your [FULL NAME] below *</label><input id="bamboo" name="bamboo_sign" required></div>

  <div><label for="alt-em">Alternate Email</label><input id="alt-em" name="alternate_email" type="email"></div>
  <div><label for="sec-ph">Secondary Phone Number</label><input id="sec-ph" name="secondary_phone" type="tel"></div>
  <div><label for="oth-em">Other Email</label><input id="oth-em" name="other_email" type="email"></div>
  <div><label for="oth-ph">Other Phone</label><input id="oth-ph" name="other_phone" type="tel"></div>

  <div><label for="ref-q">Were you referred by a current employee?</label>
    <select id="ref-q" name="referred"><option value="">Select...</option><option>Yes</option><option>No</option></select>
  </div>
  <div><label for="ref-who">Who referred you?</label><input id="ref-who" name="referrer_name"></div>

  <div data-test-id="experience">
    <div><label for="t0">Job Title</label><input id="t0" name="experience[0][title]"></div>
    <div><label for="c0">Company</label><input id="c0" name="experience[0][company]"></div>
  </div>
  <div data-test-id="experience">
    <div><label for="t1">Job Title</label><input id="t1" name="experience[1][title]"></div>
    <div><label for="c1">Company</label><input id="c1" name="experience[1][company]"></div>
  </div>

  <button type="submit">Submit application</button>
</form></body></html>`;

const PLAIN_WORK_ROWS_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Plain Work Rows</title></head><body>
<h1>Software Engineer at Rows Co</h1>
<form action="/send" method="post">
  <div><label for="r-fn">First Name *</label><input id="r-fn" name="first_name" required></div>
  <div><label for="r-ln">Last Name *</label><input id="r-ln" name="last_name" required></div>
  <div><label for="r-em">Email *</label><input id="r-em" name="email" type="email" required></div>
  <fieldset><legend>Most recent role</legend>
    <div><label for="rt0">Job Title</label><input id="rt0" name="role_a_title"></div>
    <div><label for="rc0">Company</label><input id="rc0" name="role_a_company"></div>
  </fieldset>
  <fieldset><legend>Previous role</legend>
    <div><label for="rt1">Job Title</label><input id="rt1" name="role_b_title"></div>
    <div><label for="rc1">Company</label><input id="rc1" name="role_b_company"></div>
  </fieldset>
  <button type="submit">Submit application</button>
</form></body></html>`;

const CLOSED_JOB_FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Closed Job</title></head><body>
<h1>Senior Engineer at Closed Co</h1>
<div role="alert"><strong>This job is closed and is no longer accepting applications.</strong></div>
<form action="/send-closed" method="post">
  <div><label for="c-fn">First Name *</label><input id="c-fn" name="first_name" required></div>
  <div><label for="c-ln">Last Name *</label><input id="c-ln" name="last_name" required></div>
  <div><label for="c-em">Email *</label><input id="c-em" name="email" type="email" required></div>
  <button type="submit">Submit application</button>
</form></body></html>`;

const CLOSED_IN_LABEL = `<!doctype html><html><head><meta charset="utf-8"><title>Job Application</title></head><body>
<h1>Engineer at Label Closed Co</h1>
<form action="/send-closed-label" method="post">
  <div><label for="l-name">Name *</label><input id="l-name" name="name" required></div>
  <div><label for="l-em">Email *</label><input id="l-em" name="email" type="email" required></div>
  <div><label for="l-loc">Location (NOT USED; APPLICATIONS CLOSED)</label><input id="l-loc" name="location"></div>
  <div><label for="l-cv">Resume *</label><input id="l-cv" name="resume" type="file" required></div>
  <button type="submit">Submit application</button>
</form></body></html>`;

const OPEN_WITH_HIDDEN_CLOSED = `<!doctype html><html><head><meta charset="utf-8"><title>Open Job</title></head><body>
<h1>Engineer at Open Co</h1>
<div class="closed-template" style="display:none">This job is closed and is no longer accepting applications.</div>
<aside><p>Similar jobs: Data Analyst (this position has been filled).</p><p>If this job is closed, check our careers page.</p></aside>
<form action="/send" method="post">
  <div><label for="o-fn">First Name *</label><input id="o-fn" name="first_name" required></div>
  <div><label for="o-ln">Last Name *</label><input id="o-ln" name="last_name" required></div>
  <div><label for="o-em">Email *</label><input id="o-em" name="email" type="email" required></div>
  <button type="submit">Submit application</button>
</form></body></html>`;

let site: Server;
let dir: string;
let tukole: Tukole;
let client: Client;
let browser: FormBrowser;

function makeJobs(base: string): OfflineJobs {
  const listing = (title: string, route: string, company: string) => ({
    title,
    company,
    location: "Austin, TX",
    remote: false,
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
  return {
    jobs: [
      listing("Software Engineer", "/traps", "Trap Co"),
      listing("Software Engineer", "/rows", "Rows Co"),
      listing("Senior Engineer", "/closed", "Closed Co"),
      listing("Engineer", "/open", "Open Co"),
      listing("Engineer", "/closed-label", "Label Closed Co"),
    ],
    postings: {},
  };
}

async function call(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; body: Record<string, unknown> | null; text: string }> {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { text?: string }[]).map((c) => c.text ?? "").join("\n");
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = null;
  }
  return { ok: !res.isError, body, text };
}

before(async () => {
  if (NO_BROWSER) return;
  site = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const pages: Record<string, string> = {
      "/traps": TRAPS_FORM,
      "/rows": PLAIN_WORK_ROWS_FORM,
      "/closed": CLOSED_JOB_FORM,
      "/open": OPEN_WITH_HIDDEN_CLOSED,
      "/closed-label": CLOSED_IN_LABEL,
      "/send": "<h1>Thanks</h1>",
    };
    const html = pages[pathname];
    if (!html) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

  dir = await mkdtemp(path.join(tmpdir(), "tukole-wrongfills-"));
  const home = homePaths(path.join(dir, "Tukole"));
  await mkdir(home.dir, { recursive: true });
  await writeFile(home.factsFile, FACTS);

  browser = new FormBrowser({ allowLocal: true, jobSystemHosts: ["127.0.0.1"], download: false, env: process.env });
  const offline = makeJobs(base);
  tukole = await createTukole({
    home,
    env: { TUKOLE_ALLOW_LOCAL_FORMS: "1" },
    findLive: offlineFinder(offline, () => NOW),
    readPosting: offlinePostingReader(offline),
    readLink: offlineLinkReader(offline, true),
    people: { webSearch: null, fetchText: async () => null },
    browser,
    now: () => NOW,
  });
  client = await connectClient(tukole, "wrong-fills-test");
  await call("find_jobs", { query: "engineer", limit: 10 });
});

after(async () => {
  if (NO_BROWSER) return;
  await client?.close().catch(() => undefined);
  await tukole?.close().catch(() => undefined);
  site?.closeAllConnections?.();
  await new Promise<void>((resolve) => (site ? site.close(() => resolve()) : resolve()));
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function jobIdFor(company: string): Promise<number> {
  const res = await call("find_jobs", { query: "engineer", limit: 10 });
  const jobs = (res.body?.["jobs"] as { id: number; company: string }[] | undefined) ?? [];
  const found = jobs.find((j) => j.company === company);
  assert.ok(found, `missing job for ${company}`);
  return found.id;
}

test("looksClosed catches closed job notices without false positives on sidebars or conditional text", () => {
  for (const text of [
    "This job is closed and is no longer accepting applications.",
    "We are no longer accepting applications for this role.",
    "Unfortunately, this position has been filled.",
    "Applications for this job are now closed.",
    "Job closed.",
    "Location (NOT USED; APPLICATIONS CLOSED)",
    "Notes [applications are now closed]",
  ]) {
    assert.equal(looksClosed(text), true, text);
  }
  for (const text of [
    "Similar jobs: Data Analyst (this position has been filled).",
    "Other openings: Platform Engineer, no longer accepting applications.",
    "If this job is closed, check our careers page.",
    "Is this position closed?",
    "We are closing the gap in climate tech.",
    "Please submit your application before the posting closes on Friday.",
    "Location (Remote; applications reviewed weekly)",
    "Have applications closed for this role (yes or no)?",
  ]) {
    assert.equal(looksClosed(text), false, text);
  }
});

test("wrong fills 1-5: password/passcode, signature/initials/BambooHR, alternate contact, referral, and indexed work rows stay blank", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const id = await jobIdFor("Trap Co");
  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.ok, true);
  assert.equal(fill.body?.["form_found"], true);

  const page = browser.form(id)?.page;
  assert.ok(page);
  const v = await page.evaluate(() => ({
    fn: (document.getElementById("fn") as HTMLInputElement).value,
    em: (document.getElementById("em") as HTMLInputElement).value,
    ph: (document.getElementById("ph") as HTMLInputElement).value,
    web: (document.getElementById("web") as HTMLInputElement).value,
    pwReal: (document.getElementById("pw-real") as HTMLInputElement).value,
    pwTxt: (document.getElementById("pw-txt") as HTMLInputElement).value,
    pwCode: (document.getElementById("pw-code") as HTMLInputElement).value,
    sig: (document.getElementById("sig") as HTMLInputElement).value,
    init: (document.getElementById("init") as HTMLInputElement).value,
    bamboo: (document.getElementById("bamboo") as HTMLInputElement).value,
    altEm: (document.getElementById("alt-em") as HTMLInputElement).value,
    secPh: (document.getElementById("sec-ph") as HTMLInputElement).value,
    othEm: (document.getElementById("oth-em") as HTMLInputElement).value,
    othPh: (document.getElementById("oth-ph") as HTMLInputElement).value,
    refQ: (document.getElementById("ref-q") as HTMLSelectElement).value,
    refWho: (document.getElementById("ref-who") as HTMLInputElement).value,
    t0: (document.getElementById("t0") as HTMLInputElement).value,
    c0: (document.getElementById("c0") as HTMLInputElement).value,
    t1: (document.getElementById("t1") as HTMLInputElement).value,
    c1: (document.getElementById("c1") as HTMLInputElement).value,
  }));

  // Primary fields still fill.
  assert.equal(v.fn, "Test");
  assert.equal(v.em, "test@example.invalid");
  assert.equal(v.ph, "555-555-0100");
  assert.equal(v.web, "https://example.invalid");

  // 1. Password / passcode stay blank, and change_form_answer refuses to type into them.
  assert.equal(v.pwReal, "");
  assert.equal(v.pwTxt, "");
  assert.equal(v.pwCode, "");
  const tryPw = await call("change_form_answer", { job_id: id, question: "Portfolio Password", answer: "secret123" });
  assert.equal(tryPw.body?.["done"], false);
  assert.match(String(tryPw.body?.["note"] ?? ""), /password|passcode/i);
  assert.equal(await page.inputValue("#pw-txt"), "");

  // 2. Signature, initials, and BambooHR "[FULL NAME] below" stay blank on the user's list, and are never remembered.
  assert.equal(v.sig, "");
  assert.equal(v.init, "");
  assert.equal(v.bamboo, "");
  const fields = (fill.body?.["fields"] as { question: string; done: string; note: string }[] | undefined) ?? [];
  for (const label of ["Portfolio Password", "Application Passcode", "Electronic Signature", "Applicant Initials", "Please type your [FULL NAME] below", "Alternate Email", "Secondary Phone Number", "Were you referred"]) {
    const line = fields.find((f) => f.question.includes(label));
    assert.ok(line, `missing report line for ${label}`);
    assert.equal(line.done, "left for the user", `${label} must be left for the user`);
  }
  const signChange = await call("change_form_answer", { job_id: id, question: "Please type your [FULL NAME] below", answer: "Test Candidate" });
  assert.equal(signChange.body?.["remembered_for_later_forms"], false);

  // 3. Alternate / secondary / other email & phone stay blank.
  assert.equal(v.altEm, "");
  assert.equal(v.secPh, "");
  assert.equal(v.othEm, "");
  assert.equal(v.othPh, "");

  // 4. Referral questions never take employed_before.
  assert.equal(v.refQ, "");
  assert.equal(v.refWho, "");

  // 5. Indexed work-history rows fill row 0 only.
  assert.equal(v.t0, "Software Engineer");
  assert.equal(v.c0, "Example Corp");
  assert.equal(v.t1, "");
  assert.equal(v.c1, "");
});

test("wrong fill 5b: plain repeated work-history rows without data-test-id fill only row 0, even across a re-fill", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const id = await jobIdFor("Rows Co");
  const first = await call("fill_application", { job_id: id });
  assert.equal(first.ok, true);
  const page = browser.form(id)?.page;
  assert.ok(page);
  assert.equal(await page.inputValue("#rt0"), "Software Engineer");
  assert.equal(await page.inputValue("#rc0"), "Example Corp");
  assert.equal(await page.inputValue("#rt1"), "");
  assert.equal(await page.inputValue("#rc1"), "");

  // Re-filling must not copy current_title / current_company into row 1 either.
  const again = await call("fill_application", { job_id: id });
  assert.equal(again.ok, true);
  assert.equal(await page.inputValue("#rt1"), "");
  assert.equal(await page.inputValue("#rc1"), "");
});

test("wrong fill 6: a page marked as closed stops before typing anything, while hidden closed templates and similar-job notes do not block an open form", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const closedId = await jobIdFor("Closed Co");
  const closed = await call("fill_application", { job_id: closedId });
  assert.equal(closed.ok, true);
  assert.equal(closed.body?.["form_found"], false);
  assert.match(String(closed.body?.["note"] ?? ""), /closed|no longer accepting/i);
  assert.equal(browser.form(closedId), null);

  const labelId = await jobIdFor("Label Closed Co");
  const labelClosed = await call("fill_application", { job_id: labelId });
  assert.equal(labelClosed.ok, true);
  assert.equal(labelClosed.body?.["form_found"], false);
  assert.match(String(labelClosed.body?.["note"] ?? ""), /closed|no longer accepting/i);
  assert.equal(browser.form(labelId), null);

  const openId = await jobIdFor("Open Co");
  const open = await call("fill_application", { job_id: openId });
  assert.equal(open.ok, true);
  assert.equal(open.body?.["form_found"], true);
  const page = browser.form(openId)?.page;
  assert.ok(page);
  assert.equal(await page.inputValue("#o-fn"), "Test");
  assert.equal(await page.inputValue("#o-em"), "test@example.invalid");
});
