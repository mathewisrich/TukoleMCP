import { accessSync, constants, copyFileSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { folderProblem } from "../server/folder-problem.ts";
import { CODEX_LIMITS, clientsFor, installed, jsonEntry, launchCommand, type Client, type ClientId, type Place } from "./clients.ts";
import { jsonServer, removeJsonServer, removeTomlServer, setJsonServer, setTomlServer, tomlTable, type Edit } from "./config-files.ts";
import { STARTER_PROMPT } from "./starter.ts";

/**
 * `tukole-mcp init`: adds Tukole to the AI apps on this computer. It finds the apps, shows what it will change, asks
 * once, copies each file it edits, and changes only Tukole's own entry. Then it offers to download Tukole's
 * browser and prints the words to paste into the app to begin.
 *
 * It sends nothing anywhere and counts nothing. The only download is the browser, and only on a yes.
 */

export interface InitOptions {
  /** Make the changes without asking. */
  yes: boolean;
  /** Only show what would change. */
  dryRun: boolean;
  /** Take Tukole out instead of adding it. */
  uninstall: boolean;
  /** Only these apps, found or not. Empty: every app that is installed. */
  clients: ClientId[];
  /** Download the browser without asking. */
  browser: boolean;
}

export interface InitDeps {
  place: Place;
  /** This package's version: apps are set to start exactly this one. */
  version: string;
  /** Where the user's Tukole folder is, for the check that it can be written. */
  tukoleFolder: string;
  out: (text: string) => void;
  /** Asks a yes-or-no question. Null when there is no one to ask, as when an agent runs this without a terminal. */
  ask: ((question: string, yesByDefault: boolean) => Promise<boolean>) | null;
  /** A program's full path when it is installed, else null. */
  findProgram: (name: string) => string | null;
  /** Runs a program and says whether it worked, with what it printed. */
  run: (program: string, args: string[], input?: string) => { ok: boolean; output: string };
  browser: { installed: () => boolean; install: (progress: (line: string) => void) => Promise<void> };
  now: () => Date;
}

type Action = "add" | "update" | "ready" | "remove" | "absent" | "cannot";

interface Step {
  client: Client;
  action: Action;
  /** The edited file text, for apps set up through their file. */
  text?: string;
  /** On --uninstall: the file held nothing but Tukole, so it is deleted rather than left with an empty list. */
  deleteFile?: true;
  /** Why the file is left alone, for "cannot". */
  why?: string;
  /** The app's own program, when it is used instead of editing the file. */
  program?: string;
  /** The file as it was read when the change was planned: if the app saves it while the user decides, nothing is written. */
  before?: string | null;
}

const SERVER = "tukole";
const KEY = "mcpServers";
const SAYS: Record<Action, string> = {
  add: "add Tukole",
  update: "update Tukole",
  ready: "already set up",
  remove: "take Tukole out",
  absent: "Tukole is not in it",
  cannot: "left alone",
};

/** Runs init and returns the exit code: 0 done, 1 not done, 2 a mistake in how it was run. */
export async function init(options: InitOptions, deps: InitDeps): Promise<number> {
  const { place, out } = deps;
  const spec = `tukole-mcp@${deps.version}`;
  const all = clientsFor(place);
  const chosen = options.clients.length > 0 ? all.filter((c) => options.clients.includes(c.id)) : all.filter((c) => installed(c, place));
  const shown = (file: string): string => (file.startsWith(place.home) ? `~${file.slice(place.home.length)}` : file);

  out(options.uninstall ? "Taking Tukole out of your AI apps\n\n" : "Tukole setup\n\nTukole runs on this computer. There is no account to make, nothing to sign in to and no key to enter.\n\n");

  if (chosen.length === 0) {
    out(
      "No AI app that Tukole can set up was found on this computer.\n" +
        "Install the Claude app from https://claude.ai/download, open it once, then run this again.\n" +
        `To set up an app anyway, name it: --client ${all.map((c) => c.id).join(", ")}\n`,
    );
    return 1;
  }

  const steps = chosen.map((client) => plan(client, options.uninstall, spec, deps));
  const width = Math.max(...steps.map((s) => s.client.label.length)) + 3;
  out(options.clients.length > 0 ? "Apps:\n" : "Apps found on this computer:\n");
  for (const step of steps) out(`  ${step.client.label.padEnd(width)}${SAYS[step.action].padEnd(22)}${shown(step.client.file)}\n`);
  const leftAlone = steps.filter((s) => s.action === "cannot");
  for (const step of leftAlone) out(`\n${byHand(step, options.uninstall, spec, place.platform, shown)}`);

  const changing = steps.filter((s) => s.action === "add" || s.action === "update" || s.action === "remove");
  if (changing.length > 0) {
    out(
      "\nOnly Tukole's entry changes: your other servers and settings stay as they are. " +
        "Each file is copied first, to a file next to it whose name ends in .tukole-backup and the date.\n",
    );
    if (changing.some((s) => s.deleteFile)) out("A file that holds nothing but Tukole is deleted instead, since nothing of yours is in it.\n");
  }

  if (options.dryRun) {
    out("\nNothing was changed: this was a dry run.\n");
    if (!options.uninstall && !deps.browser.installed()) out(`Tukole would also offer to download its own browser (about 380 MB, one time).\n`);
    return 0;
  }

  const done: Step[] = [];
  // Done only when every app was set up: one left alone or one that failed needs the person.
  const finished = (): number => (done.length < changing.length || steps.some((s) => s.action === "cannot") ? 1 : 0);
  if (changing.length > 0) {
    const question = options.uninstall ? "Take Tukole out of these apps?" : "Add Tukole to these apps?";
    let go = options.yes;
    if (!go && deps.ask) go = await deps.ask(`\n${question}`, true);
    else if (!go) {
      out(`\nNothing was changed. To make these changes without being asked, run: npx -y ${spec} init${options.uninstall ? " --uninstall" : ""} --yes\n`);
      return 1;
    }
    if (!go) {
      out("\nNothing was changed.\n");
      return 1;
    }
    out("\n");
    for (const step of changing) {
      const failure = apply(step, spec, deps);
      out(`  ${step.client.label.padEnd(width)}${failure ?? outcome(step)}\n`);
      if (failure === null) done.push(step);
    }
    if (done.length < changing.length) out("\nSome apps were not changed; the lines above say why.\n");
  } else if (leftAlone.length > 0) {
    out("\nNothing was changed. The lines above say what to do by hand.\n");
  } else {
    out(options.uninstall ? "\nTukole is not in any of these apps, so nothing was changed.\n" : "\nTukole is already set up in these apps, so nothing was changed.\n");
  }

  if (options.uninstall) {
    out(
      `\nYour Tukole folder (${shown(deps.tukoleFolder)}) and Tukole's browser were left as they are. ` +
        "To remove what Tukole kept for you, delete that folder.\n",
    );
    return finished();
  }

  const folder = folderCheck(deps.tukoleFolder);
  if (folder) out(`\n${folder}\n`);
  await offerBrowser(options, deps);

  const ready = steps.filter((s) => s.action === "ready");
  if (done.length + ready.length > 0) {
    out("\nWhat to do now:\n");
    for (const step of done) out(`  ${step.client.label}: ${step.client.reload[0]!.toLowerCase()}${step.client.reload.slice(1)}, so it loads Tukole.\n`);
    out(done.length > 0 ? "  Then paste this into a new chat:\n\n" : "  Paste this into a new chat:\n\n");
    out(`${wrap(STARTER_PROMPT, 76).map((l) => `     ${l}`).join("\n")}\n`);
  }
  return finished();
}

/** What init will do for one app. It only reads here. */
function plan(client: Client, uninstall: boolean, spec: string, deps: InitDeps): Step {
  const { place } = deps;
  const text = place.read(client.file);
  const program = client.program ? (deps.findProgram(client.program) ?? undefined) : undefined;
  if (program) {
    // The app's own program makes the change; the file is only read, to see what is there now.
    const entry = jsonEntry(client, place.platform, spec);
    const now = jsonServer(text, KEY, SERVER);
    const same = now !== undefined && Object.entries(entry).every(([k, v]) => JSON.stringify(now[k]) === JSON.stringify(v));
    const action: Action = uninstall ? (now ? "remove" : "absent") : !now ? "add" : same ? "ready" : "update";
    return { client, action, program };
  }
  const edit: Edit =
    client.format === "toml"
      ? uninstall
        ? removeTomlServer(text, SERVER)
        : setTomlServer(text, SERVER, launchCommand(place.platform, spec), CODEX_LIMITS)
      : uninstall
        ? removeJsonServer(text, KEY, SERVER)
        : setJsonServer(text, KEY, SERVER, jsonEntry(client, place.platform, spec));
  if (edit.kind === "unreadable") return { client, action: "cannot", why: edit.why };
  if (edit.kind === "unchanged") return { client, action: uninstall ? "absent" : "ready" };
  // A file left with nothing in it was most likely made by init in the first place: take it away whole.
  if (edit.was === "removed" && edit.empty) return { client, action: "remove", deleteFile: true };
  return { client, action: edit.was === "added" ? "add" : edit.was === "updated" ? "update" : "remove", text: edit.text, before: text };
}

/** What a change did, once it is made. */
const outcome = (step: Step): string =>
  step.deleteFile ? "taken out, and its file deleted" : step.action === "add" ? "added" : step.action === "update" ? "updated" : "taken out";

/** Makes one change. Returns null when it worked, else what went wrong in a few plain words. */
function apply(step: Step, spec: string, deps: InitDeps): string | null {
  const { client } = step;
  if (step.program) {
    const run = (args: string[], input?: string): { ok: boolean; output: string } => deps.run(step.program!, args, input);
    // Fields the user added, such as env, are kept: the new entry is laid over what was there.
    const entry = { ...jsonServer(deps.place.read(client.file), KEY, SERVER), ...jsonEntry(client, deps.place.platform, spec) };
    if (step.action !== "add") {
      const removed = run(["mcp", "remove", "--scope", "user", SERVER]);
      if (!removed.ok) return `not changed: ${firstLine(removed.output)}`;
      if (step.action === "remove") return null;
    }
    const added = run(["mcp", "add-json", "--scope", "user", SERVER, "-"], JSON.stringify(entry));
    return added.ok ? null : `not changed: ${firstLine(added.output)}`;
  }
  try {
    if (step.before !== undefined && deps.place.read(client.file) !== step.before) {
      return "not changed: the app saved this file while you were deciding. Run this again to see the change as it is now";
    }
    if (step.deleteFile) {
      // Nothing of the user's is in it, so there is nothing to copy first.
      rmSync(client.file, { force: true });
      return null;
    }
    // A settings file kept elsewhere and linked here (as people who keep dotfiles do) is edited where it really is,
    // so the link stays a link.
    const target = existsSync(client.file) ? realpathSync(client.file) : client.file;
    mkdirSync(path.dirname(target), { recursive: true });
    let mode = 0o644;
    if (existsSync(target)) {
      mode = statSync(target).mode & 0o777;
      backUp(target, deps.now());
    }
    // Written beside the file and then moved over it, so the app never reads half a file.
    const temporary = `${target}.tukole-${process.pid}.tmp`;
    writeFileSync(temporary, step.text!, { mode });
    renameSync(temporary, target);
    return null;
  } catch (err) {
    return `not changed: ${folderProblem(err) ?? firstLine(err instanceof Error ? err.message : String(err))}`;
  }
}

/** What to do by hand for a file init leaves alone: the lines to add, or the entry to delete. */
function byHand(step: Step, uninstall: boolean, spec: string, platform: NodeJS.Platform, shown: (file: string) => string): string {
  const { client } = step;
  const leftAlone = `${client.label}: ${shown(client.file)} was left alone because ${step.why}.`;
  if (uninstall) return `${leftAlone} To take Tukole out by hand, delete ${client.format === "toml" ? `its [mcp_servers.${SERVER}] table` : `its "${SERVER}" entry`}.\n`;
  const snippet =
    client.format === "toml"
      ? tomlTable(SERVER, { ...launchCommand(platform, spec), ...CODEX_LIMITS }).join("\n")
      : JSON.stringify({ [KEY]: { [SERVER]: jsonEntry(client, platform, spec) } }, null, 2);
  return `${leftAlone} To add Tukole by hand, put this in it:\n\n${snippet}\n`;
}

/** A warning when the Tukole folder cannot be written, found by looking at the nearest folder that is there. */
function folderCheck(folder: string): string | null {
  let at = folder;
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  try {
    accessSync(at, constants.W_OK);
    return null;
  } catch (err) {
    return folderProblem(Object.assign(err as object, { path: folder }));
  }
}

async function offerBrowser(options: InitOptions, deps: InitDeps): Promise<void> {
  const { out } = deps;
  if (deps.browser.installed()) {
    out("\nTukole's browser is already downloaded.\n");
    return;
  }
  out("\nTukole's own browser makes resume PDFs and fills in application forms. Finding jobs works without it.\n");
  let go = options.browser;
  if (!go && deps.ask) go = await deps.ask("Download it now? It is about 380 MB, one time.", true);
  if (!go) {
    out("Not downloaded. When you start, your AI app will offer to download it when it is needed.\n");
    return;
  }
  out("Downloading Tukole's browser. This can take a few minutes.\n");
  try {
    await deps.browser.install((line) => out(`  ${line}\n`));
    out("Tukole's browser is downloaded.\n");
  } catch (err) {
    out(`The download did not finish (${firstLine(err instanceof Error ? err.message : String(err))}). Check the internet connection and run this again, or let your AI app download it later.\n`);
  }
}

/** Copies a file to one beside it before it is edited, never over an earlier copy made in the same second. */
function backUp(file: string, now: Date): void {
  const name = `${file}.tukole-backup-${backupStamp(now)}`;
  for (let n = 1; ; n++) {
    try {
      copyFileSync(file, n === 1 ? name : `${name}-${n}`, constants.COPYFILE_EXCL);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
}

/** The date and time in a backup's name, as the clock on this computer shows it: 2026-12-11T21-12-34. */
export function backupStamp(date: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}-${two(date.getMinutes())}-${two(date.getSeconds())}`;
}

const firstLine = (text: string): string => text.trim().split(/\r?\n/)[0]?.slice(0, 200) || "no reason given";

/** Text broken into lines of at most `width` characters, at spaces. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(" ")) {
    if (current !== "" && current.length + 1 + word.length > width) {
      lines.push(current);
      current = word;
    } else current = current === "" ? word : `${current} ${word}`;
  }
  if (current !== "") lines.push(current);
  return lines;
}
