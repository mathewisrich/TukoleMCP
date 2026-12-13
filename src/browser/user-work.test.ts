// page.evaluate() below runs inside the page, so this file needs the browser's types.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { offlineFinder, offlineLinkReader, offlinePostingReader, type OfflineJobs } from "../jobs/finder.ts";
import { createServer as createTukole, type Tukole } from "../server/server.ts";
import { homePaths, type Home } from "../store/home.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { FormBrowser } from "./form-browser.ts";

/**
 * Part 2 (A2) browser checks against made-up local 127.0.0.1 pages: the user's own hand edits survive submit
 * refusals and re-fills with no page reload and one window per job; an unseen page change or unseen re-fill stops
 * submit; once shown again, submit sends once with the user's edits; a no-form page closes its window; and re-fill
 * still fills newly saved facts.md answers and restores required fields wiped by a page re-render.
 */

const NOW = new Date();

const FORM_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Application</title></head><body>
<h1>Application for Part Two</h1>
<form id="f" action="/send/p2" method="post">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
  <div><label for="heard">How did you hear about us? *</label><input id="heard" name="heard" required></div>
  <div><label for="office">Preferred office</label><select id="office" name="office"><option value="">Select...</option><option>New York</option><option>Austin</option></select></div>
  <div><label><input type="checkbox" id="wa" name="whatsapp"> Receive WhatsApp updates about my application</label></div>
  <button type="submit">Submit application</button>
</form>
<script>
  window.__navigations = (window.__navigations || 0) + 1;
</script>
</body></html>`;

const NO_FORM_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Careers</title></head><body>
<h1>Senior Engineer at Nowhere Corp</h1>
<p>This listing is closed and has no application form.</p>
</body></html>`;

const FACTS_UPDATE_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Facts Update Form</title></head><body>
<h1>Role at FactsUpdate Co</h1>
<form id="fu" action="/send/fu" method="post">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
  <div><label for="li">LinkedIn profile</label><input id="li" name="linkedin"></div>
  <div><label for="heard">How did you hear about us?</label><input id="heard" name="heard"></div>
  <button type="submit">Submit application</button>
</form></body></html>`;

const THANKS = `<!doctype html><html><body><h1>Thank you for applying!</h1><p>Your application has been received.</p></body></html>`;

interface RecordedPost {
  path: string;
  body: string;
}

let site: Server;
let dir: string;
let home: Home;
let tukole: Tukole;
let client: Client;
let browser: FormBrowser;
let formGets = 0;
const posts: RecordedPost[] = [];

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
  dir = await mkdtemp(path.join(tmpdir(), "tukole-user-work-"));
  site = createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        posts.push({ path: url, body: Buffer.concat(chunks).toString("utf8") });
        res.writeHead(303, { location: "/thanks/p2" }).end();
      });
      return;
    }
    if (url.startsWith("/thanks/p2")) return void res.writeHead(200, { "content-type": "text/html" }).end(THANKS);
    if (url.startsWith("/form/p2")) {
      formGets += 1;
      return void res.writeHead(200, { "content-type": "text/html" }).end(FORM_PAGE);
    }
    if (url.startsWith("/noform/p2")) return void res.writeHead(200, { "content-type": "text/html" }).end(NO_FORM_PAGE);
    if (url.startsWith("/form/fu")) return void res.writeHead(200, { "content-type": "text/html" }).end(FACTS_UPDATE_PAGE);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

  home = homePaths(path.join(dir, "Tukole"));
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
      listing("Part Two Role", "/form/p2", "Preserve Co"),
      listing("Closed Role", "/noform/p2", "NoForm Co"),
      listing("Facts Update Role", "/form/fu", "FactsUpdate Co"),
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
  client = await connectClient(tukole, "user-work-test");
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

async function jobIdFor(company: string): Promise<number> {
  const found = await call("find_jobs", { companies: [company] });
  assert.ok(found.ok, found.text);
  const id = found.body["jobs"]?.[0]?.["id"] as number | undefined;
  assert.equal(typeof id, "number", `no job id for ${company}: ${found.text}`);
  return id!;
}

test("hand edits survive submit refusal and re-fill without reload, unseen re-fill stops submit, then submit sends once", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  // 2.1 initial fill
  const jobId = await jobIdFor("Preserve Co");
  const fill1 = await call("fill_application", { job_id: jobId });
  assert.ok(fill1.ok, fill1.text);
  assert.equal(fill1.body["form_found"], true);
  assert.equal(formGets, 1, "initial fill fetches the form once");
  const page1 = browser.form(jobId)?.page;
  assert.ok(page1, "the form stays open after the first fill");
  const nav1 = await page1.evaluate(() => (window as unknown as { __navigations?: number }).__navigations ?? -1);
  assert.equal(nav1, 1);
  assert.equal(openPageCount(), 1);

  // User sets two fields by hand directly in the page, and the page flips WhatsApp checkbox by itself
  await page1.fill("#heard", "Hand typed by user");
  await page1.selectOption("#office", "New York");
  await page1.evaluate(() => {
    const wa = document.getElementById("wa") as HTMLInputElement;
    wa.checked = true;
    wa.dispatchEvent(new Event("change", { bubbles: true }));
  });

  // 2.2 submit refuses unseen page-side change (0 POSTs)
  const sub1 = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  const sub1Refused = !sub1.ok || sub1.body["results"]?.[0]?.["submitted"] === false;
  assert.equal(sub1Refused, true, sub1.text);
  assert.equal(posts.filter((p) => p.path.startsWith("/send/")).length, 0, "refused submit must not POST");
  assert.match(sub1.text, /whatsapp|changed|check/i);

  // 2.3 submit refusal keeps hand edits, no reload, 1 window
  const pageAfterSub = browser.form(jobId)?.page;
  assert.equal(pageAfterSub, page1);
  assert.equal(formGets, 1);
  assert.equal(await page1.evaluate(() => (window as unknown as { __navigations?: number }).__navigations ?? -1), 1);
  assert.equal(await page1.inputValue("#heard"), "Hand typed by user");
  assert.equal(await page1.inputValue("#office"), "New York");
  assert.equal(openPageCount(), 1);

  // 2.4 & 2.5 re-fill makes no navigation, keeps same page, bumps state, keeps hand edits and 1 window
  const stateBeforeRefill = browser.form(jobId)?.state ?? -1;
  const fill2 = await call("fill_application", { job_id: jobId });
  assert.ok(fill2.ok, fill2.text);
  assert.equal(fill2.body["form_found"], true);
  const page2 = browser.form(jobId)?.page;
  const stateAfterRefill = browser.form(jobId)?.state ?? -1;
  assert.equal(page2, page1, "re-fill stays on the same page");
  assert.equal(formGets, 1, "re-fill does not reload the form");
  assert.equal(await page1.evaluate(() => (window as unknown as { __navigations?: number }).__navigations ?? -1), 1);
  assert.ok(stateAfterRefill > stateBeforeRefill, `expected state to bump (${stateBeforeRefill} -> ${stateAfterRefill})`);
  assert.equal(openPageCount(), 1);
  assert.equal(await page1.inputValue("#heard"), "Hand typed by user");
  assert.equal(await page1.inputValue("#office"), "New York");

  // 2.5b unseen browser re-fill without showing the user again must refuse submit (0 POSTs)
  const jobRow = tukole.store.job(jobId);
  assert.ok(jobRow);
  await browser.fill(jobRow, new Map(), new Map(), null, false, new AbortController().signal);
  const subUnseen = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  const unseenRefused = !subUnseen.ok || subUnseen.body["results"]?.[0]?.["submitted"] === false;
  assert.equal(unseenRefused, true, subUnseen.text);
  assert.equal(posts.filter((p) => p.path.startsWith("/send/")).length, 0, "unseen re-fill must not POST");
  assert.match(subUnseen.text, /changed|saw/i);

  // Show the re-filled form to the user, then submit
  const fill3 = await call("fill_application", { job_id: jobId });
  assert.ok(fill3.ok, fill3.text);

  // 2.6 submit after re-fill sends once with the user's hand-set values
  const sub2 = await call("submit_application", { job_ids: [jobId], users_latest_message: "submit" });
  assert.ok(sub2.ok, sub2.text);
  assert.equal(sub2.body["results"]?.[0]?.["submitted"], true);
  const sendPosts = posts.filter((p) => p.path.startsWith("/send/"));
  assert.equal(sendPosts.length, 1, "submit must press the send button once");
  assert.ok(sendPosts[0]!.body.includes("Hand") && sendPosts[0]!.body.includes("New"), sendPosts[0]!.body);
});

test("a page with no form closes its window", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  // 2.7 no-form page closes its window
  const pagesBefore = openPageCount();
  const noFormId = await jobIdFor("NoForm Co");
  const fillNoForm = await call("fill_application", { job_id: noFormId });
  assert.ok(fillNoForm.ok, fillNoForm.text);
  assert.equal(fillNoForm.body["form_found"], false);
  assert.equal(browser.form(noFormId), null, "no-form page must not leave an open handle");
  assert.ok(openPageCount() <= pagesBefore, `expected no extra open page (${pagesBefore} -> ${openPageCount()})`);
});

test("re-fill fills newly added facts.md answer and restores re-render-wiped required fields while keeping hand edit", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  // 2.8 newly added facts.md answer
  const fuId = await jobIdFor("FactsUpdate Co");
  const fill1 = await call("fill_application", { job_id: fuId });
  assert.ok(fill1.ok, fill1.text);
  const fuPage = browser.form(fuId)?.page;
  assert.ok(fuPage);
  assert.equal(await fuPage.inputValue("#li"), "", "LinkedIn starts empty before it is in facts.md");
  await fuPage.fill("#heard", "Kept hand note");

  const rawFacts = await readFile(home.factsFile, "utf8");
  const updatedFacts = rawFacts.replace(/^- GitHub:.*$/m, "$&\n- LinkedIn: https://linkedin.com/in/test-candidate");
  await writeFile(home.factsFile, updatedFacts);

  const fill2 = await call("fill_application", { job_id: fuId });
  assert.ok(fill2.ok, fill2.text);
  assert.equal(browser.form(fuId)?.page, fuPage, "re-fill stays on the same page");
  assert.equal(await fuPage.inputValue("#li"), "https://linkedin.com/in/test-candidate");
  assert.equal(await fuPage.inputValue("#heard"), "Kept hand note");

  // 2.9 page re-render wipes required First Name and Email while hand note remains
  await fuPage.evaluate(() => {
    (document.getElementById("fn") as HTMLInputElement).value = "";
    (document.getElementById("em") as HTMLInputElement).value = "";
  });
  const fill3 = await call("fill_application", { job_id: fuId });
  assert.ok(fill3.ok, fill3.text);
  assert.equal(await fuPage.inputValue("#fn"), "Test");
  assert.equal(await fuPage.inputValue("#em"), "test@example.com");
  assert.equal(await fuPage.inputValue("#heard"), "Kept hand note");
});
