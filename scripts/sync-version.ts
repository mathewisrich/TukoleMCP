import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/**
 * Keeps one version everywhere. package.json holds it; server.json (for the MCP Registry) and the pinned install
 * snippets and one-click install links in README.md follow it, and CHANGELOG.md must have a section for it. The
 * README's playwright-core command follows the playwright-core version Tukole depends on.
 *
 * Run it after `npm version`. With --check it writes nothing and fails when something is out of step. CI and the
 * release workflow run it that way.
 *
 *   npm run version:sync
 *   npm run version:check
 */

const root = new URL("..", import.meta.url);
const file = (name: string): string => fileURLToPath(new URL(name, root));
const check = process.argv.includes("--check");

const pkg = JSON.parse(await readFile(file("package.json"), "utf8")) as { name: string; version: string; mcpName?: string; dependencies: Record<string, string> };
const { name, version } = pkg;
const playwright = pkg.dependencies["playwright-core"]!.replace(/^[\^~]/, "");
const pinned = `${name}@${version}`;
const SEMVER = String.raw`\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?`;

/** The config the one-click install links carry: `npx -y tukole-mcp@<version>`. */
const npxConfig = { command: "npx", args: ["-y", pinned] };
const cursorLink = `https://cursor.com/en/install-mcp?name=tukole&config=${encodeURIComponent(Buffer.from(JSON.stringify(npxConfig)).toString("base64"))}`;
const vscodeLink = `https://vscode.dev/redirect/mcp/install?name=tukole&config=${encodeURIComponent(JSON.stringify({ type: "stdio", ...npxConfig }))}`;

const problems: string[] = [];
const changed: string[] = [];

async function update(fileName: string, change: (text: string) => string): Promise<void> {
  const before = await readFile(file(fileName), "utf8");
  const after = change(before);
  if (after === before) return;
  if (check) problems.push(`${fileName} is not at ${version}.`);
  else {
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
    .replace(new RegExp(`${name}@${SEMVER}`, "g"), pinned)
    .replace(new RegExp(`playwright-core@${SEMVER}`, "g"), `playwright-core@${playwright}`),
);

const lock = JSON.parse(await readFile(file("package-lock.json"), "utf8")) as { version?: string; packages?: Record<string, { version?: string }> };
if (lock.version !== version || lock.packages?.[""]?.version !== version) problems.push(`package-lock.json is not at ${version}: run npm install.`);

const changelog = await readFile(file("CHANGELOG.md"), "utf8");
if (!changelog.includes(`## [${version}]`)) problems.push(`CHANGELOG.md has no "## [${version}]" section.`);

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  if (check) console.error("Run `npm run version:sync`, then commit the result.");
  process.exit(1);
}
console.log(check ? `Everything is at ${version}.` : changed.length > 0 ? `Set ${version} in ${changed.join(" and ")}.` : `Everything was already at ${version}.`);
