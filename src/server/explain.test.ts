import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { FormBrowser } from "../browser/form-browser.ts";
import { BrowserMissing } from "../browser/launch.ts";
import { offlineFinder } from "../jobs/finder.ts";
import { NotReadable } from "../safety/addresses.ts";
import { homePaths } from "../store/home.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS, sampleJobs } from "../testing/fixtures.ts";
import { explain, failureText, logEntry } from "./explain.ts";
import { Refusal } from "./refusal.ts";
import { createServer } from "./server.ts";

/**
 * What the user reads when a tool fails. Tukole's own words pass as they are; an error Tukole did not expect is
 * said in one or two plain sentences, and its own text goes only to the server's log.
 */

const RAW = "No GlobalWorkerOptions.workerSrc specified.";

/** The number of sentences in a message. */
const sentences = (text: string): number => text.split(/(?<=[.?!])\s+(?=[A-Z])/).length;

test("an error Tukole did not expect is said in plain words, never in its own", () => {
  const said = explain(new Error(`${RAW}\n    at PDFWorker.fromPort (pdf.mjs:1:1)`), "Propose facts from a resume");
  assert.equal(said, 'Something went wrong inside Tukole, so "Propose facts from a resume" did not finish. Try once more, and if it fails the same way, try another way or leave this step for now.');
  assert.doesNotMatch(said, /GlobalWorkerOptions|workerSrc|pdf\.mjs/);
  assert.equal(explain(new Error(RAW)), "Something went wrong inside Tukole, so that did not finish. Try once more, and if it fails the same way, try another way or leave this step for now.");
  assert.equal(explain("a thrown string"), explain(new Error(RAW)));
});

test("a lost connection, a wait that ran out and a closed browser each say what to try next", () => {
  const offline = new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND boards.example.com"), { code: "ENOTFOUND" }) });
  assert.equal(explain(offline, "Find jobs"), 'Tukole could not reach the website it needed for "Find jobs". Check the internet connection, then try again in a minute.');
  assert.match(explain(new Error("page.goto: net::ERR_INTERNET_DISCONNECTED at https://jobs.example.com/1")), /^Tukole could not reach the website it needed for that\./);

  const slow = Object.assign(new Error("page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to ..."), { name: "TimeoutError" });
  assert.equal(explain(slow, "Fill an application form"), '"Fill an application form" took too long, so Tukole stopped waiting. Try again in a minute.');
  assert.equal(explain(slow), "That took too long, so Tukole stopped waiting. Try again in a minute.");

  const closed = new Error("page.click: Target page, context or browser has been closed\nCall log: ...");
  assert.equal(explain(closed, "Submit applications"), 'Tukole\'s browser closed before "Submit applications" finished. Try again, and Tukole will open it again.');

  for (const err of [new Error(RAW), offline, slow, closed]) {
    const message = explain(err, "Make the resume PDF");
    assert.ok(sentences(message) <= 2, message);
    assert.doesNotMatch(message, /—|–/);
    assert.doesNotMatch(message, /ENOTFOUND|net::|Timeout 30000ms|Target page|Call log/);
  }
});

test("Tukole's own words, and a folder the user can fix, pass as they are", () => {
  assert.equal(explain(new Refusal("At most two applications at one company.")), "At most two applications at one company.");
  assert.equal(explain(new NotReadable("That page is on this computer's own network, so Tukole will not open it.")), "That page is on this computer's own network, so Tukole will not open it.");
  assert.equal(explain(new BrowserMissing("Tukole's browser is still downloading. Ask me again in a minute.")), "Tukole's browser is still downloading. Ask me again in a minute.");
  const denied = Object.assign(new Error("EACCES: permission denied, mkdir '/Users/t/Documents/Tukole'"), { code: "EACCES", path: "/Users/t/Documents/Tukole" });
  assert.match(explain(denied), /^Tukole is not allowed to save files in \/Users\/t\/Documents\/Tukole\./);
});

test("only an unexpected failure goes to the log, in full, with any line about a private answer held back", () => {
  const logged: string[] = [];
  const tool = { name: "import_profile", title: "Propose facts from a resume" };
  failureText(new Refusal("Give either text or file."), tool, (text) => logged.push(text));
  failureText(new BrowserMissing("Tukole's browser is not installed."), tool, (text) => logged.push(text));
  assert.equal(logged.length, 0, "expected failures are already said in full");

  const err = new Error(`${RAW}\nwhile reading: Do you require visa sponsorship? Yes`, { cause: new Error("worker failed to load") });
  const said = failureText(err, tool, (text) => logged.push(text));
  assert.doesNotMatch(said, /GlobalWorkerOptions/);
  assert.equal(logged.length, 1);
  const entry = logged[0]!;
  assert.match(entry, /^Tukole: import_profile failed:\nError: No GlobalWorkerOptions\.workerSrc specified\./);
  assert.match(entry, /^\s+at /m, "where in the code it happened");
  assert.match(entry, /caused by:\nError: worker failed to load/);
  assert.doesNotMatch(entry, /visa sponsorship/, "a line about a private answer is held back");
  assert.ok(logEntry("x", new Error("one")).split("\n").length <= 31);
});

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

test("through the server: a tool that meets an unexpected error answers in plain words, with the details in the log", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "tukole-explain-"));
  dirs.push(dir);
  const home = homePaths(path.join(dir, "Tukole"));
  const logged: string[] = [];
  // A browser whose form filling breaks the way a library breaks: with text meant for a programmer.
  const broken = {
    browserStatus: () => ({ state: "ready" }),
    startDownload: () => ({ state: "ready" }),
    ensureChromium: async () => undefined,
    fill: async () => {
      throw new Error(`${RAW}\n    at getWorkerSrc (pdf.mjs:12:3)`);
    },
    close: async () => undefined,
  };
  const now = new Date("2026-12-11T15:00:00Z");
  const tukole = await createServer({ home, env: {}, findLive: offlineFinder(sampleJobs(now), () => now), browser: broken as unknown as FormBrowser, now: () => now, log: (text) => logged.push(text) });
  const client = await connectClient(tukole);
  try {
    await writeFile(home.factsFile, SAMPLE_FACTS);
    const job = tukole.store.upsertJob(
      { title: "Analyst", company: "Pi Bank", location: "Remote", remote: true, url: "https://jobs.example.com/pi/1", applyUrl: "https://jobs.example.com/pi/1", postedAt: null, payMin: null, payMax: null, payCurrency: null, yearsRequired: null, flags: [], source: { kind: "link" }, score: null, why: [] },
      now,
    ).id;
    const result = await client.callTool({ name: "fill_application", arguments: { job_id: job } });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    const text = (result.content as { text: string }[]).map((c) => c.text).join("\n");
    assert.equal(text, 'Something went wrong inside Tukole, so "Fill an application form" did not finish. Try once more, and if it fails the same way, try another way or leave this step for now.');
    assert.equal(logged.length, 1);
    assert.match(logged[0]!, /^Tukole: fill_application failed:\nError: No GlobalWorkerOptions\.workerSrc specified\./);
  } finally {
    await client.close();
    await tukole.close();
  }
});
