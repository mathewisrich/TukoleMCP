import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { chromiumInstalled, installChromium } from "../browser/launch.ts";
import { resolveHome } from "../store/home.ts";
import { CLIENT_ALIASES, CLIENT_IDS, type ClientId } from "./clients.ts";
import { init, type InitDeps, type InitOptions } from "./init.ts";

/**
 * The tukole-mcp command when a person runs it: `init` and help. Unlike the server, which keeps standard output
 * for the MCP protocol, this talks to a person, so it writes to standard output.
 */

const VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

export const HELP = `Tukole: a job search that runs on your own computer.

Usage:
  npx -y tukole-mcp init               Add Tukole to the AI apps on this computer
  npx -y tukole-mcp init --uninstall   Take Tukole out of them again
  npx -y tukole-mcp                    Start Tukole's server (your AI app does this for you)

Options for init:
  --client <name>   Only this app, found or not. Use it more than once for more apps.
                    Names: ${CLIENT_IDS.join(", ")}
  --yes, -y         Make the changes without asking
  --dry-run         Only show what would change
  --browser         Also download Tukole's browser (about 380 MB, one time) without asking
  --uninstall       Take Tukole out instead of adding it

Other:
  --help, -h        Show this
  --version, -v     Show Tukole's version

There is no account and no key. Nothing is sent anywhere by this command; the browser is downloaded only if you say yes.
More: https://github.com/mathewisrich/TukoleMCP
`;

/** What the command line asks for, or why it cannot be read. */
export type Parsed = { command: "help" | "version" } | { command: "init"; options: InitOptions } | { command: "error"; message: string };

export function parseArgs(args: readonly string[]): Parsed {
  const [command, ...rest] = args;
  if (command === "help" || command === "--help" || command === "-h") return { command: "help" };
  if (command === "version" || command === "--version" || command === "-v") return { command: "version" };
  if (command !== "init") return { command: "error", message: `"${command ?? ""}" is not a Tukole command.` };
  const options: InitOptions = { yes: false, dryRun: false, uninstall: false, clients: [], browser: false };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    const [flag, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (flag === "--yes" || flag === "-y") options.yes = true;
    else if (flag === "--dry-run") options.dryRun = true;
    else if (flag === "--uninstall") options.uninstall = true;
    else if (flag === "--browser") options.browser = true;
    else if (flag === "--help" || flag === "-h") return { command: "help" };
    else if (flag === "--client") {
      const value = inline ?? rest[++i];
      if (value === undefined) return { command: "error", message: "--client needs an app name." };
      for (const name of value.split(",").map((n) => n.trim().toLowerCase()).filter(Boolean)) {
        const id = (CLIENT_IDS as readonly string[]).includes(name) ? (name as ClientId) : CLIENT_ALIASES[name];
        if (!id) return { command: "error", message: `"${name}" is not an app Tukole knows. Names: ${CLIENT_IDS.join(", ")}.` };
        if (!options.clients.includes(id)) options.clients.push(id);
      }
    } else return { command: "error", message: `"${arg}" is not an option of init.` };
  }
  return { command: "init", options };
}

/** A program's full path, found the way a shell finds it on PATH, or null. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const extensions = platform === "win32" ? (env["PATHEXT"] ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  for (const folder of (env["PATH"] ?? env["Path"] ?? "").split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = path.join(folder, `${name}${extension}`);
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
  }
  return null;
}

/** A yes-or-no question on the terminal; Enter takes the default. */
async function askOnTerminal(question: string, yesByDefault: boolean): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await terminal.question(`${question} ${yesByDefault ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
    return answer === "" ? yesByDefault : /^y(es)?$/.test(answer);
  } finally {
    terminal.close();
  }
}

/** The real computer, for init. */
export function realDeps(env: NodeJS.ProcessEnv = process.env): InitDeps {
  return {
    place: {
      platform: process.platform,
      home: os.homedir(),
      env,
      exists: existsSync,
      read: (file) => (existsSync(file) ? readFileSync(file, "utf8") : null),
    },
    version: VERSION,
    tukoleFolder: resolveHome(env),
    out: (text) => void process.stdout.write(text),
    ask: process.stdin.isTTY && process.stdout.isTTY ? askOnTerminal : null,
    findProgram: (name) => findOnPath(name, env),
    run: (program, args, input) => {
      // A .cmd program on Windows runs only through the shell. The arguments are plain words, so nothing needs quoting.
      const shell = /\.(cmd|bat)$/i.test(program);
      const result = spawnSync(shell ? `"${program}"` : program, args, { input, encoding: "utf8", shell, env, timeout: 60_000 });
      return { ok: result.status === 0, output: `${result.stderr ?? ""}${result.stdout ?? ""}` || (result.error?.message ?? "") };
    },
    browser: { installed: () => chromiumInstalled(env), install: installChromium },
    now: () => new Date(),
  };
}

/** Runs the command line and returns its exit code. A mistake in how it was run is told on `errors`. */
export async function runCli(args: readonly string[], deps: InitDeps = realDeps(), errors: (text: string) => void = (text) => void process.stderr.write(text)): Promise<number> {
  const parsed = parseArgs(args);
  switch (parsed.command) {
    case "help":
      deps.out(HELP);
      return 0;
    case "version":
      deps.out(`${deps.version}\n`);
      return 0;
    case "error":
      errors(`${parsed.message}\n\n${HELP}`);
      return 2;
    case "init":
      return init(parsed.options, deps);
  }
}
