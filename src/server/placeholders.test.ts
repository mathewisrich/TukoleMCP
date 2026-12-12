import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { connectClient } from "../testing/client.ts";
import { sampleJobs } from "../testing/fixtures.ts";
import { createServer, optionsFromEnv, withoutPlaceholders } from "./server.ts";

/**
 * Claude Desktop starts a Tukole extension with the settings the user filled in. A setting left empty reaches Tukole
 * as its unfilled placeholder, such as ${user_config.exa_api_key}, and must count as not set.
 */

let dir: string;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-placeholders-"));
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("a placeholder value counts as not set; every other value stays", () => {
  const env = withoutPlaceholders({
    EXA_API_KEY: "${user_config.exa_api_key}",
    TUKOLE_HOME: "${DOCUMENTS}/Tukole",
    TAVILY_API_KEY: "tvly-test",
    PATH: "/usr/bin",
    EMPTY: "",
  });
  assert.deepEqual(env, { TAVILY_API_KEY: "tvly-test", PATH: "/usr/bin", EMPTY: "" });
});

test("an unfilled folder setting means the usual folder, and unfilled keys mean no web search", async () => {
  const options = await optionsFromEnv({
    TUKOLE_HOME: "${user_config.tukole_home}",
    EXA_API_KEY: "${user_config.exa_api_key}",
    TAVILY_API_KEY: "${user_config.tavily_api_key}",
  });
  assert.equal(options.home.dir, path.join(homedir(), "Documents", "Tukole"));
  assert.equal(options.env["EXA_API_KEY"], undefined);
  assert.equal(options.people?.webSearch, null);

  const filled = await optionsFromEnv({ TUKOLE_HOME: path.join(dir, "Chosen"), EXA_API_KEY: "exa-test" });
  assert.equal(filled.home.dir, path.join(dir, "Chosen"));
  assert.notEqual(filled.people?.webSearch, null);
});

test("setup does not take a placeholder for a search key", async () => {
  const jobs = path.join(dir, "jobs.json");
  await writeFile(jobs, JSON.stringify(sampleJobs(new Date())));
  const tukole = await createServer(
    await optionsFromEnv({
      TUKOLE_HOME: path.join(dir, "Tukole"),
      TUKOLE_OFFLINE_JOBS: jobs,
      TUKOLE_CHROMIUM: path.join(dir, "no-chromium"),
      TUKOLE_NO_BROWSER_DOWNLOAD: "1",
      EXA_API_KEY: "${user_config.exa_api_key}",
      TAVILY_API_KEY: "${user_config.tavily_api_key}",
    }),
  );
  const client = await connectClient(tukole);
  try {
    const result = await client.callTool({ name: "setup", arguments: {} });
    const { web_search } = result.structuredContent as { web_search: string };
    assert.match(web_search, /^no key set/);
  } finally {
    await client.close();
    await tukole.close();
  }
});
