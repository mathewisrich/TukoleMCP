import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { DATA } from "../../data.ts";
import { SEARCHED } from "./boards.ts";
import { ashbyWithPlace, greenhouseWithText, liveDeps, webSearchFrom } from "./deps.ts";

/* The readers live search adds, against small recorded answers. fetch is replaced, so nothing leaves the machine. */

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name: string): string => readFileSync(path.join(here, "fixtures", name), "utf8");
const realFetch = globalThis.fetch;
const asked: { url: string; agent: string | null }[] = [];

function serve(body: string, status = 200): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    asked.push({ url: String(input), agent: headers.get("user-agent") });
    return new Response(body, { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  asked.length = 0;
});

test("a Greenhouse board comes with every posting's text in one request", async () => {
  serve(fixture("greenhouse-content.json"));
  const board = await greenhouseWithText("brex", AbortSignal.timeout(5_000));
  assert.equal(asked.length, 1);
  assert.match(asked[0]!.url, /boards-api\.greenhouse\.io\/v1\/boards\/brex\/jobs\?content=true$/);
  assert.equal(asked[0]!.agent, "TukoleMCP (open source job search)");
  assert.equal(board?.companyName, "Brex");
  assert.equal(board?.jobs.length, 2);
  const first = board!.jobs[0]!;
  assert.equal(first.externalId, "7704415002");
  assert.ok(first.description && first.description.length > 50);
  assert.doesNotMatch(first.description!, /<|&lt;/);
  assert.ok(first.postedAt instanceof Date);
  assert.equal(first.department, "Sales");
});

test("an Ashby job is remote by its workplace type: a hybrid job marked isRemote is not", async () => {
  serve(fixture("ashby-board.json"));
  const board = await ashbyWithPlace("openai", AbortSignal.timeout(5_000));
  const [hybrid, remote] = board!.jobs;
  assert.equal(hybrid!.remote, false, `${hybrid!.title} in ${hybrid!.location}`);
  assert.equal(remote!.remote, true, `${remote!.title} in ${remote!.location}`);
  assert.ok(board!.jobs.every((j) => j.description && j.url.startsWith("https://jobs.ashbyhq.com/")));
});

test("a board that is not there is null, not an error", async () => {
  serve("{}", 404);
  assert.equal(await greenhouseWithText("nobody", AbortSignal.timeout(5_000)), null);
  assert.equal(await ashbyWithPlace("nobody", AbortSignal.timeout(5_000)), null);
});

test("the job systems searched rather than read in full are asked for the request's words", async () => {
  assert.deepEqual([...SEARCHED].sort(), ["avature", "eightfold", "workday"]);
  serve("{}", 404);
  const deps = liveDeps({ boardsDir: DATA.boardsDir, companiesFile: DATA.companiesFile, keys: null });
  const signal = AbortSignal.timeout(5_000);
  await deps.readBoard("eightfold", "nvidia/nvidia.com", signal, { words: "security engineer" });
  await deps.readBoard("avature", "bloomberg/careers", signal, { words: "security engineer" });
  assert.deepEqual(asked.map((a) => a.url), [
    "https://nvidia.eightfold.ai/api/pcsx/search?domain=nvidia.com&start=0&query=security%20engineer",
    "https://bloomberg.avature.net/careers/SearchJobs/?search=security%20engineer&jobOffset=0",
  ]);
});

test("web search only with a key: from the caller, or from the environment", () => {
  assert.equal(webSearchFrom(null, { EXA_API_KEY: "dummy" }), null);
  assert.equal(webSearchFrom(undefined, {}), null);
  assert.equal(webSearchFrom({ exa: "   ", tavily: "" }, {}), null);
  assert.equal(typeof webSearchFrom(undefined, { EXA_API_KEY: "dummy" }), "function");
  assert.equal(typeof webSearchFrom({ tavily: "dummy" }, {}), "function");
});

test("the shipped list of boards is found, and no cache is kept unless a folder is given", () => {
  const deps = liveDeps({ boardsDir: DATA.boardsDir, companiesFile: DATA.companiesFile, keys: null });
  assert.ok(existsSync(deps.boardsDir));
  assert.ok(existsSync(deps.companiesFile));
  assert.equal(deps.cacheDir, null);
  assert.equal(deps.webSearch, null);
  assert.ok(deps.listings.length > 0);
});
