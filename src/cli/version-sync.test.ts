import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * scripts/sync-version.ts on a copy of the repository raised to a made-up version: one command brings every pin
 * in step, and the release check wants a dated CHANGELOG section. Nothing here touches the real repository.
 */

const repo = fileURLToPath(new URL("../../", import.meta.url));
const copies: string[] = [];
after(() => {
  for (const copy of copies) rmSync(copy, { recursive: true, force: true });
});

const VERSION = "9.8.7";
const NOTES = "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Something new.\n\n## [0.1.0] - 2026-12-11\n\n- The first release.\n\n[0.1.0]: https://github.com/mathewisrich/TukoleMCP/releases/tag/v0.1.0\n";

/** The files the script reads and writes, copied, with package.json and its lock file at VERSION. */
function copyAt(changelog: string) {
  const root = mkdtempSync(path.join(tmpdir(), "tukole-version-"));
  copies.push(root);
  for (const name of ["scripts/sync-version.ts", "src", "server.json", "README.md", ".github/ISSUE_TEMPLATE/bug_report.yml", "website", "plugin", ".claude-plugin"]) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    cpSync(path.join(repo, name), path.join(root, name), { recursive: true });
  }
  symlinkSync(path.join(repo, "node_modules"), path.join(root, "node_modules"), "junction");
  const pkg = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ ...pkg, version: VERSION }, null, 2));
  writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ version: VERSION, packages: { "": { version: VERSION } } }));
  writeFileSync(path.join(root, "CHANGELOG.md"), changelog);
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), path.join(root, "scripts/sync-version.ts"), ...args], { encoding: "utf8" });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
  };
  const read = (name: string): string => readFileSync(path.join(root, name), "utf8");
  return { run, read, write: (name: string, text: string) => writeFileSync(path.join(root, name), text) };
}

test("version:sync sets the new version in every pin, the connect kit and the plugin, and version:check then passes", () => {
  const copy = copyAt(NOTES);
  const stale = copy.run("--check");
  assert.equal(stale.code, 1);
  for (const name of ["server.json", "README.md", ".github/ISSUE_TEMPLATE/bug_report.yml", "website/connect.json", "website/connect.html", "plugin/.claude-plugin/plugin.json", "plugin/README.md"]) {
    assert.match(stale.out, new RegExp(name.replace(/\./g, "\\.")), name);
  }

  const synced = copy.run();
  assert.equal(synced.code, 0, synced.out);
  assert.deepEqual(copy.run("--check"), { code: 0, out: `Everything is at ${VERSION}.\n` });

  for (const name of ["README.md", ".github/ISSUE_TEMPLATE/bug_report.yml", "website/connect.json", "website/connect.html", "plugin/.claude-plugin/plugin.json", "plugin/README.md"]) {
    const pins = copy.read(name).match(/tukole-mcp@\d+\.\d+\.\d+/g) ?? [];
    assert.ok(pins.length > 0, name);
    assert.deepEqual([...new Set(pins)].filter((p) => p !== `tukole-mcp@${VERSION}`), [], name);
  }
  const plugin = JSON.parse(copy.read("plugin/.claude-plugin/plugin.json")) as { version: string; mcpServers: { tukole: { args: string[] } } };
  assert.equal(plugin.version, VERSION);
  assert.deepEqual(plugin.mcpServers.tukole.args, ["-y", `tukole-mcp@${VERSION}`]);
  assert.equal((JSON.parse(copy.read("website/connect.json")) as { version: string }).version, VERSION);
  assert.equal((JSON.parse(copy.read("server.json")) as { version: string }).version, VERSION);
});

test("until the release is dated, notes under [Unreleased] are enough; the release check wants the dated section and its link", () => {
  const copy = copyAt(NOTES);
  copy.run();
  assert.equal(copy.run("--check").code, 0);

  const undated = copy.run("--release");
  assert.equal(undated.code, 1);
  assert.match(undated.out, /no dated "## \[9\.8\.7\] - YYYY-MM-DD" section/);
  assert.match(undated.out, /no "\[9\.8\.7\]: https:\/\/github\.com\/\.\.\.\/releases\/tag\/v9\.8\.7" link line/);

  copy.write("CHANGELOG.md", `${NOTES.replace("## [Unreleased]", "## [9.8.7] - 2026-12-12")}[9.8.7]: https://github.com/mathewisrich/TukoleMCP/releases/tag/v9.8.7\n`);
  assert.deepEqual(copy.run("--release"), { code: 0, out: `Everything is at ${VERSION}.\n` });

  // No notes for the version at all: an empty [Unreleased] is not enough.
  copy.write("CHANGELOG.md", NOTES.replace("### Added\n\n- Something new.\n\n", ""));
  const empty = copy.run("--check");
  assert.equal(empty.code, 1);
  assert.match(empty.out, /CHANGELOG\.md has no notes for 9\.8\.7/);
});
