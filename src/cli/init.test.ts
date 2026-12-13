import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { clientsFor, type ClientId, type Place } from "./clients.ts";
import { init, type InitDeps, type InitOptions } from "./init.ts";

/**
 * init on a made-up computer: a fresh temporary home folder with only the apps each test puts there. Nothing here
 * reads or writes the real home folder, runs a real `claude` command or downloads anything.
 */

const homes: string[] = [];
after(() => {
  for (const home of homes) rmSync(home, { recursive: true, force: true });
});

const OPTIONS: InitOptions = { yes: false, dryRun: false, uninstall: false, clients: [], browser: false };

/** A temporary home with these apps installed, and init's helpers pointed at it. */
function computer(apps: ClientId[], overrides: Partial<InitDeps> = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "tukole-init-"));
  homes.push(home);
  const place: Place = { platform: process.platform, home, env: {}, exists: existsSync, read: (f) => (existsSync(f) ? readFileSync(f, "utf8") : null) };
  const clients = clientsFor(place);
  const app = (id: ClientId) => clients.find((c) => c.id === id)!;
  for (const id of apps) mkdirSync(app(id).signs[0]!, { recursive: true });
  const printed: string[] = [];
  const ran: { program: string; args: string[]; input: string | undefined }[] = [];
  const asked: string[] = [];
  const browser = { downloaded: false, installs: 0 };
  const deps: InitDeps = {
    place,
    version: "1.2.3",
    tukoleFolder: path.join(home, "Documents", "Tukole"),
    out: (text) => void printed.push(text),
    ask: null,
    findProgram: () => null,
    run: (program, args, input) => {
      ran.push({ program, args, input });
      return { ok: true, output: "" };
    },
    browser: {
      installed: () => browser.downloaded,
      install: async (progress) => {
        browser.installs++;
        progress("50%");
        browser.downloaded = true;
      },
    },
    now: () => new Date("2026-12-11T15:00:00Z"),
    ...overrides,
  };
  return { home, deps, file: (id: ClientId) => app(id).file, printed: () => printed.join(""), ran, asked, browser };
}

const backups = (file: string): string[] => (existsSync(path.dirname(file)) ? readdirSync(path.dirname(file)).filter((f) => f.startsWith(`${path.basename(file)}.tukole-backup-`)) : []);
const json = (file: string): Record<string, any> => JSON.parse(readFileSync(file, "utf8"));
/** Every file under a folder, by its path from there. */
const files = (folder: string): string[] =>
  (readdirSync(folder, { recursive: true, withFileTypes: true }) as import("node:fs").Dirent[])
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)))
    .sort();

test("it finds the installed apps and shows what would change; a dry run writes nothing", async () => {
  const pc = computer(["claude-desktop", "cursor", "codex"]);
  assert.equal(await init({ ...OPTIONS, dryRun: true }, pc.deps), 0);
  const out = pc.printed();
  assert.match(out, /no account to make, nothing to sign in to and no key to enter/);
  for (const label of ["Claude Desktop", "Cursor", "Codex and the ChatGPT app"]) assert.match(out, new RegExp(`${label}\\s+add Tukole`));
  assert.doesNotMatch(out, /VS Code|Windsurf|LM Studio/);
  assert.match(out, /Nothing was changed: this was a dry run/);
  for (const id of ["claude-desktop", "cursor", "codex"] as const) assert.equal(existsSync(pc.file(id)), false, id);
});

test("with --yes it adds Tukole beside the other servers, copies each file first, and prints the starter prompt", async () => {
  const pc = computer(["claude-desktop", "cursor", "codex"]);
  const original = JSON.stringify({ mcpServers: { notes: { command: "notes-server" } }, globalShortcut: "Alt+Space" }, null, 2);
  writeFileSync(pc.file("claude-desktop"), original);
  assert.equal(await init({ ...OPTIONS, yes: true }, pc.deps), 0);

  const claude = json(pc.file("claude-desktop"));
  assert.deepEqual(claude["mcpServers"]["notes"], { command: "notes-server" });
  assert.equal(claude["globalShortcut"], "Alt+Space");
  const expected = process.platform === "win32" ? { command: "cmd", args: ["/c", "npx", "-y", "tukole-mcp@1.2.3"] } : { command: "npx", args: ["-y", "tukole-mcp@1.2.3"] };
  assert.deepEqual(claude["mcpServers"]["tukole"], expected);
  assert.deepEqual(json(pc.file("cursor"))["mcpServers"]["tukole"], expected);
  assert.match(readFileSync(pc.file("codex"), "utf8"), /\[mcp_servers\.tukole\]\ncommand = "(npx|cmd)"/);

  const [backup] = backups(pc.file("claude-desktop"));
  assert.equal(readFileSync(path.join(path.dirname(pc.file("claude-desktop")), backup!), "utf8"), original);
  // A file that was not there needs no copy.
  assert.deepEqual(backups(pc.file("cursor")), []);

  const out = pc.printed();
  assert.match(out, /Claude Desktop\s+added/);
  assert.match(out, /Claude Desktop: quit Claude completely and open it again, so it loads Tukole\./);
  assert.match(out, /Then paste this into a new chat:/);
  assert.match(out.replace(/\s+/g, " "), /I'd like to try Tukole, a free job search helper .* don't apply or send anything\./);
});

test("running it again changes nothing and makes no new copies", async () => {
  const pc = computer(["cursor", "codex"]);
  await init({ ...OPTIONS, yes: true }, pc.deps);
  const before = [readFileSync(pc.file("cursor"), "utf8"), readFileSync(pc.file("codex"), "utf8")];
  const again = computer([]);
  assert.equal(await init({ ...OPTIONS, yes: true }, { ...pc.deps, out: again.deps.out }), 0);
  assert.match(again.printed(), /Cursor\s+already set up/);
  assert.match(again.printed(), /already set up in these apps, so nothing was changed/);
  assert.match(again.printed(), /Paste this into a new chat/);
  assert.deepEqual([readFileSync(pc.file("cursor"), "utf8"), readFileSync(pc.file("codex"), "utf8")], before);
  assert.deepEqual(backups(pc.file("codex")), []);
});

test("with no terminal and no --yes, nothing changes and it says how to go ahead", async () => {
  const pc = computer(["cursor"]);
  assert.equal(await init(OPTIONS, pc.deps), 1);
  assert.match(pc.printed(), /Nothing was changed\. To make these changes without being asked, run: npx -y tukole-mcp@1\.2\.3 init --yes/);
  assert.equal(existsSync(pc.file("cursor")), false);
});

test("it asks once; a no changes nothing, a yes makes the changes and then offers the browser", async () => {
  const no = computer(["cursor", "vscode"]);
  no.deps.ask = async (question) => (no.asked.push(question), false);
  assert.equal(await init(OPTIONS, no.deps), 1);
  assert.deepEqual(no.asked, ["\nAdd Tukole to these apps?"]);
  assert.equal(existsSync(no.file("cursor")), false);

  const yes = computer(["cursor", "vscode"]);
  yes.deps.ask = async (question) => (yes.asked.push(question), true);
  assert.equal(await init(OPTIONS, yes.deps), 0);
  assert.equal(yes.asked.length, 2);
  assert.match(yes.asked[1]!, /Download it now\? It is about 380 MB, one time\./);
  assert.equal(yes.browser.installs, 1);
  assert.match(yes.printed(), /Tukole's browser is downloaded/);
  assert.deepEqual(json(yes.file("vscode"))["mcpServers"]["tukole"]["tools"], ["*"]);
});

test("the browser: --browser downloads it without asking, a downloaded one is left alone, and a failed download is said plainly", async () => {
  const asked = computer(["cursor"]);
  await init({ ...OPTIONS, yes: true, browser: true }, asked.deps);
  assert.equal(asked.browser.installs, 1);

  const there = computer(["cursor"]);
  there.browser.downloaded = true;
  await init({ ...OPTIONS, yes: true, browser: true }, there.deps);
  assert.equal(there.browser.installs, 0);
  assert.match(there.printed(), /already downloaded/);

  const notAsked = computer(["cursor"]);
  await init({ ...OPTIONS, yes: true }, notAsked.deps);
  assert.equal(notAsked.browser.installs, 0);
  assert.match(notAsked.printed(), /your AI app will offer to download it when it is needed/);

  const failing = computer(["cursor"], { browser: { installed: () => false, install: async () => Promise.reject(new Error("connect ETIMEDOUT")) } });
  await init({ ...OPTIONS, yes: true, browser: true }, failing.deps);
  assert.match(failing.printed(), /The download did not finish \(connect ETIMEDOUT\)\. Check the internet connection/);
});

test("--client sets up an app that was not found", async () => {
  const pc = computer([]);
  assert.equal(await init({ ...OPTIONS, yes: true, clients: ["lmstudio"] }, pc.deps), 0);
  assert.ok(json(pc.file("lmstudio"))["mcpServers"]["tukole"]);
});

test("no app found: it says where to get one and changes nothing", async () => {
  const pc = computer([]);
  assert.equal(await init({ ...OPTIONS, yes: true }, pc.deps), 1);
  assert.match(pc.printed(), /No AI app that Tukole can set up was found.*\nInstall the Claude app from https:\/\/claude\.ai\/download/);
});

test("a file it cannot read for certain is left alone, with the lines to add by hand", async () => {
  const pc = computer(["cursor", "codex"]);
  const commented = '{\n  // my servers\n  "mcpServers": {}\n}\n';
  writeFileSync(pc.file("cursor"), commented);
  assert.equal(await init({ ...OPTIONS, yes: true }, pc.deps), 1);
  assert.equal(readFileSync(pc.file("cursor"), "utf8"), commented);
  assert.match(pc.printed(), /Cursor\s+left alone/);
  assert.match(pc.printed(), /Cursor: ~.*mcp\.json was left alone because it is not plain JSON \(it may have comments in it\)\. To add Tukole by hand, put this in it:\n\n\{\n {2}"mcpServers": \{\n {4}"tukole"/);
  // The other app is still set up.
  assert.match(readFileSync(pc.file("codex"), "utf8"), /\[mcp_servers\.tukole\]/);
});

test("when the only app is left alone, it never says Tukole is set up or taken out", async () => {
  const pc = computer(["cursor"]);
  const commented = '{\n  // my servers\n  "mcpServers": { "tukole": { "command": "npx" } }\n}\n';
  writeFileSync(pc.file("cursor"), commented);
  assert.equal(await init({ ...OPTIONS, yes: true }, pc.deps), 1);
  assert.match(pc.printed(), /\nNothing was changed\. The lines above say what to do by hand\.\n/);
  assert.doesNotMatch(pc.printed(), /already set up in these apps/);

  const out = computer([]);
  assert.equal(await init({ ...OPTIONS, yes: true, uninstall: true }, { ...pc.deps, out: out.deps.out }), 1);
  assert.equal(readFileSync(pc.file("cursor"), "utf8"), commented);
  assert.match(out.printed(), /Cursor: ~.*mcp\.json was left alone because it is not plain JSON \(it may have comments in it\)\. To take Tukole out by hand, delete its "tukole" entry\.\n/);
  assert.doesNotMatch(out.printed(), /To add Tukole by hand|Tukole is not in any of these apps/);
});

test("Claude Code is set up through its own command, keeping the user's own env", async () => {
  const fresh = computer(["claude-code"], { findProgram: (name) => (name === "claude" ? "/fake/bin/claude" : null) });
  assert.equal(await init({ ...OPTIONS, yes: true }, fresh.deps), 0);
  assert.deepEqual(fresh.ran.map((r) => r.args), [["mcp", "add-json", "--scope", "user", "tukole", "-"]]);
  assert.equal(fresh.ran[0]!.program, "/fake/bin/claude");
  assert.deepEqual(JSON.parse(fresh.ran[0]!.input!)["type"], "stdio");
  // Its settings file is only read; the command writes it.
  assert.equal(existsSync(fresh.file("claude-code")), false);

  const older = computer(["claude-code"], { findProgram: () => "/fake/bin/claude" });
  writeFileSync(older.file("claude-code"), JSON.stringify({ mcpServers: { tukole: { type: "stdio", command: "npx", args: ["-y", "tukole-mcp@0.9.0"], env: { TUKOLE_HOME: "/jobs" } } } }));
  assert.equal(await init({ ...OPTIONS, yes: true }, older.deps), 0);
  assert.deepEqual(older.ran.map((r) => r.args[1]), ["remove", "add-json"]);
  const entry = JSON.parse(older.ran[1]!.input!);
  assert.deepEqual(entry["env"], { TUKOLE_HOME: "/jobs" });
  assert.equal(entry["args"].at(-1), "tukole-mcp@1.2.3");

  const failing = computer(["claude-code"], { findProgram: () => "/fake/bin/claude", run: () => ({ ok: false, output: "Error: config is locked\nmore" }) });
  assert.equal(await init({ ...OPTIONS, yes: true }, failing.deps), 1);
  assert.match(failing.printed(), /Claude Code\s+not changed: Error: config is locked\n/);
});

test("--uninstall takes Tukole out, keeps everything else, and leaves the Tukole folder", async () => {
  const pc = computer(["claude-desktop", "codex"]);
  writeFileSync(pc.file("claude-desktop"), JSON.stringify({ mcpServers: { notes: { command: "n" } } }));
  writeFileSync(pc.file("codex"), 'model = "x"\n');
  await init({ ...OPTIONS, yes: true }, pc.deps);
  const out = computer([]);
  assert.equal(await init({ ...OPTIONS, yes: true, uninstall: true }, { ...pc.deps, out: out.deps.out }), 0);
  assert.deepEqual(json(pc.file("claude-desktop")), { mcpServers: { notes: { command: "n" } } });
  assert.equal(readFileSync(pc.file("codex"), "utf8"), 'model = "x"\n');
  assert.match(out.printed(), /Claude Desktop\s+taken out/);
  assert.match(out.printed(), /Your Tukole folder \(~.*Tukole\) and Tukole's browser were left as they are\./);
  assert.doesNotMatch(out.printed(), /paste this/i);
});

test("--uninstall deletes a settings file that held nothing but Tukole, so it leaves no file that was not there before", async () => {
  const pc = computer(["vscode", "codex", "cursor"]);
  writeFileSync(pc.file("cursor"), JSON.stringify({ mcpServers: { notes: { command: "n" } } }));
  const before = files(pc.home);
  await init({ ...OPTIONS, yes: true }, pc.deps);
  assert.ok(existsSync(pc.file("vscode")) && existsSync(pc.file("codex")));

  const out = computer([]);
  assert.equal(await init({ ...OPTIONS, yes: true, uninstall: true }, { ...pc.deps, out: out.deps.out }), 0);
  // The files init made are gone, with no copies of them; the one the user had is back as it was, beside its copies.
  assert.deepEqual(files(pc.home).filter((f) => !f.includes(".tukole-backup-")), before);
  assert.deepEqual([...backups(pc.file("vscode")), ...backups(pc.file("codex"))], []);
  assert.deepEqual(json(pc.file("cursor")), { mcpServers: { notes: { command: "n" } } });
  assert.match(out.printed(), /A file that holds nothing but Tukole is deleted instead, since nothing of yours is in it\./);
  assert.match(out.printed(), /VS Code\s+taken out, and its file deleted\n/);
  assert.match(out.printed(), /Codex and the ChatGPT app\s+taken out, and its file deleted\n/);
  assert.match(out.printed(), /Cursor\s+taken out\n/);
});

test("a copy's name has the date and time as this computer's clock shows them", async () => {
  const zone = process.env["TZ"];
  // 15:00 in London is 10:00 in New York and midnight the next day in Tokyo.
  const clocks = { "America/New_York": "2026-12-11T10-00-00", "Asia/Tokyo": "2026-12-12T00-00-00" };
  try {
    for (const [place, stamp] of Object.entries(clocks)) {
      process.env["TZ"] = place;
      const pc = computer(["cursor"], { now: () => new Date("2026-12-11T15:00:00Z") });
      writeFileSync(pc.file("cursor"), "{}\n");
      await init({ ...OPTIONS, yes: true }, pc.deps);
      assert.deepEqual(backups(pc.file("cursor")), [`mcp.json.tukole-backup-${stamp}`], place);
    }
  } finally {
    if (zone === undefined) delete process.env["TZ"];
    else process.env["TZ"] = zone;
  }
});

test("a second change in the same second keeps the first copy, which holds the file as the user had it", async () => {
  const pc = computer(["cursor"], { now: () => new Date("2026-12-11T15:00:00Z") });
  const original = JSON.stringify({ mcpServers: { notes: { command: "n" } } });
  writeFileSync(pc.file("cursor"), original);
  await init({ ...OPTIONS, yes: true }, pc.deps);
  await init({ ...OPTIONS, yes: true, uninstall: true }, pc.deps);
  const copies = backups(pc.file("cursor")).sort();
  assert.equal(copies.length, 2);
  assert.match(copies[1]!, /\.tukole-backup-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-2$/);
  assert.equal(readFileSync(path.join(path.dirname(pc.file("cursor")), copies[0]!), "utf8"), original);
});

test("a Tukole folder that cannot be written is said plainly", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs file permissions a normal user has" : false }, async () => {
  const pc = computer(["cursor"]);
  const locked = path.join(pc.home, "Locked");
  mkdirSync(locked);
  chmodSync(locked, 0o500);
  try {
    await init({ ...OPTIONS, yes: true }, { ...pc.deps, tukoleFolder: path.join(locked, "Tukole") });
    assert.match(pc.printed(), /Tukole is not allowed to save files in .*Locked\/Tukole\. Let your AI app use that folder/);
  } finally {
    chmodSync(locked, 0o700);
  }
});

test("a settings file linked from a dotfiles folder stays a link, and the real file gets Tukole", { skip: process.platform === "win32" }, async () => {
  const pc = computer(["cursor"]);
  const real = path.join(pc.home, "dotfiles", "cursor-mcp.json");
  mkdirSync(path.dirname(real), { recursive: true });
  writeFileSync(real, JSON.stringify({ mcpServers: { mine: { command: "my-server" } } }, null, 2));
  mkdirSync(path.dirname(pc.file("cursor")), { recursive: true });
  symlinkSync(real, pc.file("cursor"));
  assert.equal(await init({ ...OPTIONS, yes: true }, pc.deps), 0);
  assert.ok(lstatSync(pc.file("cursor")).isSymbolicLink());
  assert.ok(json(real)["mcpServers"]["tukole"]);
  assert.deepEqual(json(real)["mcpServers"]["mine"], { command: "my-server" });
  assert.equal(backups(real).length, 1);
});

test("a file whose numbers would not come back the same is left alone, with lines to add by hand", async () => {
  const pc = computer(["claude-desktop"]);
  const original = '{\n  "mcpServers": {\n    "other": { "command": "x", "env": { "BIG": 12345678901234567890, "RATE": 1.0 } }\n  }\n}\n';
  writeFileSync(pc.file("claude-desktop"), original);
  await init({ ...OPTIONS, yes: true }, pc.deps);
  assert.equal(readFileSync(pc.file("claude-desktop"), "utf8"), original);
  assert.match(pc.printed(), /could not write back exactly/);
});

test("a file the app saved while the user was deciding is not written over", async () => {
  const pc = computer(["cursor"]);
  writeFileSync(pc.file("cursor"), JSON.stringify({ mcpServers: {} }, null, 2));
  const later = JSON.stringify({ mcpServers: { saved: { command: "saved-while-asking" } } }, null, 2);
  const ask = async (): Promise<boolean> => {
    writeFileSync(pc.file("cursor"), later);
    return true;
  };
  await init({ ...OPTIONS }, { ...pc.deps, ask } as InitDeps);
  assert.equal(readFileSync(pc.file("cursor"), "utf8"), later);
  assert.match(pc.printed(), /saved this file while you were deciding/);
});

test("Gemini CLI and Antigravity: init writes mcpServers while keeping other settings", async () => {
  const pc = computer([]);
  mkdirSync(path.join(pc.home, ".gemini", "config"), { recursive: true });
  writeFileSync(pc.file("gemini-cli"), JSON.stringify({ theme: "Default" }, null, 2));
  assert.equal(await init({ ...OPTIONS, yes: true, clients: ["gemini-cli", "antigravity"] }, pc.deps), 0);
  const expected = process.platform === "win32" ? { command: "cmd", args: ["/c", "npx", "-y", "tukole-mcp@1.2.3"] } : { command: "npx", args: ["-y", "tukole-mcp@1.2.3"] };
  assert.deepEqual(json(pc.file("gemini-cli")), { theme: "Default", mcpServers: { tukole: expected } });
  assert.deepEqual(json(pc.file("antigravity")), { mcpServers: { tukole: expected } });
  assert.match(pc.printed(), /start a new Gemini CLI session/);
  assert.match(pc.printed(), /start a new Antigravity session/);
});
