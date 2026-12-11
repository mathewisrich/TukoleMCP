import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { TOOLS } from "../src/server/tools.ts";
import { sampleJobs } from "../src/testing/fixtures.ts";

/**
 * Checks the package as people will install it, before it is published:
 *
 * 1. packs it with npm (or takes a tarball that is already packed),
 * 2. fails if the tarball holds anything but dist/, data/, README.md, LICENSE and package.json,
 * 3. installs it into an empty folder, the way `npx` would,
 * 4. starts its `tukole-mcp` command over stdio, lists the tools, and calls setup and find_jobs.
 *
 * find_jobs reads a recorded set of jobs, so the only network use is npm installing the dependencies.
 *
 *   npm run verify:pack                         pack this checkout, then check it
 *   npm run verify:pack -- tukole-mcp-1.2.3.tgz  check a tarball that is already packed
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const work = await mkdtemp(path.join(tmpdir(), "tukole-verify-"));

/** What may be in the tarball. Anything else (src/, tests, fixtures, a stray .env) fails the check. */
const ALLOWED = [/^package\/package\.json$/, /^package\/README\.md$/, /^package\/LICENSE$/, /^package\/data\/.+/, /^package\/dist\/.+\.(js|d\.ts)$/];
const NOT_ALLOWED = [/\.test\.(js|d\.ts)$/, /^package\/dist\/testing\//, /\/fixtures\//];

/** A check that did not pass. Its message is printed as it is. */
class Failure extends Error {}

function fail(message: string): never {
  throw new Failure(message);
}

async function tarball(): Promise<string> {
  const given = process.argv[2];
  if (given) return path.resolve(given);
  execFileSync(npm, ["run", "build"], { cwd: root, stdio: "inherit" });
  // The build ran just above, so npm's own prepack build is skipped.
  const packed = JSON.parse(execFileSync(npm, ["pack", "--json", "--ignore-scripts", "--pack-destination", work], { cwd: root, encoding: "utf8" })) as { filename: string }[];
  return path.join(work, packed[0]!.filename);
}

try {
  const tgz = await tarball();
  if (!existsSync(tgz)) fail(`${tgz} is not there.`);

  const entries = execFileSync("tar", ["-tzf", tgz], { encoding: "utf8" }).split("\n").filter(Boolean);
  const stray = entries.filter((entry) => !entry.endsWith("/") && (!ALLOWED.some((re) => re.test(entry)) || NOT_ALLOWED.some((re) => re.test(entry))));
  if (stray.length > 0) fail(`the tarball holds files it should not:\n  ${stray.join("\n  ")}`);
  if (!entries.includes("package/dist/main.js")) fail("the tarball has no dist/main.js.");
  console.log(`tarball: ${path.basename(tgz)}, ${entries.length} files, all expected`);

  const app = path.join(work, "app");
  await mkdir(app);
  await writeFile(path.join(app, "package.json"), JSON.stringify({ name: "verify", private: true }));
  execFileSync(npm, ["install", "--no-audit", "--no-fund", "--loglevel=error", tgz], { cwd: app, stdio: "inherit" });

  const bin = path.join(app, "node_modules", ".bin", process.platform === "win32" ? "tukole-mcp.cmd" : "tukole-mcp");
  if (!existsSync(bin)) fail("npm did not install a tukole-mcp command.");
  const shebang = (await readFile(path.join(app, "node_modules", "tukole-mcp", "dist", "main.js"), "utf8")).split("\n")[0];
  if (shebang !== "#!/usr/bin/env node") fail(`dist/main.js starts with "${shebang}", not "#!/usr/bin/env node".`);

  const jobs = path.join(work, "jobs.json");
  await writeFile(jobs, JSON.stringify(sampleJobs(new Date())));
  const env: Record<string, string> = {
    TUKOLE_HOME: path.join(work, "Tukole"),
    TUKOLE_OFFLINE_JOBS: jobs,
    TUKOLE_CHROMIUM: path.join(work, "no-chromium"),
    TUKOLE_NO_BROWSER_DOWNLOAD: "1",
  };
  if (process.env["PATH"]) env["PATH"] = process.env["PATH"];

  const client = new Client({ name: "tukole-verify-pack", version: "1" });
  await client.connect(new StdioClientTransport({ command: bin, args: [], env, cwd: app, stderr: "ignore" }));
  try {
    const server = client.getServerVersion();
    const expected = (JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string }).version;
    if (server?.version !== expected) fail(`the installed server says version ${String(server?.version)}, package.json says ${expected}.`);

    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    const want = TOOLS.map((t) => t.name).sort();
    if (names.join() !== want.join()) fail(`the installed server lists ${names.join(", ")}; the source has ${want.join(", ")}.`);
    console.log(`server: ${server.name} ${server.version}, ${tools.length} tools`);

    const setup = await client.callTool({ name: "setup", arguments: {} });
    if (setup.isError || !existsSync(path.join(env["TUKOLE_HOME"]!, "facts.md"))) fail("setup did not make the Tukole folder.");
    const found = await client.callTool({ name: "find_jobs", arguments: { query: "engineer" } });
    const text = (found.content as { text: string }[]).map((c) => c.text).join("\n");
    if (found.isError) fail(`find_jobs failed: ${text}`);
    const count = (JSON.parse(text) as { jobs: unknown[] }).jobs.length;
    if (count === 0) fail("find_jobs found no jobs in the recorded set.");
    console.log(`setup: ok; find_jobs: ${count} jobs from the recorded set`);
  } finally {
    await client.close();
  }
  console.log("verify-pack: the package installs and runs.");
} catch (err) {
  if (!(err instanceof Failure)) throw err;
  console.error(`verify-pack: ${err.message}`);
  process.exitCode = 1;
} finally {
  await rm(work, { recursive: true, force: true });
}
