import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SAMPLE_FACTS, sampleJobs } from "../testing/fixtures.ts";

/**
 * The server as Claude Desktop, Claude Code or Cursor starts it: `node main.ts` over standard input and output,
 * with nothing else running. Its folder is a temporary TUKOLE_HOME; its jobs come from a recorded file
 * (TUKOLE_OFFLINE_JOBS), so nothing here touches the network.
 */
let dir: string;
let client: Client;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-stdio-local-"));
  const jobs = path.join(dir, "jobs.json");
  await writeFile(jobs, JSON.stringify(sampleJobs(new Date())));
  client = new Client({ name: "stdio-local-test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../main.ts", import.meta.url))],
      env: {
        TUKOLE_HOME: path.join(dir, "Tukole"),
        TUKOLE_OFFLINE_JOBS: jobs,
        TUKOLE_CHROMIUM: path.join(dir, "no-chromium"),
        TUKOLE_NO_BROWSER_DOWNLOAD: "1",
      },
      stderr: "pipe",
    }),
  );
});

after(async () => {
  await client?.close();
  await rm(dir, { recursive: true, force: true });
});

const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; text: string }> => {
  const result = await client.callTool({ name, arguments: args });
  return { ok: result.isError !== true, text: (result.content as { text: string }[]).map((c) => c.text).join("\n") };
};

test("over stdio: nothing else running, the folder made on first use", async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 19);
  assert.ok(tools.some((t) => t.name === "submit_application"));
  assert.match(client.getInstructions() ?? "", /nothing running in the background/);
  const setup = await call("setup");
  assert.ok(setup.ok, setup.text);
  assert.ok(existsSync(path.join(dir, "Tukole", "facts.md")));
  assert.ok(existsSync(path.join(dir, "Tukole", "tukole.db")));
  assert.match(JSON.parse(setup.text)["browser"], /no browser there/);
});

test("over stdio: jobs found, kept with ids, and the facts file read on each call", async () => {
  const found = await call("find_jobs", { query: "engineer", exclude_citizen_only_and_no_sponsorship: true });
  assert.ok(found.ok, found.text);
  const jobs = JSON.parse(found.text)["jobs"] as { id: number; company: string }[];
  assert.ok(jobs.length >= 2);
  assert.ok(jobs.every((j) => j.company !== "Epsilon Pay"));
  await writeFile(path.join(dir, "Tukole", "facts.md"), SAMPLE_FACTS);
  const facts = await call("get_profile_facts");
  assert.match(facts.text, /Test Candidate/);
  assert.doesNotMatch(facts.text, /SENTINEL/);
});
