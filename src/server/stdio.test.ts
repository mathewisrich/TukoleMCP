import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client as ClientV1 } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport as StdioClientTransportV1 } from "@modelcontextprotocol/sdk/client/stdio.js";
import { MODERN_REVISION } from "../testing/client.ts";
import { SAMPLE_FACTS, sampleJobs } from "../testing/fixtures.ts";

/**
 * The server as Claude Desktop, Claude Code or Cursor starts it: `node main.ts` over standard input and output,
 * with nothing else running. Each session has its own temporary TUKOLE_HOME, and jobs come from a recorded file
 * (TUKOLE_OFFLINE_JOBS), so nothing here touches the network.
 *
 * The same session runs with a client on the current MCP SDK, which speaks the 2026-07-28 revision, and with one on
 * the 1.x SDK, which opens with the 2025 handshake as most apps still do. Raw sessions on older revisions check that
 * standard output carries nothing but the protocol.
 */
const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));
let dir: string;
let jobs: string;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-stdio-local-"));
  jobs = path.join(dir, "jobs.json");
  await writeFile(jobs, JSON.stringify(sampleJobs(new Date())));
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** What an app gives the server: a folder of its own, the recorded jobs, and no browser. */
const envFor = (home: string): Record<string, string> => ({
  TUKOLE_HOME: home,
  TUKOLE_OFFLINE_JOBS: jobs,
  TUKOLE_CHROMIUM: path.join(dir, "no-chromium"),
  TUKOLE_NO_BROWSER_DOWNLOAD: "1",
});

interface Called {
  ok: boolean;
  text: string;
  structured: unknown;
}

/** One connected client, whichever SDK it is built on. */
interface Session {
  instructions: string | undefined;
  listTools: () => Promise<{ name: string }[]>;
  call: (name: string, args?: Record<string, unknown>, onProgress?: (message: string) => void) => Promise<Called>;
  close: () => Promise<void>;
}

const called = (result: object): Called => {
  const { isError, content, structuredContent } = result as { isError?: boolean; content: { text: string }[]; structuredContent?: unknown };
  return { ok: isError !== true, text: content.map((c) => c.text).join("\n"), structured: structuredContent };
};

async function connectV2(env: Record<string, string>): Promise<Session> {
  const client = new Client({ name: "stdio-sdk-2", version: "1" }, { versionNegotiation: { mode: { pin: MODERN_REVISION } } });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [MAIN], env, stderr: "pipe" }));
  assert.equal(client.getProtocolEra(), "modern");
  assert.equal(client.getNegotiatedProtocolVersion(), MODERN_REVISION);
  return {
    instructions: client.getInstructions(),
    listTools: async () => (await client.listTools()).tools,
    call: async (name, args = {}, onProgress) => called(await client.callTool({ name, arguments: args }, onProgress ? { onprogress: (p) => onProgress(p.message ?? "") } : {})),
    close: () => client.close(),
  };
}

async function connectV1(env: Record<string, string>): Promise<Session> {
  const client = new ClientV1({ name: "stdio-sdk-1", version: "1" });
  await client.connect(new StdioClientTransportV1({ command: process.execPath, args: [MAIN], env, stderr: "pipe" }));
  return {
    instructions: client.getInstructions(),
    listTools: async () => (await client.listTools()).tools,
    call: async (name, args = {}, onProgress) => called(await client.callTool({ name, arguments: args }, undefined, onProgress ? { onprogress: (p) => onProgress(p.message ?? "") } : {})),
    close: () => client.close(),
  };
}

const CLIENTS = [
  { who: "a client on the 2026-07-28 revision (MCP SDK 2)", folder: "sdk-2", connect: connectV2 },
  { who: "a client that opens with the 2025 handshake (MCP SDK 1)", folder: "sdk-1", connect: connectV1 },
];

for (const { who, folder, connect } of CLIENTS) {
  test(`over stdio, ${who}: the folder made on first use, jobs found with progress, and the facts file read on each call`, async () => {
    const home = path.join(dir, folder, "Tukole");
    const session = await connect(envFor(home));
    try {
      // Listing the tools first lets the client check each structured result against its tool's output schema.
      const tools = await session.listTools();
      assert.equal(tools.length, 20);
      assert.ok(tools.some((t) => t.name === "submit_application"));
      assert.match(session.instructions ?? "", /nothing running in the background/);

      const setup = await session.call("setup");
      assert.ok(setup.ok, setup.text);
      assert.ok(existsSync(path.join(home, "facts.md")));
      assert.ok(existsSync(path.join(home, "tukole.db")));
      assert.match(JSON.parse(setup.text)["browser"], /no browser there/);

      const progress: string[] = [];
      const found = await session.call("find_jobs", { query: "engineer", exclude_citizen_only_and_no_sponsorship: true }, (message) => progress.push(message));
      assert.ok(found.ok, found.text);
      assert.deepEqual(found.structured, JSON.parse(found.text));
      const listed = (found.structured as { jobs: { id: number; company: string }[] }).jobs;
      assert.ok(listed.length >= 2);
      assert.ok(listed.every((j) => j.company !== "Epsilon Pay"));
      assert.deepEqual(progress, ["reading company job boards"]);

      await writeFile(path.join(home, "facts.md"), SAMPLE_FACTS);
      const facts = await session.call("get_profile_facts");
      assert.match(facts.text, /Test Candidate/);
      assert.doesNotMatch(facts.text, /SENTINEL/);

      // A refusal is a result the model reads, with what to do next, never a protocol error.
      const missing = await session.call("get_job", { job_id: 999 });
      assert.equal(missing.ok, false);
      assert.match(missing.text, /There is no job 999 .* find_jobs gives job ids/);
    } finally {
      await session.close();
    }
  });
}

/** A session in raw JSON-RPC over the server's standard input and output, keeping every line it writes there. */
function rawSession(home: string) {
  const child = spawn(process.execPath, [MAIN], { env: envFor(home), stdio: ["pipe", "pipe", "ignore"] });
  const lines: string[] = [];
  const notifications: { method: string; params: Record<string, unknown> }[] = [];
  const waiting = new Map<number, (message: Record<string, any>) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    lines.push(line);
    let message: Record<string, any>;
    try {
      message = JSON.parse(line) as Record<string, any>;
    } catch {
      return;
    }
    if (typeof message["id"] === "number" && waiting.has(message["id"])) waiting.get(message["id"])!(message);
    else if (typeof message["method"] === "string") notifications.push(message as { method: string; params: Record<string, unknown> });
  });
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  const send = (message: Record<string, unknown>): void => void child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  let next = 0;
  return {
    lines,
    notifications,
    request: (method: string, params: Record<string, unknown>): Promise<Record<string, any>> =>
      new Promise((resolve) => {
        const id = ++next;
        waiting.set(id, resolve);
        send({ id, method, params });
      }),
    notify: (method: string): void => send({ method }),
    /** Closes the server's standard input, as an app that quits does, and waits for the process to end. */
    end: (): Promise<number | null> => {
      child.stdin.end();
      return exited;
    },
    /** Stops the server if a failed check left it running, so the test run can end. */
    stop: (): void => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}

for (const revision of ["2025-06-18", "2024-11-05"]) {
  test(`over stdio, a client on revision ${revision} is served, standard output carries only the protocol, and the server ends with the pipe`, async () => {
    const session = rawSession(path.join(dir, `raw-${revision}`, "Tukole"));
    try {
      const opened = await session.request("initialize", { protocolVersion: revision, capabilities: {}, clientInfo: { name: "older-app", version: "1" } });
      assert.equal(opened["result"]["protocolVersion"], revision);
      assert.equal(opened["result"]["serverInfo"]["name"], "tukole");
      assert.match(opened["result"]["instructions"], /nothing running in the background/);
      session.notify("notifications/initialized");

      const listed = await session.request("tools/list", {});
      assert.equal(listed["result"]["tools"].length, 20);
      const found = await session.request("tools/call", { name: "find_jobs", arguments: { query: "engineer" }, _meta: { progressToken: "find" } });
      assert.notEqual(found["result"]["isError"], true);
      assert.ok(found["result"]["structuredContent"]["jobs"].length >= 2);
      assert.ok(session.notifications.some((n) => n.method === "notifications/progress" && n.params["progressToken"] === "find" && n.params["message"] === "reading company job boards"));
      const refused = await session.request("tools/call", { name: "get_job", arguments: { job_id: 999 } });
      assert.equal(refused["result"]["isError"], true);
      assert.match(refused["result"]["content"][0]["text"], /find_jobs gives job ids/);

      assert.equal(await session.end(), 0);
      assert.ok(session.lines.length >= 5);
      for (const line of session.lines) assert.equal((JSON.parse(line) as { jsonrpc?: string }).jsonrpc, "2.0", line);
    } finally {
      session.stop();
    }
  });
}
