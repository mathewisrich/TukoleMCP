import assert from "node:assert/strict";
import { test } from "node:test";
import { CLIENT_IDS, clientsFor, installed, jsonEntry, launchCommand, type ClientId, type Place } from "./clients.ts";

/** A made-up computer: only the listed paths exist, and only the listed files have text. */
function place(platform: NodeJS.Platform, home: string, there: string[] = [], env: NodeJS.ProcessEnv = {}, files: Record<string, string> = {}): Place {
  return { platform, home, env, exists: (p) => there.includes(p) || p in files, read: (p) => files[p] ?? null };
}

const fileOf = (p: Place, id: ClientId): string => clientsFor(p).find((c) => c.id === id)!.file;

test("every app init knows has a file, a way to tell it is installed and a way to reload", () => {
  const clients = clientsFor(place("darwin", "/Users/test"));
  assert.deepEqual(clients.map((c) => c.id), [...CLIENT_IDS]);
  for (const c of clients) assert.ok(c.label && c.file && c.signs.length > 0 && c.reload, c.id);
});

test("macOS: the apps' own settings files", () => {
  const mac = place("darwin", "/Users/test");
  assert.equal(fileOf(mac, "claude-desktop"), "/Users/test/Library/Application Support/Claude/claude_desktop_config.json");
  assert.equal(fileOf(mac, "claude-code"), "/Users/test/.claude.json");
  assert.equal(fileOf(mac, "cursor"), "/Users/test/.cursor/mcp.json");
  assert.equal(fileOf(mac, "vscode"), "/Users/test/.copilot/mcp-config.json");
  assert.equal(fileOf(mac, "codex"), "/Users/test/.codex/config.toml");
  assert.equal(fileOf(mac, "windsurf"), "/Users/test/.codeium/windsurf/mcp_config.json");
  assert.equal(fileOf(mac, "devin"), "/Users/test/.config/devin/mcp_config.json");
  assert.equal(fileOf(mac, "lmstudio"), "/Users/test/.lmstudio/mcp.json");
  assert.equal(fileOf(mac, "gemini-cli"), "/Users/test/.gemini/settings.json");
  assert.equal(fileOf(mac, "antigravity"), "/Users/test/.gemini/config/mcp_config.json");
});

test("Windows: APPDATA, and the Microsoft Store build of Claude when it is there", () => {
  const env = { APPDATA: "C:\\Users\\test\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\test\\AppData\\Local" };
  const win = place("win32", "C:\\Users\\test", [], env);
  assert.equal(fileOf(win, "claude-desktop"), "C:\\Users\\test\\AppData\\Roaming\\Claude\\claude_desktop_config.json");
  assert.equal(fileOf(win, "cursor"), "C:\\Users\\test\\.cursor\\mcp.json");
  assert.equal(fileOf(win, "devin"), "C:\\Users\\test\\AppData\\Roaming\\devin\\mcp_config.json");
  assert.equal(fileOf(win, "lmstudio"), "C:\\Users\\test\\.lmstudio\\mcp.json");
  const store = "C:\\Users\\test\\AppData\\Local\\Packages\\Claude_pzs8sxrjxfjjc\\LocalCache\\Roaming\\Claude";
  assert.equal(fileOf(place("win32", "C:\\Users\\test", [store], env), "claude-desktop"), `${store}\\claude_desktop_config.json`);
});

test("Linux: XDG_CONFIG_HOME, and each app's own folder setting", () => {
  const linux = place("linux", "/home/test", [], { XDG_CONFIG_HOME: "/home/test/.xdg", CODEX_HOME: "/opt/codex", COPILOT_HOME: "/opt/copilot", CLAUDE_CONFIG_DIR: "/opt/claude" });
  assert.equal(fileOf(linux, "claude-desktop"), "/home/test/.xdg/Claude/claude_desktop_config.json");
  assert.equal(fileOf(linux, "devin"), "/home/test/.xdg/devin/mcp_config.json");
  assert.equal(fileOf(linux, "codex"), "/opt/codex/config.toml");
  assert.equal(fileOf(linux, "vscode"), "/opt/copilot/mcp-config.json");
  assert.equal(fileOf(linux, "claude-code"), "/opt/claude/.claude.json");
  assert.equal(fileOf(place("linux", "/home/test"), "claude-desktop"), "/home/test/.config/Claude/claude_desktop_config.json");
});

test("LM Studio: its home pointer wins, then ~/.lmstudio, then its older folder", () => {
  assert.equal(fileOf(place("darwin", "/Users/t", [], {}, { "/Users/t/.lmstudio-home-pointer": "/Volumes/Big/lm\n" }), "lmstudio"), "/Volumes/Big/lm/mcp.json");
  assert.equal(fileOf(place("darwin", "/Users/t", ["/Users/t/.cache/lm-studio"]), "lmstudio"), "/Users/t/.cache/lm-studio/mcp.json");
});

test("an app counts as installed when one of its folders is there", () => {
  const p = place("darwin", "/Users/t", ["/Users/t/.cursor", "/Users/t/Library/Application Support/Code"]);
  assert.deepEqual(clientsFor(p).filter((c) => installed(c, p)).map((c) => c.id), ["cursor", "vscode"]);
});

test("Gemini CLI and Antigravity are told apart under ~/.gemini", () => {
  const onlyAgy = place("darwin", "/Users/t", ["/Users/t/.gemini/config"]);
  assert.deepEqual(clientsFor(onlyAgy).filter((c) => installed(c, onlyAgy)).map((c) => c.id), ["antigravity"]);
  const onlyGemini = place("darwin", "/Users/t", ["/Users/t/.gemini/settings.json"]);
  assert.deepEqual(clientsFor(onlyGemini).filter((c) => installed(c, onlyGemini)).map((c) => c.id), ["gemini-cli"]);
});

test("the start command: npx, through cmd on Windows; VS Code and Claude Code entries name their type", () => {
  assert.deepEqual(launchCommand("darwin", "tukole-mcp@1.0.0"), { command: "npx", args: ["-y", "tukole-mcp@1.0.0"] });
  assert.deepEqual(launchCommand("win32", "tukole-mcp@1.0.0"), { command: "cmd", args: ["/c", "npx", "-y", "tukole-mcp@1.0.0"] });
  const clients = clientsFor(place("darwin", "/Users/t"));
  const entry = (id: ClientId): Record<string, unknown> => jsonEntry(clients.find((c) => c.id === id)!, "darwin", "tukole-mcp@1.0.0");
  assert.deepEqual(entry("vscode"), { type: "stdio", command: "npx", args: ["-y", "tukole-mcp@1.0.0"], tools: ["*"] });
  assert.deepEqual(Object.keys(entry("vscode"))[0], "type");
  assert.deepEqual(entry("claude-code"), { type: "stdio", command: "npx", args: ["-y", "tukole-mcp@1.0.0"] });
  assert.deepEqual(entry("cursor"), { command: "npx", args: ["-y", "tukole-mcp@1.0.0"] });
});
