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
import { createServer as createTukole } from "../server/server.ts";
import { parseFacts } from "../store/facts.ts";
import { homePaths, type Home } from "../store/home.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { FormBrowser } from "./form-browser.ts";

// These tests check the window Tukole shows by default, so the hidden default `npm test` sets is lifted here.
delete process.env["TUKOLE_HIDE_BROWSER"];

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
    if (req.method === "POST" && req.url === "/send") {
      return void res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><html><body><h1>Application submitted</h1><p>Thank you for applying.</p></body></html>");
    }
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
  const second = {
    title: "Analyst", company: "Beta Forms", location: "Remote - Austin, TX", remote: true, url: `${base}/apply-beta`, postedAt: NOW.toISOString(), pay: null, yearsRequired: null,
    flags: [], postingRead: true, source: { kind: "listing" as const, feed: "fixture" }, foundBy: ["listings" as const], score: 1, why: [], matched: [],
  };
  const data: OfflineJobs = { jobs: [listing, second], postings: {} };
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
  assert.equal(again.body["fields"].find((f: { question: string }) => f.question === "Phone").value, now["phone"], "report the actual phone in the window");
  assert.equal(now["github"], "github.com/test-candidate", "the fact saved since the first fill is used");
  assert.deepEqual(again.body["required_questions_for_the_user"] ?? [], [], again.text);
});

test("the private tab saves only explicit choices and shows the form's own answers back locally", { skip: NO_BROWSER, timeout: 90_000 }, async () => {
  const found = await call("find_jobs", { companies: ["Alpha Words"] });
  const id = found.body["jobs"][0]["id"] as number;
  await writeFile(home.factsFile, SAMPLE_FACTS.replace("SENTINEL-SPONSOR", "").replace("SENTINEL-AUTH-YES", ""));
  await call("fill_application", { job_id: id });
  const page = browser.form(id)!.page;
  await page.locator("form").evaluate((form) => form.insertAdjacentHTML("afterbegin", `
    <span id="auth-label">Are you legally authorized to work in the United States?</span>
    <div class="yesno" aria-labelledby="auth-label">
      <button type="button" aria-pressed="false" onclick="this.setAttribute('aria-pressed', 'true')">Yes</button>
      <button type="button" aria-pressed="false">No</button>
    </div>
    <label for="gender">Gender</label><select id="gender"><option value="">Select...</option><option>PrivatePick</option><option>Decline</option></select>
    <fieldset><legend>Will you now or in the future require visa sponsorship?</legend>
      <label><input type="radio" name="visa" value="yes">Yes</label><label><input type="radio" name="visa" value="no">No</label>
    </fieldset>
    <label for="race">Race</label><select id="race"><option value=""></option><option>One</option><option>Two</option></select>
    <label for="v">Veteran status</label><select id="v"><option value=""></option><option>Same</option><option>Same</option></select>
    <label for="free">Describe your disability</label><textarea id="free">PrivateText</textarea>
    <label for="mixed">Authorized to work without sponsorship?</label><select id="mixed"><option value=""></option><option>Yes</option><option>No</option></select>
    <label for="pw">Password</label><input type="password" id="pw" value="SecretCode">
    <label for="addr">Home address</label><input id="addr">
  `));
  const start = await call("fill_application", { job_id: id });
  assert.ok(start.ok, start.text);
  assert.doesNotMatch(start.text, /PrivatePick|PrivateText|SecretCode|SENTINEL/);
  const tab = page.context().pages().find((p) => p !== page && p.url().startsWith("http://127.0.0.1/private-answers/"));
  if (process.platform === "linux" && !process.env["DISPLAY"] && !process.env["WAYLAND_DISPLAY"]) {
    assert.equal(start.body["private_answers_tab_open"], false, "no private dialog in a hidden browser");
    return;
  }
  assert.ok(tab, "the default window opens a local tab");
  assert.equal(await tab.title(), "Your private answers");
  assert.equal(await tab.evaluate(() => window.opener), null);
  assert.deepEqual(await tab.getByLabel("Gender").locator("option").allTextContents(), ["Leave blank", "PrivatePick", "Decline"]);
  assert.equal(await tab.locator("select").count(), 4);
  await tab.getByLabel(/legally authorized/).selectOption({ label: "Yes" });
  const state = browser.form(id)!.state;
  await page.locator("#gender").evaluate((select) => select.addEventListener("change", () => {
    (document.getElementById("gh") as HTMLInputElement).value = (select as HTMLSelectElement).value;
  }));
  await tab.getByLabel("Gender").selectOption({ label: "PrivatePick" });
  await tab.getByLabel(/require visa sponsorship/).selectOption({ label: "No" });
  await tab.getByRole("button", { name: "Save and fill" }).click();
  await tab.getByRole("heading", { name: "Check your answers" }).waitFor();
  assert.match(await tab.innerText("body"), /PrivatePick/);
  assert.equal(await page.inputValue("#gender"), "PrivatePick");
  assert.equal(await page.locator(".yesno [aria-pressed=true]").innerText(), "Yes");
  assert.ok(await page.locator('input[value="no"]').isChecked());
  assert.equal(await page.inputValue("#mixed"), "");
  assert.equal(await page.inputValue("#race"), "");
  assert.equal(await page.inputValue("#free"), "PrivateText");
  assert.notEqual(browser.form(id)!.state, state, "a save invalidates the previous review");
  const facts = parseFacts(await readFile(home.factsFile, "utf8"));
  assert.equal(facts.answers.get("authorized_to_work")?.value, "Yes");
  assert.equal(facts.answers.get("gender")?.value, "PrivatePick");
  assert.equal(facts.answers.get("requires_sponsorship")?.value, "No");
  assert.equal(facts.answers.has("race"), false);
  await tab.waitForEvent("close", { timeout: 20_000 });
  assert.equal(page.isClosed(), false);
  const review = await call("fill_application", { job_id: id });
  assert.ok(review.ok, review.text);
  assert.equal(review.body["private_answers_tab_open"], false, "review does not ask for the skipped choice again");
  assert.doesNotMatch(review.text, /PrivatePick|PrivateText|SecretCode|SENTINEL/);
  assert.doesNotMatch((await call("get_profile_facts")).text, /PrivatePick/);
  const gender = review.body["fields"].find((f: { question: string }) => f.question === "Gender");
  for (const f of review.body["fields"]) assert.ok(!["Yes", "No"].includes(f.value));
  assert.equal(gender.note, "answered");
  assert.equal(gender.value, undefined);

  // When the site changes its choices after the tab opened, even a real click cannot save a stale answer.
  const before = await readFile(home.factsFile, "utf8");
  await page.locator("#v").evaluate((el) => ((el as HTMLSelectElement).options[1]!.text = "Different"));
  await call("fill_application", { job_id: id });
  const stale = browser.form(id)!.privateTab!;
  await stale.getByLabel("Veteran status").selectOption({ label: "Different" });
  await page.locator("#v").evaluate((el) => ((el as HTMLSelectElement).options[1]!.text = "Changed"));
  await stale.getByRole("button", { name: "Save and fill" }).click();
  await stale.getByText(/could not finish/).waitFor();
  assert.equal(await readFile(home.factsFile, "utf8"), before);
  assert.equal(await page.inputValue("#v"), "");
  await call("fill_application", { job_id: id });
  const skip = browser.form(id)!.privateTab!;
  const closed = skip.waitForEvent("close");
  await skip.getByRole("button", { name: "Skip" }).click();
  await closed;
  assert.equal(await readFile(home.factsFile, "utf8"), before);
});

test("PA3b: fresh-review readback withholds private facts, home address and postal code echoed in ordinary boxes", { skip: NO_BROWSER, timeout: 90_000 }, async () => {
  const found = await call("find_jobs", { companies: ["Beta Forms"] });
  const id = found.body["jobs"][0]["id"] as number;
  await writeFile(
    home.factsFile,
    `${SAMPLE_FACTS.replace("- Home address: SENTINEL-ADDRESS 100 Example Street\n", "")}\n## Form answers\n- Home address: 999 Secret Lane\n- Postal code: 78701\n## Private\n- Secret token: MY_PRIVATE_FACT_777\n- Visa: F-1 CPT\n`,
  );
  await call("fill_application", { job_id: id });
  const page = browser.form(id)!.page;
  await page.locator("form").evaluate((form) => form.insertAdjacentHTML("afterbegin", `
    <label for="s1">Summary One</label><input id="s1" value="999 Secret Lane">
    <label for="s2">Summary Two</label><input id="s2" value="MY_PRIVATE_FACT_777">
    <label for="s3">Summary Three</label><input id="s3" value="78701">
    <label for="s4">Summary Four</label><input id="s4" value="F-1">
    <label for="s5">Summary Five</label><input id="s5" value="CPT">
    <label for="s6">Summary Six</label><input id="s6" value="999">
    <label for="s7">Summary Seven</label><input id="s7" value="on F-1 now">
    <label for="s8">Summary Eight</label><input id="s8" value="room 999">
  `));
  const review = await call("fill_application", { job_id: id });
  assert.ok(review.ok, review.text);
  assert.doesNotMatch(review.text, /999 Secret Lane|MY_PRIVATE_FACT_777|78701|"F-1"|"CPT"|"999"|on F-1 now|room 999/);
  for (const q of ["Summary One", "Summary Two", "Summary Three", "Summary Four", "Summary Five", "Summary Six", "Summary Seven", "Summary Eight"]) {
    const field = review.body["fields"].find((f: { question: string }) => f.question === q);
    assert.ok(field, q);
    assert.equal(field.value, undefined, `${q} must not return echoed private text`);
  }

  // PA6 nit: submitting while an optional private-answers tab is open closes the tab before sending.
  if (process.platform === "linux" && !process.env["DISPLAY"] && !process.env["WAYLAND_DISPLAY"]) return;
  await page.locator("form").evaluate((form) => {
    form.insertAdjacentHTML("afterbegin", `<label for="vet">Veteran status</label><select id="vet"><option value=""></option><option>I am not a protected veteran</option><option>Decline to answer</option></select>`);
  });
  const withTab = await call("fill_application", { job_id: id });
  assert.equal(withTab.body["private_answers_tab_open"], true);
  const openBeforeSubmit = browser.form(id)!.privateTab;
  assert.ok(openBeforeSubmit && !openBeforeSubmit.isClosed());
  const closedOnSubmit = openBeforeSubmit.waitForEvent("close");
  const sent = await call("submit_application", { job_ids: [id], users_latest_message: "submit the Beta Forms application" });
  assert.ok(sent.ok, sent.text);
  assert.equal(sent.body["results"][0]["submitted"], true);
  await closedOnSubmit;
  assert.equal(openBeforeSubmit.isClosed(), true);
});

test("tailoring reports the printable room before any bullets are cut", { skip: NO_BROWSER }, async () => {
  const found = await call("find_jobs", { companies: ["Alpha Words"] });
  const result = await call("tailor_resume", { job_id: found.body["jobs"][0]["id"] });
  assert.ok(result.ok, result.text);
  assert.match(result.body["page_room"], /about [1-9]\d* .*lines? left/i);
  assert.match(result.body["page_room"], /keep all/i);
  await writeFile(home.factsFile, SAMPLE_FACTS.replace("## Project:", "- Built a retry service in Go.\n".repeat(85) + "\n## Project:"));
  const long = await call("tailor_resume", { job_id: found.body["jobs"][0]["id"] });
  assert.match(long.body["page_room"], /lines over one page/);
});
