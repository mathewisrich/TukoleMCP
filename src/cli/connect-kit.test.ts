import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { START_PROMPT } from "../server/prompts.ts";
import { CLIENT_IDS } from "./clients.ts";
import { SEARCH_DOMAINS } from "../jobs/live/boards.ts";
import { connectKit, connectPage, extensionUrl, kitFiles, LINK_LIMITS, links, marketplace, NETWORK_HOSTS, pluginManifest, pluginReadme, type Choice } from "./connect-kit.ts";
import { AGENT_SETUP_LINE, FIRST_MESSAGE, STARTER_PROMPT } from "./starter.ts";

/**
 * The ways in: the website's connect links, the example page and the Claude Code plugin, all built from one place,
 * and the agent-facing guides in the repository. Nothing here touches the network.
 */

const root = new URL("../../", import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, root), "utf8");
const VERSION = "1.2.3";
const DASHES = /—|–/;

/** The prompt a link carries in its query parameter, decoded. */
const promptIn = (link: string, parameter: string): string | null => new URL(link).searchParams.get(parameter);
const decode64 = (value: string): unknown => JSON.parse(Buffer.from(decodeURIComponent(value), "base64").toString("utf8"));

test("every app link that carries a message gives it back whole, and stays under that app's limit", () => {
  const link = links(VERSION);
  const carriers: [string, string, number, string][] = [
    [link.claudeApp, "q", LINK_LIMITS.claudeApp, STARTER_PROMPT],
    [link.claudeAppStart, "q", LINK_LIMITS.claudeApp, FIRST_MESSAGE],
    [link.claudeWeb, "q", LINK_LIMITS.other, STARTER_PROMPT],
    [link.claudeCode, "q", LINK_LIMITS.claudeCode, STARTER_PROMPT],
    [link.claudeVscodeStart, "prompt", LINK_LIMITS.other, FIRST_MESSAGE],
    [link.cursorStart, "text", LINK_LIMITS.cursor, FIRST_MESSAGE],
    [link.chatgpt, "q", LINK_LIMITS.other, STARTER_PROMPT],
  ];
  for (const [url, parameter, limit, message] of carriers) {
    assert.equal(promptIn(url, parameter), message, url);
    assert.ok(url.length < limit, `${url.length} characters: ${url.slice(0, 40)}`);
    // Encoded strictly, so no app reads an apostrophe or bracket as part of the link itself.
    assert.doesNotMatch(url.slice(url.indexOf("?")), /['()!*]/, url.slice(0, 40));
  }
  assert.ok(link.claudeApp.startsWith("claude://claude.ai/new?q="));
  assert.ok(link.claudeCode.startsWith("claude-cli://open?q="));
  assert.ok(link.claudeVscodeStart.startsWith("vscode://anthropic.claude-code/open?prompt="));
  assert.ok(link.chatgpt.startsWith("https://chatgpt.com/?q="));
});

test("install links start Tukole at exactly this version", () => {
  const link = links(VERSION);
  const config = { command: "npx", args: ["-y", "tukole-mcp@1.2.3"] };
  assert.deepEqual(decode64(new URL(link.cursorInstall).searchParams.get("config")!), config);
  assert.ok(link.cursorInstall.startsWith("cursor://anysphere.cursor-deeplink/mcp/install?name=tukole&config="));
  assert.deepEqual(decode64(new URL(link.lmstudioInstall).searchParams.get("config")!), config);
  assert.ok(link.lmstudioInstall.startsWith("lmstudio://add_mcp?name=tukole&config="));
  assert.equal(link.gooseInstall, "https://goose-docs.ai/extension?cmd=npx&arg=-y&arg=tukole-mcp%401.2.3&id=tukole&name=Tukole&description=Tukole");
  assert.deepEqual(JSON.parse(new URL(link.kiroInstall).searchParams.get("config")!), config);
  assert.ok(link.kiroInstall.startsWith("https://kiro.dev/launch/mcp/add?name=tukole&config="));
  assert.deepEqual(JSON.parse(decodeURIComponent(link.vscodeInstall.slice("vscode:mcp/install?".length))), { name: "tukole", type: "stdio", ...config });
  assert.equal(link.claudeVscodePlugin, "vscode://anthropic.claude-code/install-plugin?plugin=tukole&marketplace=mathewisrich%2FTukoleMCP");
  assert.equal(extensionUrl(VERSION), "https://github.com/mathewisrich/TukoleMCP/releases/download/v1.2.3/Tukole-1.2.3.mcpb");
  for (const url of Object.values(link)) assert.ok(url.length < LINK_LIMITS.other, url.slice(0, 40));
});

test("each app in the kit has one clear way in, a fallback, and plain words that ask for no account or key", () => {
  const kit = connectKit(VERSION);
  assert.equal(kit.starter_prompt, STARTER_PROMPT);
  assert.equal(kit.setup_for_agents.text, AGENT_SETUP_LINE);
  assert.equal(kit.back_to_claude.link, links(VERSION).claudeApp);
  assert.equal(kit.back_to_claude.fallback, links(VERSION).claudeWeb);
  assert.deepEqual(
    kit.clients.map((c) => c.id),
    ["claude", "claude-code", "claude-vscode", "cursor", "vscode", "chatgpt", "codex", "windsurf", "lmstudio", "goose", "kiro"],
  );
  const wellFormed = (choice: Choice, where: string): void => {
    if (choice.action === "download" || choice.action === "deeplink") {
      assert.ok(choice.link && choice.button, where);
      assert.equal(choice.text ?? choice.steps, undefined, where);
    } else if (choice.action === "copy-prompt") assert.equal(choice.text, STARTER_PROMPT, where);
    else assert.ok(choice.steps && choice.steps.length > 0, where);
    const words = [choice.note, ...(choice.steps ?? []), choice.button ?? ""].join("\n");
    assert.doesNotMatch(words, DASHES, where);
    assert.doesNotMatch(words, /sign up|sign-up|api key|password|account/i, where);
    assert.ok(choice.note.split(/(?<=[.?!])\s/).length <= 3, `${where}: ${choice.note}`);
  };
  for (const client of kit.clients) {
    assert.ok(client.label && client.icon, client.id);
    wellFormed(client, client.id);
    wellFormed(client.fallback, `${client.id} fallback`);
    // A fallback is another way in, never the same link again.
    assert.notEqual(client.fallback.link ?? client.fallback.text ?? client.fallback.steps?.join(), client.link ?? client.text ?? client.steps?.join(), client.id);
    // Once Tukole is added, "start" opens the app with the first message typed in, by a link other than the first.
    if (client.start) assert.notEqual(client.start.link, client.link, client.id);
    if (client.start) assert.ok(client.start.label && ["q", "prompt", "text"].some((p) => promptIn(client.start!.link, p) === FIRST_MESSAGE), client.id);
  }
  // The terminal steps name apps the way init knows them.
  for (const step of kit.clients.flatMap((c) => [...(c.steps ?? []), ...(c.fallback.steps ?? [])])) {
    for (const name of step.match(/--client [a-z-]+/g) ?? []) assert.ok((CLIENT_IDS as readonly string[]).includes(name.slice("--client ".length)), step);
  }
  assert.doesNotMatch(`${kit.short_description}\n${kit.long_description}`, DASHES);
});

test("the example page works without scripts, loads nothing from elsewhere and tracks nothing", () => {
  const kit = connectKit(VERSION);
  const page = connectPage(kit);
  const attribute = (url: string): string => url.replace(/&/g, "&amp;");
  for (const client of kit.clients) {
    assert.match(page, new RegExp(`data-client="${client.id}"`));
    if (client.link) assert.ok(page.includes(`href="${attribute(client.link)}"`), client.id);
    if (client.fallback.link) assert.ok(page.includes(`href="${attribute(client.fallback.link)}"`), client.id);
  }
  assert.ok(page.includes(`href="${attribute(kit.back_to_claude.link)}"`));
  assert.ok(page.includes(`href="${attribute(kit.back_to_claude.fallback)}"`));
  assert.equal(page.match(/<details class="fallback">/g)?.length, kit.clients.length);
  // Text to copy sits in a box that can be selected by hand; the Copy button only appears with scripts on.
  assert.ok(page.includes(kit.setup_for_agents.text));
  assert.match(page, /<button type="button" class="copy" hidden>/);
  assert.doesNotMatch(page, /<script[^>]+src=|<img|<iframe|@import|url\(http/i);
  assert.deepEqual(page.match(/<link [^>]*>/g), ['<link rel="stylesheet" href="connect.css">']);
  assert.doesNotMatch(page, /analytics|gtag|tracking|beacon|cookie|fetch\(/i);
  assert.doesNotMatch(read("website/connect.css"), /url\(\s*["']?https?:|@import/i);
});

test("commands in the kit are marked as code, and the page shows them as code that does not wrap", () => {
  const kit = connectKit(VERSION);
  const steps = kit.clients.flatMap((c) => [...(c.steps ?? []), ...(c.fallback.steps ?? [])]);
  // Every command, option and pinned version sits inside backticks, never in the running words around them.
  for (const step of steps) {
    const outside = step.replace(/`[^`]+`/g, "");
    assert.doesNotMatch(outside, /\bnpx\b|--[a-z]|tukole-mcp@/, step);
  }
  assert.ok(steps.includes("Open a terminal and run: `npx -y tukole-mcp init --client codex`"));
  assert.ok(steps.some((s) => s.includes("the arguments to `-y tukole-mcp@1.2.3`")));

  const page = connectPage(kit);
  assert.ok(page.includes("<li>Open a terminal and run: <code>npx -y tukole-mcp init --client codex</code></li>"));
  assert.ok(page.includes("<code>-y tukole-mcp@1.2.3</code>"));
  assert.doesNotMatch(page, /`/);
  // In the stylesheet, code keeps to one line and scrolls sideways in its own box when the screen is narrow.
  const rule = read("website/connect.css").match(/(?:^|\n)code\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /white-space:\s*pre;/);
  assert.match(rule, /overflow-x:\s*auto;/);
  assert.match(rule, /max-width:\s*100%;/);
});

test("one first message everywhere: start a new chat and type Start Tukole", () => {
  const kit = connectKit(VERSION);
  assert.equal(FIRST_MESSAGE, START_PROMPT.title);
  const claude = kit.clients.find((c) => c.id === "claude")!;
  assert.match(claude.note, /then start a new chat and type "Start Tukole"\.$/);
  assert.match(claude.fallback.steps!.at(-1)!, /^Click Install, then start a new chat and type "Start Tukole"\.$/);
  assert.match(connectPage(kit), /Added\? <a href="claude:[^"]+">Back to Claude<\/a>, then send &quot;Start Tukole&quot;, which is typed in for you\./);

  const manifest = JSON.parse(read("mcpb/manifest.json")) as { long_description: string };
  assert.match(manifest.long_description, /Start a new chat and type "Start Tukole"\./);
  for (const name of ["README.md", "SETUP.md"]) {
    const text = read(name);
    assert.match(text, /start a new chat and type \*\*Start Tukole\*\*/i, name);
    // Not "then ask: Start Tukole", "type: Start Tukole" or any other way of putting it.
    for (const line of text.split("\n").filter((l) => l.includes("Start Tukole**") && !l.startsWith("**Start Tukole**"))) {
      assert.match(line, /start a new chat and type \*\*Start Tukole\*\*/i, `${name}: ${line}`);
    }
  }
});

test("the plugin names the hosts Tukole reaches, spelled as Claude Code reads them, every board's among them", () => {
  const host = /^(\*\.)?([a-z0-9-]+\.)+[a-z]{2,}$/;
  for (const name of NETWORK_HOSTS) assert.match(name, host, name);
  assert.equal(new Set(NETWORK_HOSTS).size, NETWORK_HOSTS.length);
  assert.deepEqual(pluginManifest(VERSION).network, { hosts: NETWORK_HOSTS });
  const covered = (name: string): boolean => NETWORK_HOSTS.some((h) => h === name || (h.startsWith("*.") && name.endsWith(h.slice(1))));

  // Every address the job search and web search code reads that names a fixed host, or a host under a board's
  // domain, and every domain the web search looks for job pages on.
  const source = ["src/jobs/", "src/web/"]
    .flatMap((folder) =>
      readdirSync(new URL(folder, root), { recursive: true })
        .map(String)
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
        .map((f) => readFileSync(new URL(`${folder}${f}`, root), "utf8")),
    )
    .join("\n");
  const fixed = [...source.matchAll(/["'`]https:\/\/([a-z0-9.-]+\.[a-z]{2,})[/"'`?]/g)].map((m) => m[1]!);
  const underBoard = [...source.matchAll(/`https:\/\/\$\{[a-z]+\}\.([a-z0-9.-]+\.[a-z]{2,})\//g)].map((m) => `board.${m[1]}`);
  const searched = SEARCH_DOMAINS.flat();
  assert.ok(fixed.length > 15 && underBoard.length > 5, `${fixed.length} ${underBoard.length}`);
  const missing = `is not in NETWORK_HOSTS (src/cli/connect-kit.ts): add it, then run npm run kit`;
  for (const name of [...fixed, ...underBoard]) assert.ok(covered(name), `${name} ${missing}`);
  for (const name of searched) assert.ok(covered(name) || covered(`jobs.${name}`), `${name} ${missing}`);
});

test("the Claude Code plugin: Tukole's server at this version, /tukole:start, and the skill", () => {
  const plugin = pluginManifest(VERSION);
  assert.equal(plugin.name, "tukole");
  assert.equal(plugin.version, VERSION);
  assert.deepEqual(plugin.mcpServers, { tukole: { command: "npx", args: ["-y", "tukole-mcp@1.2.3"] } });
  assert.deepEqual(plugin.commands, { start: { description: START_PROMPT.description, content: START_PROMPT.text } });
  assert.deepEqual(marketplace().plugins.map((p) => [p.name, p.source]), [["tukole", "./plugin"]]);
  // The icon, license, README and skill all live inside the self-contained plugin/ folder.
  assert.deepEqual(readFileSync(new URL(plugin.icon, new URL("plugin/", root))), readFileSync(new URL("assets/icon-512.png", root)));
  assert.equal(read("plugin/LICENSE"), read("LICENSE"));
  const readme = pluginReadme(VERSION);
  assert.match(readme, /## Privacy Policy/);
  assert.match(readme, /\/plugin install tukole --marketplace mathewisrich\/TukoleMCP/);
  assert.match(readme, new RegExp(`tukole-mcp@${VERSION.replace(/\./g, "\\.")}`));
  const outsideCode = readme.replace(/```[\s\S]*?```/g, "").trim().split(/\s+/).length;
  assert.ok(outsideCode >= 40, `expected >=40 words outside code blocks, got ${outsideCode}`);
  const skill = read("plugin/skills/tukole/SKILL.md");
  assert.match(skill, /^---\nname: tukole\ndescription: .+\n/);
});

test("the files in the repository are up to date (npm run kit)", () => {
  const { version } = JSON.parse(read("package.json")) as { version: string };
  for (const [name, text] of Object.entries(kitFiles(version))) assert.equal(read(name), text, `${name} is out of date: run npm run kit`);
});

test("SETUP.md and the skill keep the onboarding rules", () => {
  const setup = read("SETUP.md");
  const skill = read("plugin/skills/tukole/SKILL.md");
  for (const text of [setup, skill]) {
    assert.doesNotMatch(text, DASHES);
    assert.doesNotMatch(text, /\b(always use tukole|by default from now on|save (this|a) preference)\b/i);
  }
  // Every path a harness can take is there, with the init names it knows.
  for (const id of CLIENT_IDS) assert.ok(setup.includes(id), id);
  for (const path of ["claude plugin install tukole --marketplace mathewisrich/TukoleMCP", "npx -y tukole-mcp@latest init", "--dry-run", "releases/latest", "nodejs.org"]) {
    assert.ok(setup.includes(path), path);
  }
  // Verifying means a real setup call and one small search.
  assert.match(setup, /Call `setup`/);
  assert.match(setup, /`find_jobs` with .*`limit: 5`/);
  assert.match(setup, /Never ask for a password, an API key or an account/);
  assert.match(skill, /Call `submit_application` only when the user's latest message/);
  assert.match(skill, /Never ask for a password or key/);
});
