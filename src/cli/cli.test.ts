import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { findOnPath, HELP, parseArgs } from "./cli.ts";

/**
 * The tukole-mcp command as people and apps run it. The spawned runs get a temporary home folder and a PATH with
 * only Node on it, so they cannot see the real home folder or run a real `claude` command.
 */

const MAIN = fileURLToPath(new URL("../main.ts", import.meta.url));
const VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;
const scratch = mkdtempSync(path.join(tmpdir(), "tukole-cli-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** Runs the command with a fresh temporary home and nothing on PATH but Node. */
function tukole(args: string[], input = "") {
  const home = mkdtempSync(path.join(scratch, "home-"));
  const env = { HOME: home, USERPROFILE: home, PATH: path.dirname(process.execPath), TUKOLE_HOME: path.join(home, "Tukole"), PLAYWRIGHT_BROWSERS_PATH: path.join(home, "browsers") };
  const result = spawnSync(process.execPath, [MAIN, ...args], { env, input, encoding: "utf8", timeout: 30_000 });
  return { home, status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("parseArgs: init and its options, help and version", () => {
  assert.deepEqual(parseArgs(["init"]), { command: "init", options: { yes: false, dryRun: false, uninstall: false, clients: [], browser: false } });
  assert.deepEqual(parseArgs(["init", "-y", "--dry-run", "--uninstall", "--browser", "--client", "cursor", "--client=chatgpt,copilot"]), {
    command: "init",
    options: { yes: true, dryRun: true, uninstall: true, clients: ["cursor", "codex", "vscode"], browser: true },
  });
  for (const help of [["help"], ["--help"], ["-h"], ["init", "--help"]]) assert.deepEqual(parseArgs(help), { command: "help" });
  for (const version of [["version"], ["--version"], ["-v"]]) assert.deepEqual(parseArgs(version), { command: "version" });
});

test("parseArgs: a mistake says what was wrong", () => {
  assert.match((parseArgs(["instal"]) as { message: string }).message, /"instal" is not a Tukole command/);
  assert.match((parseArgs(["init", "--client"]) as { message: string }).message, /--client needs an app name/);
  assert.match((parseArgs(["init", "--client", "notepad"]) as { message: string }).message, /"notepad" is not an app Tukole knows\. Names: claude-desktop, /);
  assert.match((parseArgs(["init", "--force"]) as { message: string }).message, /"--force" is not an option of init/);
});

test("findOnPath finds a program the way a shell does", () => {
  const bin = mkdtempSync(path.join(scratch, "bin-"));
  writeFileSync(path.join(bin, "claude"), "#!/bin/sh\n");
  writeFileSync(path.join(bin, "claude.cmd"), "@echo off\n");
  mkdirSync(path.join(bin, "folder"));
  assert.equal(findOnPath("claude", { PATH: `/nowhere${path.delimiter}${bin}` }, "darwin"), path.join(bin, "claude"));
  assert.equal(findOnPath("claude", { Path: bin, PATHEXT: ".exe;.cmd" }, "win32"), path.join(bin, "claude.cmd"));
  assert.equal(findOnPath("folder", { PATH: bin }, "linux"), null);
  assert.equal(findOnPath("claude", {}, "linux"), null);
});

test("tukole-mcp --help and --version print and exit 0; a mistake prints to standard error and exits 2", () => {
  const help = tukole(["--help"]);
  assert.equal(help.status, 0);
  assert.equal(help.stdout, HELP);
  const version = tukole(["--version"]);
  assert.equal(version.stdout, `${VERSION}\n`);
  const wrong = tukole(["instal"]);
  assert.equal(wrong.status, 2);
  assert.equal(wrong.stdout, "");
  assert.match(wrong.stderr, /^"instal" is not a Tukole command\.\n\nTukole: a job search/);
});

test("tukole-mcp init --dry-run, as `npx -y tukole-mcp init` runs it, looks at the apps and writes nothing", () => {
  const run = spawnSync(process.execPath, [MAIN, "init", "--dry-run", "--client", "cursor"], {
    env: { HOME: scratch, USERPROFILE: scratch, PATH: path.dirname(process.execPath), PLAYWRIGHT_BROWSERS_PATH: path.join(scratch, "browsers") },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Cursor\s+add Tukole\s+~[/\\]\.cursor[/\\]mcp\.json/);
  assert.match(run.stdout, /Nothing was changed: this was a dry run/);
});

test("with no arguments and no terminal, as an app starts it, the bin is the MCP server, with the start prompt", () => {
  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "app", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "prompts/list", params: {} },
  ];
  const run = tukole([], `${messages.map((m) => JSON.stringify(m)).join("\n")}\n`);
  assert.equal(run.status, 0, run.stderr);
  const replies = run.stdout.trim().split("\n").map((line) => JSON.parse(line) as { id?: number; result?: Record<string, any> });
  assert.equal(replies.find((r) => r.id === 1)?.result?.["serverInfo"]["name"], "tukole");
  assert.deepEqual(replies.find((r) => r.id === 2)?.result?.["prompts"].map((p: { name: string }) => p.name), ["start"]);
  // Started through a pipe, it says nothing to a person.
  assert.doesNotMatch(run.stderr, /waiting for an AI app/);
});

test("when the Tukole folder cannot be made, the server still starts and every tool says why and what to do", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs file permissions a normal user has" : false }, () => {
  const locked = mkdtempSync(path.join(scratch, "locked-"));
  chmodSync(locked, 0o500);
  try {
    const messages = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "app", version: "1" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "setup", arguments: {} } },
    ];
    const run = spawnSync(process.execPath, [MAIN], {
      env: { HOME: scratch, PATH: path.dirname(process.execPath), TUKOLE_HOME: path.join(locked, "Tukole"), TUKOLE_NO_BROWSER_DOWNLOAD: "1" },
      input: `${messages.map((m) => JSON.stringify(m)).join("\n")}\n`,
      encoding: "utf8",
      timeout: 30_000,
    });
    const replies = run.stdout.trim().split("\n").map((line) => JSON.parse(line) as { id?: number; result?: Record<string, any> });
    assert.equal(replies.find((r) => r.id === 2)?.result?.["tools"].length, 19);
    const setup = replies.find((r) => r.id === 3)?.result;
    assert.equal(setup?.["isError"], true);
    assert.match(setup?.["content"][0]["text"], /^Tukole is not allowed to save files in .*Tukole\. Let your AI app use that folder \(on a Mac: System Settings > Privacy & Security > Files and Folders\)/);
    assert.match(run.stderr, /Tukole is not allowed to save files/);
  } finally {
    chmodSync(locked, 0o700);
  }
});
