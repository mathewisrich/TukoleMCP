import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { Client as ClientV1 } from "@modelcontextprotocol/sdk/client/index.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { FormBrowser } from "../../browser/form-browser.ts";
import { offlineFinder, offlineLinkReader, offlinePostingReader, type OfflineJobs } from "../../jobs/finder.ts";
import { homePaths } from "../../store/home.ts";
import { NO_BROWSER } from "../../testing/browser.ts";
import { MODERN_REVISION } from "../../testing/client.ts";
import { SAMPLE_FACTS } from "../../testing/fixtures.ts";
import { createServer as createTukole, type Tukole } from "../server.ts";

/**
 * The confirm box before Submit (MCP form elicitation), in Tukole's own headless Chromium against made-up forms served
 * from 127.0.0.1: a yes presses, a no or a closed box presses nothing, a yes for forms that changed presses nothing,
 * and an app that cannot show a form goes on as before. Both protocol eras. No request leaves this machine.
 */

const NOW = new Date();
const COMPANIES = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel"].map((c) => `${c} Confirm`);
const FORM = (slugName: string): string => `<!doctype html><html><head><title>Apply: Clerk</title></head><body>
<h1>Clerk</h1>
<form action="/send-${slugName}" method="post">
  <label for="fn">First Name *</label><input id="fn" name="first_name" required>
  <label for="ln">Last Name *</label><input id="ln" name="last_name" required>
  <label for="em">Email *</label><input id="em" name="email" type="email" required>
  <label for="ci">City</label><input id="ci" name="city">
  <button type="submit">Submit application</button>
</form></body></html>`;
const THANKS = `<!doctype html><html><body><h1>Thank you for applying!</h1><p>Your application has been received.</p></body></html>`;
const slugOf = (company: string): string => company.split(" ")[0]!.toLowerCase();

let site: Server;
const posts: string[] = [];
let dir: string;
let tukole: Tukole;

before(async () => {
  if (NO_BROWSER) return;
  const root = process.env["TUKOLE_TEST_BROWSER_TMP"] ?? tmpdir();
  await mkdir(root, { recursive: true });
  dir = await mkdtemp(path.join(root, "tukole-confirm-"));
  process.env["TMPDIR"] = dir;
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
    const form = COMPANIES.map(slugOf).find((s) => url.startsWith(`/apply-${s}`));
    if (!form) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html" }).end(FORM(form));
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  const home = homePaths(path.join(dir, "Tukole"));
  await mkdir(home.dir, { recursive: true });
  await writeFile(home.factsFile, SAMPLE_FACTS);
  const listing = (company: string) => ({
    title: "Clerk", company, location: "Remote - Austin, TX", remote: true, url: `${base}/apply-${slugOf(company)}`, postedAt: NOW.toISOString(), pay: null, yearsRequired: null, flags: [],
    postingRead: true, source: { kind: "listing" as const, feed: "fixture" }, foundBy: ["listings" as const], score: 1, why: [], matched: [],
  });
  const data: OfflineJobs = { jobs: COMPANIES.map(listing), postings: {} };
  tukole = await createTukole({
    home,
    env: { TUKOLE_ALLOW_LOCAL_FORMS: "1" },
    findLive: offlineFinder(data, () => NOW),
    readPosting: offlinePostingReader(data),
    readLink: offlineLinkReader(data, true),
    people: { webSearch: null, fetchText: async () => null },
    browser: new FormBrowser({ allowLocal: true, download: false, env: process.env, jobSystemHosts: ["127.0.0.1"] }),
  });
});

after(async () => {
  await tukole?.close();
  await new Promise<void>((resolve) => (site ? site.close(() => resolve()) : resolve()));
  if (dir) await rm(dir, { recursive: true, force: true });
});

interface Called {
  ok: boolean;
  text: string;
  body: Record<string, any>;
}
interface Session {
  call: (name: string, args?: Record<string, unknown>) => Promise<Called>;
  close: () => Promise<void>;
}
/** What the user does in the box, and the boxes they were shown. */
type Answer = (message: string, call: Session["call"]) => Promise<{ action: "accept" | "decline" | "cancel"; content?: Record<string, string | number | boolean | string[]> }>;

const called = (result: object): Called => {
  const text = ((result as { content: { text: string }[] }).content ?? []).map((c) => c.text).join("\n");
  let body: Record<string, any> = {};
  try {
    body = JSON.parse(text) as Record<string, any>;
  } catch {
    // A refusal is one plain sentence.
  }
  return { ok: (result as { isError?: boolean }).isError !== true, text, body };
};

/** An app on the 2026-07-28 revision: it shows the box itself and calls again with the answer. */
async function modernApp(answer: Answer | null): Promise<Session> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  serveStdio(() => tukole.mcpServer(), { transport: serverSide });
  const client = new Client({ name: "confirm-modern", version: "1" }, { versionNegotiation: { mode: { pin: MODERN_REVISION } }, ...(answer ? { capabilities: { elicitation: { form: {} } } } : {}) });
  const session: Session = { call: async (name, args = {}) => called(await client.callTool({ name, arguments: args })), close: () => client.close() };
  if (answer) client.setRequestHandler("elicitation/create", async (request) => answer((request.params as { message: string }).message, session.call));
  await client.connect(clientSide);
  return session;
}

/** An app on the 2025 handshake (MCP SDK 1): the server sends it a plain elicitation request. */
async function olderApp(answer: Answer | null): Promise<Session> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  serveStdio(() => tukole.mcpServer(), { transport: serverSide });
  const client = new ClientV1({ name: "confirm-older", version: "1" }, answer ? { capabilities: { elicitation: {} } } : {});
  const session: Session = { call: async (name, args = {}) => called(await client.callTool({ name, arguments: args })), close: () => client.close() };
  if (answer) client.setRequestHandler(ElicitRequestSchema, async (request) => answer(request.params.message, session.call));
  await client.connect(clientSide as never);
  return session;
}

/** Find the company's job, fill its form and show it, as the user would see it. */
async function filled(app: Session, company: string): Promise<number> {
  const found = await app.call("find_jobs", { companies: [company] });
  assert.equal(found.body["listed"], 1, found.text);
  const id = found.body["jobs"][0]["id"] as number;
  const fill = await app.call("fill_application", { job_id: id });
  assert.ok(fill.ok, fill.text);
  return id;
}

const sentTo = (company: string): number => posts.filter((p) => p === `/send-${slugOf(company)}`).length;

for (const [era, connect] of [["2026-07-28", modernApp], ["2025 handshake", olderApp]] as const) {
  test(`${era}: a yes in the box presses, and the box names the form from Tukole's folder`, { skip: NO_BROWSER, timeout: 120_000 }, async () => {
    const company = era === "2026-07-28" ? COMPANIES[0]! : COMPANIES[1]!;
    const shown: string[] = [];
    const app = await connect(async (message) => {
      shown.push(message);
      return { action: "accept", content: { submit: true } };
    });
    const id = await filled(app, company);
    const sent = await app.call("submit_application", { job_ids: [id], users_latest_message: "submit" });
    assert.ok(sent.ok, sent.text);
    assert.equal(sent.body["results"][0]["button_pressed"], true, sent.text);
    assert.equal(shown.length, 1);
    assert.match(shown[0]!, new RegExp(`Clerk at ${company} \\(job ${id}\\)`));
    assert.equal(sentTo(company), 1);
    await app.close();
  });

  test(`${era}: a no, or a closed box, presses nothing`, { skip: NO_BROWSER, timeout: 120_000 }, async () => {
    const company = era === "2026-07-28" ? COMPANIES[2]! : COMPANIES[3]!;
    const answers = [{ action: "decline" as const }, { action: "cancel" as const }, { action: "accept" as const, content: { submit: false } }];
    let i = 0;
    const app = await connect(async () => answers[i++]!);
    const id = await filled(app, company);
    for (let k = 0; k < answers.length; k++) {
      const sent = await app.call("submit_application", { job_ids: [id], users_latest_message: "submit" });
      assert.equal(sent.ok, false, sent.text);
      assert.match(sent.text, /said no in the confirm box, or closed it\. Nothing was pressed/);
    }
    assert.equal(sentTo(company), 0);
    await app.close();
  });
}

test("a yes for a form that changed while the box was open presses nothing", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const company = COMPANIES[4]!;
  let id = 0;
  const app = await modernApp(async (_message, call) => {
    // The form changes after the box was asked and before the yes comes back.
    const changed = await call("change_form_answer", { job_id: id, question: "City", answer: "Austin" });
    assert.equal(changed.body["done"], true, changed.text);
    return { action: "accept", content: { submit: true } };
  });
  id = await filled(app, company);
  const sent = await app.call("submit_application", { job_ids: [id], users_latest_message: "submit" });
  assert.equal(sent.ok, false, sent.text);
  assert.match(sent.text, /the yes in the confirm box was for .*these forms as they were before a change/);
  assert.equal(sentTo(company), 0);
  await app.close();
});

test("an app that cannot show a form goes on as before: the user's words decide", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const company = COMPANIES[5]!;
  const app = await modernApp(null);
  const id = await filled(app, company);
  const sent = await app.call("submit_application", { job_ids: [id], users_latest_message: "submit" });
  assert.ok(sent.ok, sent.text);
  assert.equal(sent.body["results"][0]["button_pressed"], true, sent.text);
  assert.equal(sentTo(company), 1);
  await app.close();
});

test("marked not sent, filled and sent again: one more press, one live row, the old row kept, and no third press", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const company = COMPANIES[6]!;
  const app = await modernApp(null);
  const id = await filled(app, company);
  const first = await app.call("submit_application", { job_ids: [id], users_latest_message: "submit" });
  assert.equal(first.body["results"][0]["button_pressed"], true, first.text);
  const marked = await app.call("mark_not_sent", { job_id: id, users_latest_message: "It didn't go through" });
  assert.equal(marked.body["marked"], false, marked.text); // the site confirmed it, so it is kept
  // One the site did not confirm: the user's word that it did not go in.
  const row = tukole.store.applications().find((a) => a.jobId === id)!;
  tukole.store.markNotSent(row.id, "not sent");
  const refill = await app.call("fill_application", { job_id: id });
  assert.ok(refill.ok, refill.text);
  const again = await app.call("submit_application", { job_ids: [id], users_latest_message: "submit" });
  assert.ok(again.ok, again.text);
  assert.equal(again.body["results"][0]["button_pressed"], true, again.text);
  assert.equal(again.body["results"][0]["in_the_tracker"], true, again.text);
  assert.equal(sentTo(company), 2);
  assert.deepEqual(tukole.store.applications().filter((a) => a.jobId === id).map((a) => a.stage).sort(), ["applied", "not sent"]);
  const third = await app.call("submit_application", { job_ids: [id], users_latest_message: "submit" });
  assert.equal(sentTo(company), 2, third.text);
  await app.close();
});

test("a press the tracker cannot record is said plainly, never as \"try again\"", { skip: NO_BROWSER, timeout: 120_000 }, async () => {
  const company = COMPANIES[7]!;
  const app = await modernApp(null);
  const id = await filled(app, company);
  const add = tukole.store.addApplication;
  tukole.store.addApplication = () => {
    throw new Error("disk I/O error");
  };
  try {
    const sent = await app.call("submit_application", { job_ids: [id], users_latest_message: "submit" });
    assert.ok(sent.ok, sent.text);
    const result = sent.body["results"][0];
    assert.equal(result["button_pressed"], true, sent.text);
    assert.equal(result["in_the_tracker"], false, sent.text);
    assert.match(result["note"], /The button was pressed, but Tukole could not write it to the tracker \(disk I\/O error\)\. Do not send this form again/);
    assert.doesNotMatch(sent.text, /try once more/i);
  } finally {
    tukole.store.addApplication = add;
  }
  assert.equal(sentTo(company), 1);
  await app.close();
});
