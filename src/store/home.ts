import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FACTS_TEMPLATE } from "./facts.ts";

/**
 * Tukole keeps everything in one visible folder on the user's own computer: ~/Documents/Tukole, or TUKOLE_HOME.
 * Nothing runs in the background and nothing is sent to a server. The user can open the folder, edit their
 * facts, back it up, or delete it.
 */
export interface Home {
  dir: string;
  /** The user's facts, in plain words they can edit. */
  factsFile: string;
  /** Saved jobs, applications, remembered form answers, resumes made and forms filled. */
  dbFile: string;
  resumesDir: string;
  /** Pictures of filled forms. */
  formsDir: string;
  /** Changes Tukole proposes to the facts file, waiting for the user's yes. */
  proposalsDir: string;
  /** Public data read from job boards, kept a short while so asking twice is quick. Safe to delete. */
  cacheDir: string;
}

export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env["TUKOLE_HOME"]?.trim();
  return fromEnv ? path.resolve(fromEnv) : path.join(os.homedir(), "Documents", "Tukole");
}

export function homePaths(dir: string): Home {
  return {
    dir,
    factsFile: path.join(dir, "facts.md"),
    dbFile: path.join(dir, "tukole.db"),
    resumesDir: path.join(dir, "resumes"),
    formsDir: path.join(dir, "forms"),
    proposalsDir: path.join(dir, "proposals"),
    cacheDir: path.join(dir, "cache"),
  };
}

const README = `This folder is Tukole's, on your own computer. Nothing here is sent to a server.

facts.md     Your facts. Edit it freely. Everything Tukole helps write for you traces back to a line in it.
             Lines marked private, and everything under a heading with "private" in it, never go to a model.
tukole.db    Saved jobs, applications, form answers you gave before, resumes made, forms filled (SQLite).
resumes/     Resume PDFs made for jobs.
forms/       Pictures of filled application forms, for you to look over before you say submit.
proposals/   Changes Tukole suggests to facts.md. Nothing in facts.md changes until you say yes.
cache/       Public job board data kept for a few minutes. Safe to delete at any time.

Delete the whole folder to remove everything Tukole kept.
`;

/** Makes the folder and its parts, and the facts file from the template when there is none. Returns what it made. */
export async function ensureHome(home: Home): Promise<{ made: string[] }> {
  const made: string[] = [];
  for (const dir of [home.dir, home.resumesDir, home.formsDir, home.proposalsDir, home.cacheDir]) {
    if (!existsSync(dir)) {
      await mkdir(dir, { recursive: true });
      made.push(dir);
    }
  }
  if (!existsSync(home.factsFile)) {
    await writeFile(home.factsFile, FACTS_TEMPLATE, { flag: "wx" }).catch(() => undefined);
    made.push(home.factsFile);
  }
  const readme = path.join(home.dir, "README.txt");
  if (!existsSync(readme)) await writeFile(readme, README, { flag: "wx" }).catch(() => undefined);
  return { made };
}
