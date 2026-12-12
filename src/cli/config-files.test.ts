import assert from "node:assert/strict";
import { test } from "node:test";
import { removeJsonServer, removeTomlServer, setJsonServer, setTomlServer, type Edit } from "./config-files.ts";

const ENTRY = { command: "npx", args: ["-y", "tukole-mcp@1.2.3"] };
const LIMITS = { startup_timeout_sec: 60, tool_timeout_sec: 180 };

const changed = (edit: Edit): string => {
  assert.equal(edit.kind, "changed", JSON.stringify(edit));
  return (edit as { text: string }).text;
};

test("JSON: Tukole is added beside the other servers, which keep their values and order", () => {
  const before = `{\n    "mcpServers": {\n        "zeta": { "command": "z" },\n        "alpha": { "command": "a", "env": { "K": "v" } }\n    },\n    "theme": "dark"\n}\n`;
  const edit = setJsonServer(before, "mcpServers", "tukole", ENTRY);
  assert.equal(edit.kind === "changed" && edit.was, "added");
  const text = changed(edit);
  const after = JSON.parse(text);
  assert.deepEqual(Object.keys(after), ["mcpServers", "theme"]);
  assert.deepEqual(Object.keys(after.mcpServers), ["zeta", "alpha", "tukole"]);
  assert.deepEqual(after.mcpServers.alpha, { command: "a", env: { K: "v" } });
  assert.deepEqual(after.mcpServers.tukole, ENTRY);
  // The file keeps its four-space indent and ends with a newline.
  assert.match(text, /^\{\n {4}"mcpServers"/);
  assert.ok(text.endsWith("}\n"));
});

test("JSON: a missing or empty file, or one with no server list, gets one", () => {
  for (const before of [null, "", "  \n", "{}", '{"other": 1}']) {
    const after = JSON.parse(changed(setJsonServer(before, "mcpServers", "tukole", ENTRY)));
    assert.deepEqual(after.mcpServers, { tukole: ENTRY }, String(before));
  }
});

test("JSON: setting it again changes nothing, and an update keeps the user's own env", () => {
  const once = changed(setJsonServer(null, "mcpServers", "tukole", ENTRY));
  assert.deepEqual(setJsonServer(once, "mcpServers", "tukole", ENTRY), { kind: "unchanged" });
  const old = JSON.stringify({ mcpServers: { tukole: { command: "npx", args: ["-y", "tukole-mcp@0.0.9"], env: { TUKOLE_HOME: "/jobs" } } } });
  const edit = setJsonServer(old, "mcpServers", "tukole", ENTRY);
  assert.equal(edit.kind === "changed" && edit.was, "updated");
  assert.deepEqual(JSON.parse(changed(edit)).mcpServers.tukole, { ...ENTRY, env: { TUKOLE_HOME: "/jobs" } });
});

test("JSON: Windows line endings stay", () => {
  const text = changed(setJsonServer('{\r\n  "mcpServers": {}\r\n}\r\n', "mcpServers", "tukole", ENTRY));
  assert.ok(text.includes("\r\n"));
  assert.ok(!/[^\r]\n/.test(text));
});

test("JSON: a file it cannot read for certain is left alone, with the reason", () => {
  for (const [before, why] of [
    ['{\n  // my servers\n  "mcpServers": {}\n}', /comments/],
    ["[1, 2]", /object/],
    ['{"mcpServers": []}', /"mcpServers" is not/],
  ] as const) {
    const edit = setJsonServer(before, "mcpServers", "tukole", ENTRY);
    assert.equal(edit.kind, "unreadable");
    assert.match((edit as { why: string }).why, why);
  }
});

test("JSON: removing takes out only Tukole, and removing it twice changes nothing", () => {
  const before = JSON.stringify({ mcpServers: { a: { command: "a" }, tukole: ENTRY }, x: 1 }, null, 2);
  const after = changed(removeJsonServer(before, "mcpServers", "tukole"));
  assert.deepEqual(JSON.parse(after), { mcpServers: { a: { command: "a" } }, x: 1 });
  assert.deepEqual(removeJsonServer(after, "mcpServers", "tukole"), { kind: "unchanged" });
  assert.deepEqual(removeJsonServer(null, "mcpServers", "tukole"), { kind: "unchanged" });
});

test("JSON: a removal says when the file is left with nothing but an empty server list", () => {
  const created = changed(setJsonServer(null, "mcpServers", "tukole", ENTRY));
  assert.deepEqual(removeJsonServer(created, "mcpServers", "tukole"), { kind: "changed", text: '{\n  "mcpServers": {}\n}\n', was: "removed", empty: true });
  // Anything else in the file, another server or another setting, keeps it.
  for (const other of [{ mcpServers: { a: { command: "a" }, tukole: ENTRY } }, { mcpServers: { tukole: ENTRY }, theme: "dark" }]) {
    const edit = removeJsonServer(JSON.stringify(other), "mcpServers", "tukole");
    assert.equal(edit.kind === "changed" && edit.empty, undefined, JSON.stringify(other));
  }
});

const CODEX = `# My Codex settings
model = "gpt-6"

[mcp_servers.other]
command = "other"   # keep this comment

[profiles.work]
model = "o9"
`;

test("TOML: Tukole's table is added at the end and every other line stays as it was", () => {
  const edit = setTomlServer(CODEX, "tukole", ENTRY, LIMITS);
  assert.equal(edit.kind === "changed" && edit.was, "added");
  assert.equal(
    changed(edit),
    `${CODEX}\n[mcp_servers.tukole]\ncommand = "npx"\nargs = ["-y", "tukole-mcp@1.2.3"]\nstartup_timeout_sec = 60\ntool_timeout_sec = 180\n`,
  );
  assert.equal(changed(setTomlServer(null, "tukole", ENTRY, LIMITS)).split("\n")[0], "[mcp_servers.tukole]");
});

test("TOML: an update sets the command, keeps the user's own limits and env, and is idempotent", () => {
  const before = `${CODEX}
[mcp_servers.tukole]
command = "node"
args = ["/old/dist/main.js"]
tool_timeout_sec = 600

[mcp_servers.tukole.env]
TUKOLE_HOME = "/jobs"
`;
  const edit = setTomlServer(before, "tukole", ENTRY, LIMITS);
  assert.equal(edit.kind === "changed" && edit.was, "updated");
  const text = changed(edit);
  assert.ok(text.startsWith(CODEX));
  assert.match(text, /\[mcp_servers\.tukole\]\ncommand = "npx"\nargs = \["-y", "tukole-mcp@1\.2\.3"\]\ntool_timeout_sec = 600\nstartup_timeout_sec = 60\n\n\[mcp_servers\.tukole\.env\]\nTUKOLE_HOME = "\/jobs"\n$/);
  assert.deepEqual(setTomlServer(text, "tukole", ENTRY, LIMITS), { kind: "unchanged" });
});

test("TOML: Tukole written as dotted keys, an inline table or a value over several lines is left alone", () => {
  for (const before of [
    'mcp_servers.tukole.command = "npx"\n',
    '[mcp_servers]\ntukole = { command = "npx" }\n',
    '[mcp_servers.tukole]\nargs = [\n  "-y",\n]\n',
  ]) {
    assert.equal(setTomlServer(before, "tukole", ENTRY, LIMITS).kind, "unreadable", before);
  }
  // A different server whose name starts the same way is not Tukole.
  assert.equal(setTomlServer('[mcp_servers.tukole2]\ncommand = "x"\n', "tukole", ENTRY, LIMITS).kind, "changed");
});

test("TOML: removing takes out Tukole's table and its sub-tables, and nothing else", () => {
  const added = changed(setTomlServer(CODEX, "tukole", ENTRY, LIMITS));
  assert.equal(changed(removeTomlServer(added, "tukole")), CODEX);
  const middle = `a = 1\n\n[mcp_servers.tukole]\ncommand = "npx"\n\n[mcp_servers.tukole.env]\nX = "1"\n\n[after]\nb = 2\n`;
  assert.equal(changed(removeTomlServer(middle, "tukole")), "a = 1\n\n[after]\nb = 2\n");
  assert.deepEqual(removeTomlServer(CODEX, "tukole"), { kind: "unchanged" });
});

test("TOML: a removal says when nothing is left in the file", () => {
  const created = changed(setTomlServer(null, "tukole", ENTRY, LIMITS));
  assert.deepEqual(removeTomlServer(created, "tukole"), { kind: "changed", text: "", was: "removed", empty: true });
  // A setting or a comment of the user's keeps the file.
  for (const before of [`model = "x"\n\n${created}`, `# mine\n${created}`]) {
    const edit = removeTomlServer(before, "tukole");
    assert.equal(edit.kind === "changed" && edit.empty, undefined, before);
  }
});

test("TOML: Windows line endings stay", () => {
  const text = changed(setTomlServer('model = "x"\r\n', "tukole", ENTRY, LIMITS));
  assert.equal(text, 'model = "x"\r\n\r\n[mcp_servers.tukole]\r\ncommand = "npx"\r\nargs = ["-y", "tukole-mcp@1.2.3"]\r\nstartup_timeout_sec = 60\r\ntool_timeout_sec = 180\r\n');
});
