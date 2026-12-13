import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { kitFiles } from "../src/cli/connect-kit.ts";

/**
 * Writes the files built from src/cli/connect-kit.ts: the website kit (website/connect.json and the example page
 * website/connect.html) and the Claude Code plugin (plugin/.claude-plugin/plugin.json, plugin/README.md and .claude-plugin/marketplace.json), all at the
 * version in package.json. Run it after changing a link, the starter prompt, the start prompt or the hosts the plugin
 * names. After a new version, `npm run version:sync` writes these files too.
 *
 * With --check it writes nothing and fails when a file is out of date. npm test checks the same.
 *
 *   npm run kit
 *   npm run kit:check
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const check = process.argv.includes("--check");
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string };

const stale: string[] = [];
for (const [name, text] of Object.entries(kitFiles(version))) {
  const file = path.join(root, name);
  const before = await readFile(file, "utf8").catch(() => null);
  if (before === text) continue;
  stale.push(name);
  if (check) continue;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

if (check && stale.length > 0) {
  console.error(`Out of date: ${stale.join(", ")}. Run \`npm run kit\`, then commit the result.`);
  process.exit(1);
}
console.log(stale.length === 0 ? `The connect kit and the plugin are up to date at ${version}.` : `Wrote ${stale.join(", ")} at ${version}.`);
