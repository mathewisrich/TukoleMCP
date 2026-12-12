import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getMcpConfigForManifest, unpackExtension, type McpbManifestAny } from "@anthropic-ai/mcpb";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

/**
 * Checks Tukole's Claude Desktop extension the way Claude Desktop runs it, before it is published:
 *
 * 1. Unpacks the .mcpb into an empty temporary folder.
 * 2. Makes the server's command, arguments and environment from its manifest with @anthropic-ai/mcpb's own
 *    getMcpConfigForManifest, for a newcomer who filled in no settings, as Claude Desktop does. Settings left empty
 *    arrive as placeholders such as ${user_config.exa_api_key}.
 * 3. Starts the server over stdio, from another folder and with a temporary home folder, in two ways: with plain
 *    Node, and as Claude Desktop's built-in Node, which is Electron and whose program cannot be started as Node.
 * 4. Each time lists the tools and prompts, calls setup, imports a made-up resume PDF from Documents, and downloads
 *    the browser from a stand-in for Playwright's download server on 127.0.0.1.
 * 5. When Tukole's Chromium is installed on this computer (npm run browser), starts it with the bundle's own
 *    Playwright, as the built-in Node would.
 *
 * Nothing reaches the network, and nothing outside the temporary folder is touched.
 *
 *   npm run verify:mcpb                      the bundle `npm run bundle` made
 *   npm run verify:mcpb -- Tukole-1.2.3.mcpb  another one
 */

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string };
const bundle = path.resolve(process.argv[2] ?? path.join(root, "mcpb", "build", `Tukole-${version}.mcpb`));
const work = await mkdtemp(path.join(tmpdir(), "tukole-verify-mcpb-"));
const problems: string[] = [];

/** Claude Desktop's built-in Node, as Tukole sees it: Electron, with the app's helper as its program. */
const ELECTRON_LIKE = `
Object.defineProperty(process.versions, "electron", { value: "45.7.0", enumerable: true });
process.type = "utility";
process.execPath = ${JSON.stringify(path.join(work, "Claude.app", "Contents", "Frameworks", "Claude Helper (Plugin).app", "Contents", "MacOS", "Claude Helper (Plugin)"))};
`;

interface Zip {
  addBuffer(data: Buffer, name: string, options: { mode: number }): void;
  end(): void;
  outputStream: NodeJS.ReadableStream;
}

/** A zip like Playwright's download of `name`, holding a stand-in for its program. */
async function standInDownload(name: "chromium" | "ffmpeg"): Promise<Buffer> {
  const { registry } = require("playwright-core/lib/coreBundle") as { registry: { registry: { findExecutable(n: string): { directory: string; executablePath(): string } } } };
  const { yazl } = require("playwright-core/lib/utilsBundle") as { yazl: { ZipFile: new () => Zip } };
  const found = registry.registry.findExecutable(name);
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from("#!/bin/sh\nexit 0\n"), path.relative(found.directory, found.executablePath()).split(path.sep).join("/"), { mode: 0o100755 });
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Calls a tool and returns its text, or records a problem. */
async function call(client: Client, label: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
  if (result.isError) {
    problems.push(`${label}: ${name} failed: ${text}`);
    return null;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

try {
  if (!existsSync(bundle)) throw new Error(`${bundle} is not there. Run npm run bundle first.`);
  const bytes = await readFile(bundle);
  console.log(`${path.basename(bundle)}: ${(bytes.length / 1_000_000).toFixed(1)} MB, sha256 ${createHash("sha256").update(bytes).digest("hex")}`);

  const extension = path.join(work, "extension");
  if (!(await unpackExtension({ mcpbPath: bundle, outputDir: extension, silent: true }))) throw new Error("the bundle does not unpack.");
  const manifest = JSON.parse(await readFile(path.join(extension, "manifest.json"), "utf8")) as McpbManifestAny;
  if (manifest.version !== version) problems.push(`the manifest says version ${manifest.version}, package.json says ${version}.`);

  const downloads = { chromium: await standInDownload("chromium"), ffmpeg: await standInDownload("ffmpeg") };
  const server = createServer((req, res) => {
    const body = req.url?.includes("ffmpeg") ? downloads.ffmpeg : downloads.chromium;
    res.writeHead(200, { "content-type": "application/zip", "content-length": body.length }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const downloadHost = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const preload = path.join(work, "electron-like.mjs");
  await writeFile(preload, ELECTRON_LIKE);

  try {
    for (const [label, nodeArgs] of [
      [`Node ${process.versions.node}`, []],
      ["Claude Desktop's built-in Node (Electron)", ["--import", pathToFileURL(preload).href]],
    ] as const) {
      // A home folder of its own, as a newcomer's computer would be: no Tukole folder, no browser.
      const home = path.join(work, label.startsWith("Node") ? "home-node" : "home-electron");
      const dirs = { HOME: home, DESKTOP: path.join(home, "Desktop"), DOCUMENTS: path.join(home, "Documents"), DOWNLOADS: path.join(home, "Downloads") };
      await mkdir(dirs.DOCUMENTS, { recursive: true });
      const resume = path.join(dirs.DOCUMENTS, "Test Candidate resume.pdf");
      await copyFile(path.join(root, "src", "resume", "fixtures", "import", "classic.pdf"), resume);

      const config = await getMcpConfigForManifest({ manifest, extensionPath: extension, systemDirs: dirs, userConfig: {}, pathSeparator: path.sep });
      if (!config || config.command !== "node") throw new Error(`the manifest does not start the server with node: ${JSON.stringify(config)}`);
      const env: Record<string, string> = {
        ...(config.env ?? {}),
        HOME: home,
        USERPROFILE: home,
        PLAYWRIGHT_BROWSERS_PATH: path.join(home, "browsers"),
        PLAYWRIGHT_DOWNLOAD_HOST: downloadHost,
      };
      for (const key of ["PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR"]) if (process.env[key]) env[key] = process.env[key]!;
      const elsewhere = path.join(work, "elsewhere");
      await mkdir(elsewhere, { recursive: true });

      const client = new Client({ name: "tukole-verify-mcpb", version: "1" });
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [...nodeArgs, ...(config.args ?? [])], env, cwd: elsewhere, stderr: "ignore" }));
      const seen: string[] = [];
      try {
        const { tools } = await client.listTools();
        const declared = (manifest.tools ?? []).map((t) => t.name).sort().join();
        if (tools.map((t) => t.name).sort().join() !== declared) problems.push(`${label}: the server's tools differ from the manifest's.`);
        const prompts = client.getServerCapabilities()?.prompts ? (await client.listPrompts()).prompts.map((p) => p.name) : [];
        seen.push(`${tools.length} tools, prompts: ${prompts.join(", ") || "none"}`);

        const setup = await call(client, label, "setup", {});
        if (setup) {
          if (setup["folder"] !== path.join(dirs.DOCUMENTS, "Tukole")) problems.push(`${label}: the Tukole folder is ${String(setup["folder"])}, not in Documents.`);
          if (!String(setup["web_search"]).startsWith("no key set")) problems.push(`${label}: an empty search key setting counted as a key: ${String(setup["web_search"])}`);
          if (!String(setup["web_search"]).includes("Settings > Extensions > Tukole")) problems.push(`${label}: setup did not point to the extension's settings for the search keys: ${String(setup["web_search"])}`);
          seen.push("setup: folder in Documents, no search key");
        }

        const imported = await call(client, label, "import_profile", { file: resume });
        const roles = (imported?.["found"] as { work?: number } | undefined)?.work ?? 0;
        if (imported && roles === 0) problems.push(`${label}: import_profile read no roles from the resume PDF.`);
        if (imported) seen.push(`resume PDF: ${roles} roles`);

        // The download runs in the background, because an app waits only about a minute for a tool: setup answers
        // at once, and is asked again until the download is done.
        let installed = await call(client, label, "setup", { install_browser: true });
        for (let waited = 0; installed && String(installed["browser"]).startsWith("downloading") && waited < 120_000; waited += 500) {
          await sleep(500);
          installed = await call(client, label, "setup", {});
        }
        if (installed && installed["browser"] !== "installed") problems.push(`${label}: the browser download did not finish: ${String(installed["browser"])}`);
        if (installed?.["browser"] === "installed") seen.push("browser download: ok");
      } finally {
        await client.close();
      }
      console.log(`${label}: ${seen.join("; ")}`);
    }
  } finally {
    server.close();
  }

  // The bundle's own Playwright starting a real Chromium, when one is installed here.
  const launch = pathToFileURL(path.join(extension, "dist", "browser", "launch.js")).href;
  const { chromiumInstalled } = (await import(launch)) as { chromiumInstalled: () => boolean };
  if (chromiumInstalled()) {
    const script = `const { launchChromium } = await import(${JSON.stringify(launch)}); const b = await launchChromium(); const p = await b.newPage(); await p.setContent("<p>Test Candidate</p>"); console.log(await p.textContent("p")); await b.close();`;
    const out = execFileSync(process.execPath, ["--import", pathToFileURL(preload).href, "--input-type=module", "--eval", script], { encoding: "utf8", env: process.env });
    if (out.trim() !== "Test Candidate") problems.push(`Chromium from the bundle did not show a page: ${out.trim()}`);
    else console.log("Chromium starts from the bundle's Playwright on the built-in Node.");
  } else {
    console.log("Tukole's Chromium is not installed here (npm run browser), so starting it was not checked.");
  }
} catch (err) {
  problems.push(err instanceof Error ? err.message : String(err));
} finally {
  await rm(work, { recursive: true, force: true });
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`verify-mcpb: ${problem}`);
  process.exitCode = 1;
} else {
  console.log("verify-mcpb: the extension unpacks and runs as Claude Desktop runs it.");
}
