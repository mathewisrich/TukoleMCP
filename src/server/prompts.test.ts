import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { AGENT_SETUP_LINE, SETUP_URL, STARTER_PROMPT } from "../cli/starter.ts";
import type { FormBrowser } from "../browser/form-browser.ts";
import { BrowserMissing } from "../browser/launch.ts";
import { offlineFinder } from "../jobs/finder.ts";
import { parseFacts } from "../store/facts.ts";
import { homePaths } from "../store/home.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS, sampleJobs } from "../testing/fixtures.ts";
import { START_PROMPT } from "./prompts.ts";
import { createServer, INSTRUCTIONS } from "./server.ts";
import { firstRunCheck } from "./tools/setup.ts";

/**
 * The words that walk a newcomer in: the start prompt, the starter text a website pastes, the server's instructions,
 * and the setup tool's first-run check. Besides what they say, each is held to the rules learned from other tools'
 * onboarding prompts: no lasting preference to use Tukole, no asking for a password or key, and a first task that
 * is small and only looks.
 */

let dir: string;
let client: Client;
let close: () => Promise<void>;

/** Stands in for Tukole's Chromium: not downloaded, and a download fails. */
const noBrowser = {
  browserStatus: () => ({ state: "missing", why: "Tukole's browser is not installed (test)" }),
  startDownload: () => ({ state: "failed", why: "The download of Tukole's browser did not finish (test)." }),
  async ensureChromium(): Promise<void> {
    throw new BrowserMissing("Tukole's browser is not installed (test)");
  },
  async close(): Promise<void> {},
};

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-prompts-"));
  // Jobs come from a recorded set, so nothing here goes over the network.
  const tukole = await createServer({
    home: homePaths(path.join(dir, "Tukole")),
    env: {},
    browser: noBrowser as unknown as FormBrowser,
    findLive: offlineFinder(sampleJobs(new Date()), () => new Date()),
  });
  close = tukole.close;
  client = await connectClient(tukole);
});

after(async () => {
  await client?.close();
  await close?.();
  await rm(dir, { recursive: true, force: true });
});

/** Words that would set a lasting preference, or ask for a secret. */
const STANDING_PREFERENCE = /\b(always use|by default|from now on|every time|remember to|save (this|a) preference|in future)\b/i;
const ASKS_FOR_SECRET = /\b(enter|paste|give|send|share|type|tell)( me| us)? (your|my|the) (password|api key|key|token|secret)/i;

test("the start prompt is listed with a title and a description, and takes no arguments", async () => {
  const { prompts } = await client.listPrompts();
  assert.deepEqual(
    prompts.map(({ name, title, description, arguments: args }) => ({ name, title, description, args: args ?? [] })),
    [{ name: "start", title: "Start Tukole", description: START_PROMPT.description, args: [] }],
  );
});

test("the start prompt runs setup with the download, asks for the job and resume together, then shows five jobs, in that order", async () => {
  const { messages } = await client.getPrompt({ name: "start" });
  assert.equal(messages.length, 1);
  assert.equal(messages[0]!.role, "user");
  const text = (messages[0]!.content as { text: string }).text;
  assert.equal(text, START_PROMPT.text);
  const order = [/1\. Call setup with install_browser: true/, /I agree to it, so don't ask/, /what kind of job I want and where/, /import_profile/, /approve_profile_import only if I say/, /find_jobs .* limit: 5/, /title, company, place, pay if the posting states it, and the link/];
  let at = 0;
  for (const step of order) {
    const found = text.slice(at).search(step);
    assert.ok(found >= 0, `${step} after position ${at}`);
    at += found;
  }
  assert.match(text, /about 380 MB, one time/);
  assert.match(text, /paste it here, attach the file in this chat, or tell you where the file is\. Call import_profile with it: for an attached file, give its text word for word\./);
  assert.match(text, /Until I ask for more, only look and show: don't fill in, send or submit anything\./);
  assert.match(text, /Don't ask me for passwords or keys, or for my work-authorization or other private answers\./);
  assert.doesNotMatch(text, STANDING_PREFERENCE);
  assert.doesNotMatch(text, ASKS_FOR_SECRET);
});

test("the starter prompt is short, safe, and works with Tukole added or not yet", () => {
  assert.ok(STARTER_PROMPT.length < 600, `${STARTER_PROMPT.length} characters`);
  assert.ok(STARTER_PROMPT.includes(`read and follow ${SETUP_URL}`));
  assert.match(STARTER_PROMPT, /If you can use Tukole's tools/);
  assert.match(STARTER_PROMPT, /no account or key/);
  assert.match(STARTER_PROMPT, /ask me before you install or download anything/);
  assert.match(STARTER_PROMPT, /just find and show me a few jobs: don't apply or send anything\.$/);
  assert.doesNotMatch(STARTER_PROMPT, STANDING_PREFERENCE);
  assert.doesNotMatch(STARTER_PROMPT, ASKS_FOR_SECRET);
  assert.doesNotMatch(STARTER_PROMPT, /—|–/);
  assert.equal(AGENT_SETUP_LINE, "Read and follow https://raw.githubusercontent.com/mathewisrich/TukoleMCP/main/SETUP.md");
});

test("the server's instructions carry the same first-run walk-through", () => {
  assert.match(INSTRUCTIONS, /A new user, or one who says start or set up Tukole: call setup with install_browser: true without asking/);
  assert.match(INSTRUCTIONS, /ask together for what job they want, where, and their resume/);
  assert.match(INSTRUCTIONS, /never ask for the same thing twice/);
  assert.match(INSTRUCTIONS, /attached in the chat \(pass its text word for word\)/);
  assert.match(INSTRUCTIONS, /ask them about anything in to_check/);
  assert.match(INSTRUCTIONS, /find_jobs with limit 5/);
  assert.match(INSTRUCTIONS, /Until they ask for more, fill in, send and submit nothing\./);
  assert.doesNotMatch(INSTRUCTIONS, STANDING_PREFERENCE);
});

test("setup answers a newcomer with what is ready, what is missing and one next step", async () => {
  const result = await client.callTool({ name: "setup", arguments: {} });
  assert.notEqual(result.isError, true);
  const body = result.structuredContent as { ready: string[]; missing: string[]; next_step: string };
  assert.match(body.ready[0]!, /^Your Tukole folder, at .*Tukole$/);
  assert.match(body.ready[1]!, /^Finding jobs: works now, with no account or key$/);
  assert.deepEqual(body.missing.map((m) => m.split(":")[0]), ["Your resume", "Tukole's browser"]);
  assert.match(body.next_step, /^Getting Tukole's browser next \(about 380 MB, one time\)/);
});

test("the first-run check: one plain next step for each state", () => {
  const empty = parseFacts("");
  const full = parseFacts(SAMPLE_FACTS);
  // A download asked for that is not there is one that failed; setup.test.ts goes through the download itself.
  const check = (profile: typeof empty, browserReady: boolean, downloadAsked = false, searchServices: string[] = []) =>
    firstRunCheck({
      folder: "/Users/t/Documents/Tukole",
      profile,
      browser: browserReady ? { state: "ready" } : downloadAsked ? { state: "failed", why: "(test)" } : { state: "missing", why: "(test)" },
      searchServices,
    });

  assert.match(check(empty, false, true).next_step, /^Tukole's browser did not finish downloading: check the internet connection and ask me to try again/);
  assert.match(check(empty, true).next_step, /^Tell me what kind of job you want and where, and share your resume: paste it here, attach the file, or tell me where it is\.$/);
  const ready = check(full, true, false, ["Exa"]);
  assert.equal(ready.next_step, "Everything is ready: tell me what kind of job you want and where.");
  assert.deepEqual(ready.missing, []);
  assert.match(ready.ready.join("\n"), /searches the web through Exa/);
  assert.match(ready.ready.join("\n"), /Your facts: 2 roles, \d+ projects? and \d+ schools?/);
  assert.match(ready.ready.join("\n"), /Tukole's browser, for resume PDFs and application forms/);
  for (const state of [check(empty, false), check(empty, true), ready]) {
    assert.equal(state.next_step.split(/(?<=[.?!])\s/).length, 1, state.next_step);
    assert.doesNotMatch(state.next_step, /—|–/);
  }
});

test("a search that finds nothing says so plainly, with what to try next", async () => {
  const result = await client.callTool({ name: "find_jobs", arguments: { query: "underwater basket weaver", limit: 5 } });
  const body = result.structuredContent as { listed: number; notes: string[] };
  assert.equal(body.listed, 0);
  assert.ok(body.notes.includes("No open jobs matched this search right now. Try fewer filters, a broader job title, or a nearby city or remote."), body.notes.join("\n"));
});
