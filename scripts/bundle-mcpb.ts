import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packExtension, unpackExtension, validateManifest } from "@anthropic-ai/mcpb";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

/**
 * Builds Tukole as a Claude Desktop extension: one .mcpb file a person double-clicks to install. Claude Desktop
 * brings its own Node.js, so they need nothing else.
 *
 * 1. Builds dist/.
 * 2. Stages the extension in an empty temporary folder: dist/, data/, package.json, LICENSE, the icons, and the
 *    production dependencies, installed by npm from package-lock.json. Optional dependencies are left out: the only
 *    one is a native drawing library pdf.js uses to draw pages, which Tukole never does, built for one computer only.
 * 3. Writes manifest.json from mcpb/manifest.json, adding the version from package.json and the tools and prompts
 *    the staged server lists, so the manifest always matches the code.
 * 4. Packs mcpb/build/Tukole-<version>.mcpb with @anthropic-ai/mcpb, which validates the manifest first and leaves
 *    out what mcpb/.mcpbignore lists, then unpacks it again and validates what comes out.
 * 5. Prints its size and SHA-256, and writes the SHA-256 beside it as Tukole-<version>.mcpb.sha256.
 *
 *   npm run bundle
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string };
const outDir = path.join(root, "mcpb", "build");
const bundle = path.join(outDir, `Tukole-${version}.mcpb`);
const work = await mkdtemp(path.join(tmpdir(), "tukole-bundle-"));
// Outside the repository, so the staged server cannot quietly load a package from the repository's node_modules.
const staging = path.join(work, "tukole-mcp");

/** A step that did not pass. Its message is printed as it is. */
class Failure extends Error {}

/** The tools and prompts the staged server lists, in the manifest's words. */
async function capabilities(): Promise<{ tools: { name: string; description: string }[]; prompts: { name: string; description?: string; arguments?: string[]; text: string }[] }> {
  const env: Record<string, string> = { TUKOLE_HOME: path.join(work, "Tukole"), TUKOLE_NO_BROWSER_DOWNLOAD: "1" };
  if (process.env["PATH"]) env["PATH"] = process.env["PATH"];
  const client = new Client({ name: "tukole-bundle", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(staging, "dist", "main.js")], env, cwd: work, stderr: "ignore" }));
  try {
    const tools = (await client.listTools()).tools.map((t) => ({ name: t.name, description: t.title ?? t.name }));
    // A prompt's text is asked for with each argument standing for itself, which is how a manifest writes them.
    const prompts = [];
    if (client.getServerCapabilities()?.prompts) {
      for (const p of (await client.listPrompts()).prompts) {
        const names = (p.arguments ?? []).map((a) => a.name);
        const { messages } = await client.getPrompt({ name: p.name, arguments: Object.fromEntries(names.map((n) => [n, `\${arguments.${n}}`])) });
        const text = messages.map((m) => (m.content.type === "text" ? m.content.text : "")).join("\n\n");
        prompts.push({ name: p.name, ...(p.description ? { description: p.description } : {}), ...(names.length > 0 ? { arguments: names } : {}), text });
      }
    }
    return { tools, prompts };
  } finally {
    await client.close();
  }
}

try {
  execFileSync(npm, ["run", "build"], { cwd: root, stdio: "inherit" });

  await mkdir(staging, { recursive: true });
  for (const part of ["dist", "data"]) await cp(path.join(root, part), path.join(staging, part), { recursive: true });
  for (const file of ["package.json", "package-lock.json", "LICENSE"]) await copyFile(path.join(root, file), path.join(staging, file));
  await copyFile(path.join(root, "mcpb", ".mcpbignore"), path.join(staging, ".mcpbignore"));
  await copyFile(path.join(root, "assets", "icon-512.png"), path.join(staging, "icon.png"));
  for (const size of [256, 128]) await copyFile(path.join(root, "assets", `icon-${size}.png`), path.join(staging, `icon-${size}.png`));
  execFileSync(npm, ["ci", "--omit=dev", "--omit=optional", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: staging, stdio: "inherit" });

  const template = JSON.parse(await readFile(path.join(root, "mcpb", "manifest.json"), "utf8")) as Record<string, unknown>;
  const { tools, prompts } = await capabilities();
  if (tools.length === 0) throw new Failure("the staged server lists no tools.");
  const manifest = { ...template, version, tools, ...(prompts.length > 0 ? { prompts } : {}) };
  await writeFile(path.join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  await mkdir(outDir, { recursive: true });
  await rm(bundle, { force: true });
  // Packing validates the manifest first and says what is wrong with it.
  if (!(await packExtension({ extensionPath: staging, outputPath: bundle, silent: true }))) throw new Failure("packing failed (see above).");

  const unpacked = path.join(work, "unpacked");
  if (!(await unpackExtension({ mcpbPath: bundle, outputDir: unpacked, silent: true }))) throw new Failure("the bundle does not unpack.");
  if (!validateManifest(path.join(unpacked, "manifest.json"))) throw new Failure("the manifest inside the bundle is not valid.");
  for (const needed of ["dist/main.js", "package.json", "icon.png", "node_modules/playwright-core/package.json"]) {
    if (!existsSync(path.join(unpacked, needed))) throw new Failure(`the bundle has no ${needed}.`);
  }

  const bytes = await readFile(bundle);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await writeFile(`${bundle}.sha256`, `${sha256}  ${path.basename(bundle)}\n`);
  console.log(`\n${path.relative(root, bundle)}`);
  console.log(`  size:    ${(bytes.length / 1_000_000).toFixed(1)} MB (${bytes.length} bytes)`);
  console.log(`  sha256:  ${sha256}`);
  console.log(`  tools:   ${tools.length}; prompts: ${prompts.map((p) => p.name).join(", ") || "none"}`);
  console.log("  unpacks, and the manifest inside validates");
} catch (err) {
  if (!(err instanceof Failure)) throw err;
  console.error(`bundle: ${err.message}`);
  process.exitCode = 1;
} finally {
  await rm(work, { recursive: true, force: true });
}
