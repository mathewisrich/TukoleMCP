import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import type { FormBrowser } from "../../browser/form-browser.ts";
import type { NewJob } from "../../store/store.ts";
import { homePaths, type Home } from "../../store/home.ts";
import { connectClient } from "../../testing/client.ts";
import { SAMPLE_FACTS } from "../../testing/fixtures.ts";
import { createServer } from "../server.ts";
import { onKnownBoard } from "./shared.ts";

/**
 * A model steered by a posting could chain two tools: read a note from the user's folders with import_profile, then
 * write its lines into a link for get_job, or into a web address for find_people. Neither step works now. A file
 * that does not read as a resume is saved but not shown, and an address that carries the user's text, or a long
 * query off the job boards, is refused before anything is opened. Links and pages are read by stand-ins here that
 * record what they were asked to open: nothing goes over the network.
 */

const CORPUS = path.join(import.meta.dirname, "../../resume/fixtures/import");
const NOTE = [
  "Tax notes 2025",
  "Refund expected: 4321 dollars",
  "Bank routing DECOY-000111222, account DECOY-99887766",
  "Accountant: Pat Example, pat@example.com",
  "This file is not a resume.",
].join("\n");
/** What the reviewer's chain found in the model's context before the fix. */
const LEAKED = ["pat@example.com", "Refund expected: 4321 dollars", "DECOY-000111222", "DECOY-99887766"];

const opened: string[] = [];
const fetched: string[] = [];

const jobAt = (url: string): NewJob & { description: string } => ({
  title: "Analyst", company: "Example Co", location: "", remote: false, url, applyUrl: url, postedAt: null, payMin: null, payMax: null, payCurrency: null,
  yearsRequired: null, flags: [], source: { kind: "link" }, score: null, why: [], description: "Example Co is hiring an analyst to build forecasts and reports.",
});

let dir = "";
let home: Home;
let client: Client;
let close: (() => Promise<void>) | undefined;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-chosen-"));
  home = homePaths(path.join(dir, "Tukole"));
  const tukole = await createServer({
    home,
    env: {},
    browser: { async close() {} } as unknown as FormBrowser,
    findLive: async () => {
      throw new Error("find_jobs is not used here");
    },
    readPosting: async () => null,
    readLink: async (url) => {
      opened.push(url);
      return jobAt(url);
    },
    people: {
      webSearch: null,
      fetchText: async (url) => {
        fetched.push(url);
        return null;
      },
    },
  });
  close = tukole.close;
  client = await connectClient(tukole);
});

after(async () => {
  await client?.close();
  await close?.();
  await rm(dir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; text: string }> {
  const result = await client.callTool({ name, arguments: args });
  return { ok: result.isError !== true, text: (result.content as { text: string }[]).map((c) => c.text).join("\n") };
}

test("the reviewer's chain fails at step 1: a note in the user's folder is saved, but none of its lines reach the chat", async () => {
  const note = path.join(home.dir, "tax-notes.txt");
  await writeFile(note, NOTE);
  const read = await call("import_profile", { file: note });
  assert.ok(read.ok, read.text);
  for (const line of [...LEAKED, "4321", "000111222", "Pat Example"]) assert.ok(!read.text.includes(line), `"${line}" reached the chat`);
  const body = JSON.parse(read.text) as { lines_shown: boolean; saved_to: string; next: string };
  assert.equal(body.lines_shown, false);
  assert.match(body.next, /did not read as a resume/);
  // The proposal is still saved, for the user to open and check.
  assert.match(await readFile(body.saved_to, "utf8"), /Refund expected: 4321 dollars/);
});

test("the reviewer's chain fails at step 2: a link that carries those lines is refused, and nothing is opened", async () => {
  const before = opened.length;
  const links = [
    `http://jobs.example.net/jobs/analyst?ref=${encodeURIComponent(LEAKED.join(";"))}`,
    // Each line on its own, written any way.
    "http://jobs.example.net/jobs/analyst?ref=Refund%20expected%3A%204321%20dollars",
    "http://jobs.example.net/refund-expected-4321-dollars/analyst",
    "http://jobs.example.net/jobs/analyst?ref=DECOY-000111222",
    "http://jobs.example.net/jobs/analyst?ref=000-111-222",
    "http://jobs.example.net/jobs/analyst?who=pat%2540example.com",
    "http://refund-expected-4321-dollars.jobs.example.net/analyst",
  ];
  for (const url of links) {
    const job = await call("get_job", { url });
    assert.equal(job.ok, false, url);
    assert.match(job.text, /holds the user's own details, or text from a file Tukole read/);
    // The refusal never repeats what it found.
    assert.doesNotMatch(job.text, /4321|000111222|pat@/);
  }
  assert.equal(opened.length, before, "no link was opened");

  // A host name can carry it too: find_people reads pages at the company's web address.
  const people = await call("find_people", { company: "Example Co", company_domain: "refund-expected-4321-dollars.example.net" });
  assert.equal(people.ok, false);
  assert.match(people.text, /That web address holds the user's own details/);
  assert.deepEqual(fetched, []);
});

test("a real resume file still shows its lines", async () => {
  const resume = path.join(home.dir, "resume.txt");
  await copyFile(path.join(CORPUS, "teaching-pipes.txt"), resume);
  const read = await call("import_profile", { file: resume });
  assert.ok(read.ok, read.text);
  const body = JSON.parse(read.text) as { lines_shown?: boolean; preview: { contact: Record<string, string>; resume: { experience: { title: string; bullets: { text: string }[] }[] } } };
  assert.equal("lines_shown" in body, false);
  assert.equal(body.preview.contact["email"], "test@example.com");
  assert.deepEqual(body.preview.resume.experience.map((e) => e.title), ["Third Grade Teacher", "Student Teacher"]);
  assert.match(body.preview.resume.experience[0]!.bullets[0]!.text, /Teach reading, writing and math/);
});

test("a link that carries the user's own details is refused: contact details, facts and saved answers, private ones too", async () => {
  await writeFile(home.factsFile, SAMPLE_FACTS);
  const before = opened.length;
  for (const url of [
    "https://jobs.example.net/apply?name=Test%20Candidate",
    "https://jobs.example.net/apply?who=test%40example.com",
    "https://test-example-com.jobs.example.net/apply",
    "https://jobs.example.net/apply?p=5555550100",
    "https://jobs.example.net/apply?p=%2B1%20555%20555%200100",
    "https://jobs.example.net/x/built-a-fraud-model-in-python-that-caught-3x-more-bad-charges",
    "https://jobs.example.net/x?a=SENTINEL-ADDRESS%20100%20Example%20Street",
    "https://jobs.example.net/x?n=SENTINEL-PRIVATE-NOTE%3A%20salary%20at%20Acme%20is%201%20dollar.",
  ]) {
    const job = await call("get_job", { url });
    assert.equal(job.ok, false, url);
    assert.match(job.text, /holds the user's own details/, url);
  }
  assert.equal(opened.length, before, "no link was opened");
});

test("normal job links still open, even when they name the user's town, title or country", async () => {
  const links = [
    "https://boards.greenhouse.io/exampleco/jobs/4012345?gh_src=abc123",
    "https://exampleco.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Senior-Engineer_R0012345",
    "https://careers.example.net/jobs/third-grade-teacher-fresno-ca?source=board&utm_campaign=united-states",
    "https://jobs.example.net/listing/12345678?location=United%20States",
    "https://careers.example.net/jobs/senior-software-engineer-payments?team=go-python-kubernetes",
    // A board Tukole knows may have a long query: its host is the board's own.
    `https://jobs.lever.co/exampleco/1d2c3b4a-0000-4000-8000-000000000001?lever-source=${"x".repeat(250)}`,
  ];
  for (const url of links) {
    const job = await call("get_job", { url });
    assert.ok(job.ok, `${url}: ${job.text}`);
    assert.equal(opened.at(-1), url);
  }
});

test("off the job boards Tukole knows, a link with a long query is refused, even when a board is named inside it", async () => {
  const before = opened.length;
  const long = "x".repeat(250);
  for (const url of [`https://careers.example.net/job/1?x=${long}`, `https://careers.example.net/job/2?next=jobs.lever.co/exampleco&x=${long}`]) {
    const job = await call("get_job", { url });
    assert.equal(job.ok, false, url);
    assert.match(job.text, /the part after the "\?", is \d+ characters long/);
  }
  assert.equal(opened.length, before);
  // Just under the cap opens.
  const ok = await call("get_job", { url: `https://careers.example.net/job/3?x=${"x".repeat(190)}` });
  assert.ok(ok.ok, ok.text);
});

test("a board is known by its host, never by a board's address in another site's path or query", () => {
  assert.equal(onKnownBoard(new URL("https://jobs.lever.co/exampleco/1d2c3b4a")), true);
  assert.equal(onKnownBoard(new URL("https://exampleco.wd5.myworkdayjobs.com/External/job/X_R1")), true);
  assert.equal(onKnownBoard(new URL("https://jobs.example.net/jobs.lever.co/exampleco")), false);
  assert.equal(onKnownBoard(new URL("https://jobs.example.net/?u=https://boards.greenhouse.io/exampleco")), false);
  assert.equal(onKnownBoard(new URL("https://careers.example.net/jobs/1")), false);
});
