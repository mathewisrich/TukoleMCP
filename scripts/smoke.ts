import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { sampleJobs } from "../src/testing/fixtures.ts";

/**
 * An end-to-end check: starts the built server (dist/main.js) over standard input and output, the way an MCP
 * client does, and calls its tools. It prints counts, field names and plain-word flags only.
 *
 * It runs in a fresh temporary folder, so the user's own Tukole folder is never touched, and it never downloads
 * the browser. By default find_jobs reads the live job boards; with --offline it reads a recorded set of jobs and
 * nothing goes over the network. With --src it starts src/main.ts instead of the build.
 *
 * Nothing is sent anywhere: the tools that write are called only for a job id that does not exist, so each is
 * refused before it does anything.
 *
 *   npm run build && npm run smoke              live job boards
 *   npm run smoke -- --offline --src            no network, no build needed
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const entry = process.argv.includes("--src") ? path.join(root, "src", "main.ts") : path.join(root, "dist", "main.js");
const offline = process.argv.includes("--offline");
const NO_SUCH_JOB = 999_999_999;
const outcome: Record<string, string> = {};

if (!existsSync(entry)) {
  console.error(`${entry} is not there. Run npm run build first, or pass --src.`);
  process.exit(1);
}

const tally = (values: string[]): string => {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].map(([v, n]) => `${v} x${n}`).join("; ") || "none";
};

const dir = await mkdtemp(path.join(tmpdir(), "tukole-smoke-"));
const env: Record<string, string> = { TUKOLE_HOME: path.join(dir, "Tukole"), TUKOLE_NO_BROWSER_DOWNLOAD: "1" };
if (process.env["PATH"]) env["PATH"] = process.env["PATH"];
if (offline) {
  env["TUKOLE_OFFLINE_JOBS"] = path.join(dir, "jobs.json");
  await writeFile(env["TUKOLE_OFFLINE_JOBS"], JSON.stringify(sampleJobs(new Date())));
}
// A search key reaches the server only through its env, as it would from a client's config. It is never printed.
for (const key of ["EXA_API_KEY", "TAVILY_API_KEY", "TUKOLE_CHROMIUM"]) if (process.env[key]) env[key] = process.env[key]!;

const client = new Client({ name: "tukole-smoke", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [entry], env, stderr: "inherit" }));

async function call(name: string, args: Record<string, unknown>): Promise<{ error: string | null; body: Record<string, unknown> | null }> {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[]).map((c) => c.text).join("\n");
  if (result.isError) return { error: text, body: null };
  return { error: null, body: JSON.parse(text) as Record<string, unknown> };
}

try {
  const version = client.getServerVersion();
  console.log(`server: ${version?.name} ${version?.version} (${path.relative(root, entry)})`);
  const { tools } = await client.listTools();
  console.log(`tools (${tools.length}):`);
  for (const t of tools) {
    const kind = t.annotations?.destructiveHint ? "destructive (the client asks first)" : t.annotations?.readOnlyHint ? "reads only" : "writes to the user's folder";
    console.log(`  ${t.name.padEnd(22)} ${kind}`);
  }

  const setup = await call("setup", {});
  outcome["setup"] = setup.error ? `error: ${setup.error}` : "ok";
  console.log(`setup: browser: ${String(setup.body?.["browser"]).slice(0, 100)}; web search: ${String(setup.body?.["web_search"]).slice(0, 60)}`);

  let firstJob: number | null = null;
  for (const args of [
    { query: "machine learning engineer", remote: true, posted_within_days: 14, limit: 10 },
    { query: "backend engineer", exclude_citizen_only_and_no_sponsorship: true, limit: 10 },
  ]) {
    const started = Date.now();
    const { error, body } = await call("find_jobs", args);
    console.log(`find_jobs ${JSON.stringify(args)} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    if (error) {
      console.log(`  error: ${error}`);
      outcome["find_jobs"] = "error";
      continue;
    }
    outcome["find_jobs"] ??= "ok";
    const jobs = body!["jobs"] as Record<string, unknown>[];
    firstJob ??= (jobs[0]?.["id"] as number | undefined) ?? null;
    console.log(`  jobs ${jobs.length}; companies ${new Set(jobs.map((j) => String(j["company"]))).size}; remote ${jobs.filter((j) => j["remote"] === true).length}`);
    console.log(`  posting_says: ${tally(jobs.flatMap((j) => (j["posting_says"] as string[] | undefined) ?? []))}`);
  }

  if (firstJob !== null) {
    const job = await call("get_job", { job_id: firstJob });
    outcome["get_job"] = job.error ? "error" : "ok";
    console.log(job.error ? `get_job: error: ${job.error}` : `get_job: posting text ${String((job.body!["posting"] as { text: string }).text.length)} chars`);
    const asked = await call("ask_about_job", { job_id: firstJob, question: "Is it remote, what does it pay, and does it sponsor visas?" });
    outcome["ask_about_job"] = asked.error ? "error" : "ok";
    console.log(asked.error ? `ask_about_job: ${asked.error}` : `ask_about_job: ${(asked.body!["quotes"] as unknown[]).length} quotes`);
  }

  const facts = await call("get_profile_facts", {});
  outcome["get_profile_facts"] = facts.error ? "error" : "ok";
  const tracker = await call("list_applications", {});
  outcome["list_applications"] = tracker.error ? "error" : `ok (${String(tracker.body!["total"])})`;
  for (const [name, args] of [
    ["fill_application", { job_id: NO_SUCH_JOB }],
    ["submit_application", { job_ids: [NO_SUCH_JOB], users_latest_message: "submit" }],
    ["render_resume_pdf", { job_id: NO_SUCH_JOB, bullets: [] }],
    ["record_application", { job_id: NO_SUCH_JOB }],
  ] as const) {
    const { error } = await call(name, args);
    outcome[name] = error && /no job/i.test(error) ? "refused for a missing job, as it should be" : error ? `error: ${error}` : "ANSWERED for a job that does not exist";
    console.log(`${name}: ${outcome[name]}`);
  }
} finally {
  await client.close();
  await rm(dir, { recursive: true, force: true });
}
console.log(`\nsummary: ${Object.entries(outcome).map(([k, v]) => `${k} ${v}`).join("; ")}`);
process.exit(Object.values(outcome).some((v) => v.startsWith("error") || v.startsWith("ANSWERED")) ? 1 : 0);
