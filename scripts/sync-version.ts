import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kitFiles } from "../src/cli/connect-kit.ts";

/**
 * Keeps one version everywhere. package.json holds it, and this script brings the rest in step:
 *
 * - server.json, for the MCP Registry.
 * - The pinned install snippets and one-click install links in README.md, and the example version in the bug
 *   report form. The README's playwright-core command follows the playwright-core version Tukole depends on.
 * - The connect kit in website/ and the Claude Code plugin in plugin/ and .claude-plugin/, the same files `npm run kit` writes.
 *
 * The installer (`tukole-mcp init`) and the Claude Desktop extension (`npm run bundle`) read the version from
 * package.json themselves, so nothing here changes for them.
 *
 * CHANGELOG.md must have notes for the version. Until the release is dated, a "## [Unreleased]" section with
 * notes in it is enough. With --release, as the release workflow runs it, the dated heading
 * "## [X.Y.Z] - YYYY-MM-DD" and its link line must be there.
 *
 * Run it after `npm version`. With --check it writes nothing and fails when something is out of step; CI runs it
 * that way.
 *
 *   npm run version:sync
 *   npm run version:check
 *   npm run version:check -- --release
 */

const root = new URL("..", import.meta.url);
const file = (name: string): string => fileURLToPath(new URL(name, root));
const release = process.argv.includes("--release");
const check = release || process.argv.includes("--check");

const pkg = JSON.parse(await readFile(file("package.json"), "utf8")) as { name: string; version: string; mcpName?: string; dependencies: Record<string, string> };
const { name, version } = pkg;
const playwright = pkg.dependencies["playwright-core"]!.replace(/^[\^~]/, "");
const pinned = `${name}@${version}`;
const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;
const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The config the one-click install links carry: `npx -y tukole-mcp@<version>`. */
const npxConfig = { command: "npx", args: ["-y", pinned] };
const cursorLink = `https://cursor.com/en/install-mcp?name=tukole&config=${encodeURIComponent(Buffer.from(JSON.stringify(npxConfig)).toString("base64"))}`;
const vscodeLink = `https://vscode.dev/redirect/mcp/install?name=tukole&config=${encodeURIComponent(JSON.stringify({ type: "stdio", ...npxConfig }))}`;
const insidersLink = `https://insiders.vscode.dev/redirect/mcp/install?name=tukole&config=${encodeURIComponent(JSON.stringify({ type: "stdio", ...npxConfig }))}&quality=insiders`;
const lmstudioLink = `https://lmstudio.ai/install-mcp?name=tukole&config=${encodeURIComponent(Buffer.from(JSON.stringify(npxConfig)).toString("base64"))}`;
const kiroLink = `https://kiro.dev/launch/mcp/add?name=tukole&config=${encodeURIComponent(JSON.stringify(npxConfig))}`;

const problems: string[] = [];
const changed: string[] = [];

/** Brings one file in step. A file that is not there yet counts as empty, so the kit can write a new one. */
async function update(fileName: string, change: (text: string) => string, stale = `${fileName} is not at ${version}.`): Promise<void> {
  const before = await readFile(file(fileName), "utf8").catch((err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? null : Promise.reject(err)));
  const after = change(before ?? "");
  if (after === before) return;
  if (check) problems.push(stale);
  else {
    await mkdir(path.dirname(file(fileName)), { recursive: true });
    await writeFile(file(fileName), after);
    changed.push(fileName);
  }
}

await update("server.json", (text) => {
  const server = JSON.parse(text) as { name: string; version: string; packages?: { identifier: string; version?: string }[] };
  if (pkg.mcpName !== server.name) problems.push(`package.json mcpName (${String(pkg.mcpName)}) must equal server.json name (${server.name}).`);
  server.version = version;
  for (const p of server.packages ?? []) if (p.identifier === name) p.version = version;
  return `${JSON.stringify(server, null, 2)}\n`;
});

await update("README.md", (text) =>
  text
    .replace(/https:\/\/cursor\.com\/en\/install-mcp\?name=tukole&config=[A-Za-z0-9%+/=]+/g, cursorLink)
    .replace(/https:\/\/vscode\.dev\/redirect\/mcp\/install\?name=tukole&config=[A-Za-z0-9%._~-]+/g, vscodeLink)
    .replace(/https:\/\/insiders\.vscode\.dev\/redirect\/mcp\/install\?name=tukole&config=[A-Za-z0-9%._~-]+&quality=insiders/g, insidersLink)
    .replace(/https:\/\/lmstudio\.ai\/install-mcp\?name=tukole&config=[A-Za-z0-9%+/=]+/g, lmstudioLink)
    .replace(/https:\/\/kiro\.dev\/launch\/mcp\/add\?name=tukole&config=[A-Za-z0-9%._~-]+/g, kiroLink)
    .replace(new RegExp(`(goose-docs\\.ai/extension\\?cmd=npx&arg=-y&arg=)${literal(name)}%40${SEMVER}`, "g"), `$1${name}%40${version}`)
    .replace(new RegExp(`releases/download/v${SEMVER}/Tukole-${SEMVER}\\.mcpb`, "g"), `releases/download/v${version}/Tukole-${version}.mcpb`)
    .replace(new RegExp(`${name}@${SEMVER}`, "g"), pinned)
    .replace(new RegExp(`playwright-core@${SEMVER}`, "g"), `playwright-core@${playwright}`),
);

await update(".github/ISSUE_TEMPLATE/bug_report.yml", (text) => text.replace(new RegExp(`${name}@${SEMVER}`, "g"), pinned));

for (const [kitFile, text] of Object.entries(kitFiles(version))) await update(kitFile, () => text, `${kitFile} is out of date.`);

const lock = JSON.parse(await readFile(file("package-lock.json"), "utf8")) as { version?: string; packages?: Record<string, { version?: string }> };
if (lock.version !== version || lock.packages?.[""]?.version !== version) problems.push(`package-lock.json is not at ${version}: run npm install.`);

problems.push(...changelogProblems(await readFile(file("CHANGELOG.md"), "utf8")));

/** What CHANGELOG.md lacks for this version, if anything. */
function changelogProblems(changelog: string): string[] {
  const heading = new RegExp(`^## \\[${literal(version)}\\](?: - (\\d{4}-\\d{2}-\\d{2}))?[ \\t]*$`, "m").exec(changelog);
  const link = new RegExp(`^\\[${literal(version)}\\]: https://\\S+$`, "m").test(changelog);
  if (release) {
    const missing: string[] = [];
    if (!heading?.[1]) missing.push(`CHANGELOG.md has no dated "## [${version}] - YYYY-MM-DD" section. Rename "## [Unreleased]" to it, with the release date.`);
    if (!link) missing.push(`CHANGELOG.md has no "[${version}]: https://github.com/.../releases/tag/v${version}" link line at the bottom.`);
    return missing;
  }
  if (heading) return [];
  // Not dated yet: the notes wait under "## [Unreleased]" until the release.
  const unreleased = /^## \[Unreleased\][ \t]*\n([\s\S]*?)(?=^## \[|(?![\s\S]))/m.exec(changelog);
  if (unreleased && /^- \S/m.test(unreleased[1]!)) return [];
  return [`CHANGELOG.md has no notes for ${version}: add them under "## [Unreleased]", or in a "## [${version}]" section.`];
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  if (check) console.error(release ? "Fix these before tagging the release." : "Run `npm run version:sync`, then commit the result.");
  process.exit(1);
}
console.log(check ? `Everything is at ${version}.` : changed.length > 0 ? `Set ${version} in ${changed.join(", ")}.` : `Everything was already at ${version}.`);
