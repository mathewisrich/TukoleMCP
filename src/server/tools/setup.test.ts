import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { FormBrowser } from "../../browser/form-browser.ts";
import { BrowserMissing } from "../../browser/launch.ts";
import { offlineFinder, offlineLinkReader, offlinePostingReader } from "../../jobs/finder.ts";
import { homePaths } from "../../store/home.ts";
import type { Store } from "../../store/store.ts";
import { connectClient } from "../../testing/client.ts";
import { sampleJobs } from "../../testing/fixtures.ts";
import { slowInstaller, type SlowInstaller } from "../../testing/slow-installer.ts";
import { startedAsExtension } from "../extension.ts";
import { createServer, optionsFromEnv } from "../server.ts";

/**
 * The setup tool and Tukole's browser download, through the MCP server as an app calls it. The download is a
 * stand-in that runs until the test lets it finish (testing/slow-installer.ts): the real one takes about a minute,
 * and Claude's apps give up on a tool call at about 60 seconds, so setup must answer while it still runs.
 */

const NOW = new Date("2026-12-11T15:00:00Z");
const dirs: string[] = [];
const closers: (() => Promise<void>)[] = [];

after(async () => {
  for (const close of closers) await close();
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

interface Running {
  client: Client;
  browser: FormBrowser;
  store: Store;
  slow: SlowInstaller;
  logged: string[];
}

/** Tukole with its own folder, a recorded set of jobs, and the stand-in download. */
async function tukole(options: { extension?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<Running> {
  const dir = await mkdtemp(path.join(tmpdir(), "tukole-setup-"));
  dirs.push(dir);
  const slow = slowInstaller();
  const logged: string[] = [];
  const browser = new FormBrowser({ allowLocal: false, download: true, env: {}, installer: slow.installer, log: (line) => logged.push(line) });
  const data = sampleJobs(NOW);
  const made = await createServer({
    home: homePaths(path.join(dir, "Tukole")),
    env: options.env ?? {},
    findLive: offlineFinder(data, () => NOW),
    readPosting: offlinePostingReader(data),
    readLink: offlineLinkReader(data, false),
    browser,
    now: () => NOW,
    ...(options.extension === undefined ? {} : { extension: options.extension }),
  });
  const client = await connectClient(made);
  closers.push(async () => {
    await client.close();
    await made.close();
  });
  return { client, browser, store: made.store, slow, logged };
}

interface Setup {
  ready: string[];
  missing: string[];
  next_step: string;
  browser: string;
  web_search: string;
  next: string[];
}

/** Calls setup, and how long it took to answer. */
async function setup(client: Client, args: Record<string, unknown> = {}): Promise<{ body: Setup; ms: number }> {
  const started = Date.now();
  const result = await client.callTool({ name: "setup", arguments: args });
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  return { body: result.structuredContent as unknown as Setup, ms: Date.now() - started };
}

/** Calls a tool, for its error text. */
async function failing(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, true, `${name} should not have worked yet`);
  return (result.content as { text: string }[]).map((c) => c.text).join("\n");
}

test("setup with install_browser starts the download in the background and answers at once", { timeout: 15_000 }, async () => {
  const { client, slow, browser } = await tukole();
  const asked = await setup(client, { install_browser: true });
  assert.ok(asked.ms < 2000, `answered in ${asked.ms} ms, while the download still runs`);
  assert.equal(asked.body.next_step, "Getting Tukole's browser, about a minute. Ask me to check setup again in a minute.");
  assert.match(asked.body.browser, /^downloading in the background, started just now/);
  assert.ok(asked.body.missing.includes("Tukole's browser: downloading now. Only resume PDFs and application forms need it."), asked.body.missing.join("\n"));
  assert.match(asked.body.next[0]!, /downloading in the background.*call setup again later/);
  assert.equal(slow.calls(), 1);

  // A second ask while it runs joins it: no second download into the same folder.
  slow.say("|■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■                                              |  40% of 170.4 MiB");
  const again = await setup(client, { install_browser: true });
  assert.equal(again.body.next_step, "Tukole's browser is still downloading (40% done). Ask me to check setup again in a minute.");
  assert.equal(slow.calls(), 1);
  const looked = await setup(client);
  assert.equal(looked.body.next_step, again.body.next_step, "checking again without asking says the same");
  assert.equal(slow.calls(), 1);

  slow.finish();
  await browser.downloadSettled();
  const done = await setup(client);
  assert.equal(done.body.browser, "installed");
  assert.ok(done.body.ready.includes("Tukole's browser, for resume PDFs and application forms"));
  assert.ok(!done.body.missing.some((line) => line.startsWith("Tukole's browser")));
  assert.equal(slow.calls(), 1);
});

test("a tool that needs the browser while it downloads says so plainly, and starts no second download", { timeout: 15_000 }, async () => {
  const { client, slow, store, browser } = await tukole();
  await setup(client, { install_browser: true });
  slow.say("downloading Chromium: 62% of 180 MB");
  const job = store.upsertJob(
    { title: "Analyst", company: "Omicron Health", location: "Remote", remote: true, url: "https://jobs.example.com/omicron/1", applyUrl: "https://jobs.example.com/omicron/1", postedAt: null, payMin: null, payMax: null, payCurrency: null, yearsRequired: null, flags: [], source: { kind: "link" }, score: null, why: [] },
    NOW,
  ).id;
  assert.equal(await failing(client, "fill_application", { job_id: job }), "Tukole's browser is still downloading (62% done). Ask me again in a minute.");
  assert.equal(slow.calls(), 1);
  slow.finish();
  await browser.downloadSettled();
});

test("a failed download says what happened and offers to try again; trying again starts a new download", { timeout: 15_000 }, async () => {
  const { client, slow, browser, logged } = await tukole();
  await setup(client, { install_browser: true });
  slow.fail(new BrowserMissing("The download of Tukole's browser did not finish (the server answered 503). Check the internet connection and try again.", { cause: new Error("HTTP 503 from cdn") }));
  await browser.downloadSettled();

  const failed = await setup(client);
  assert.equal(failed.body.next_step, "Tukole's browser did not finish downloading: check the internet connection and ask me to try again, and in the meantime finding jobs works without it.");
  assert.equal(failed.body.browser, "The download of Tukole's browser did not finish (the server answered 503). Check the internet connection and try again.");
  assert.ok(failed.body.missing.includes("Tukole's browser: the last download did not finish. Only resume PDFs and application forms need it."));
  assert.match(failed.body.next[0]!, /Tell the user in one line, and try again once with setup and install_browser: true\./);
  assert.match(logged.join("\n"), /HTTP 503 from cdn/, "the details are in the server's log");

  const retried = await setup(client, { install_browser: true });
  assert.equal(retried.body.next_step, "Getting Tukole's browser, about a minute. Ask me to check setup again in a minute.");
  assert.equal(slow.calls(), 2);
  slow.finish();
  await browser.downloadSettled();
  assert.equal((await setup(client)).body.browser, "installed");
});

test("the web search line says where the optional keys go: the extension's settings, or the app's config", async () => {
  const extension = await setup((await tukole({ extension: true })).client);
  assert.match(extension.body.web_search, /^no key set \(optional: an Exa or Tavily key finds more jobs and the people behind them; add it in Claude's Settings > Extensions > Tukole\)$/);
  assert.doesNotMatch(extension.body.web_search, /env/);

  const config = await setup((await tukole({ extension: false })).client);
  assert.match(config.body.web_search, /^no key set \(optional: .*; set EXA_API_KEY or TAVILY_API_KEY in the env block of Tukole's entry in your app's MCP config\)$/);

  const keyed = await setup((await tukole({ extension: true, env: { EXA_API_KEY: "test-key" } })).client);
  assert.equal(keyed.body.web_search, "a key is set for Exa");
});

test("the Claude Desktop extension is known by a setting left empty or by Claude's extensions folder", async () => {
  // Claude passes a setting the user left empty as the manifest wrote it.
  assert.equal(startedAsExtension({ EXA_API_KEY: "${user_config.exa_api_key}", TAVILY_API_KEY: "${user_config.tavily_api_key}" }, "/x/dist/main.js"), true);
  assert.equal(startedAsExtension({ TAVILY_API_KEY: "${user_config.tavily_api_key}" }, ""), true);
  assert.equal(startedAsExtension({}, "/Users/t/Library/Application Support/Claude/Claude Extensions/local.mcpb.mathewisrich.tukole-mcp/dist/main.js"), true);
  assert.equal(startedAsExtension({}, "C:\\Users\\t\\AppData\\Roaming\\Claude\\Claude Extensions\\local.mcpb.mathewisrich.tukole-mcp\\dist\\main.js"), true);
  // npx, a global install, or a clone, with or without keys.
  assert.equal(startedAsExtension({}, "/Users/t/.npm/_npx/1a2b/node_modules/tukole-mcp/dist/main.js"), false);
  assert.equal(startedAsExtension({ EXA_API_KEY: "test-key" }, "/usr/local/lib/node_modules/tukole-mcp/dist/main.js"), false);

  // optionsFromEnv reads the sign before it takes the placeholders out.
  const dir = await mkdtemp(path.join(tmpdir(), "tukole-setup-env-"));
  dirs.push(dir);
  const options = await optionsFromEnv({ TUKOLE_HOME: path.join(dir, "Tukole"), EXA_API_KEY: "${user_config.exa_api_key}" });
  assert.equal(options.extension, true);
  assert.equal(options.env["EXA_API_KEY"], undefined, "an empty setting is not a key");
});
