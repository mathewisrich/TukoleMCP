import { realpathSync, statSync, type Stats } from "node:fs";
import path from "node:path";
import { homePaths } from "./home.ts";

/**
 * Which file on this machine import_profile may read. It reads a resume and shows a preview of it to the model, so a
 * page that tricks the model into asking for another file must not get a private one into the chat. A file is read
 * only when it is a resume's kind of file (.pdf, .md or .txt), not too large, not hidden, and either inside the
 * user's Tukole folder, Documents, Desktop or Downloads, or named in the user's own words. Wherever it is, nothing
 * under a hidden folder (~/.ssh, ~/.aws, ~/.config), the system's folders, ~/Library (keychains, mail, app data;
 * iCloud Drive excepted) or AppData is read, and neither is a file whose name says it holds secrets, nor the
 * user's facts file or the drafts and copies of it Tukole keeps: those hold the lines the user marked private. Links
 * are followed first, and the rules apply to where they lead, by the names the disk gives them: on a Mac or Windows,
 * where "~/LIBRARY" opens ~/Library, it is judged as ~/Library.
 */

export const MAX_PDF_BYTES = 15 * 1024 * 1024;
export const MAX_TEXT_BYTES = 1024 * 1024;

const PDF = /\.pdf$/i;
const TEXT = /\.(?:md|markdown|txt|text)$/i;
/** Names of files that hold secrets, not a resume. */
const SECRET_NAME = /pass(?:word|wd|phrase)|secret|credential|private[ _-]?key|seed[ _-]?phrase|recovery[ _-]?(?:codes?|keys?|phrase)|backup[ _-]?codes?|api[ _-]?keys?|access[ _-]?tokens?|auth[ _-]?tokens?/i;
/** The system's own folders, and the ones it keeps accounts, logs and databases in: never the place for a resume. */
const SYSTEM_DIRS = [
  "/etc", "/private/etc", "/System", "/Library", "/usr", "/bin", "/sbin", "/dev", "/proc", "/sys", "/boot", "/root",
  "/var/root", "/private/var/root", "/var/db", "/private/var/db", "/var/log", "/private/var/log", "/var/lib",
];

export interface ImportPlaces {
  /** The user's home folder. */
  homeDir: string;
  /** The user's Tukole folder. */
  tukoleDir: string;
}

export type ImportFile = { ok: true; path: string; kind: "pdf" | "text" } | { ok: false; why: string };

const no = (why: string): ImportFile => ({ ok: false, why });

/** The path with links followed and each name as the disk spells it, or the path as it is when it does not exist. */
const real = (place: string): string => {
  try {
    return realpathSync.native(place);
  } catch {
    return path.resolve(place);
  }
};

/** The part of `file` inside `dir`, or null when it is not inside. */
const inside = (dir: string, file: string): string | null => {
  const rel = path.relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : null;
};

const hidden = (rel: string): boolean => rel.split(path.sep).some((part) => part.startsWith("."));

/**
 * Whether the user's words name this file: its full path as given, or its file name. The words are the user's own
 * message, as they wrote it.
 */
function named(given: string, full: string, words: string): boolean {
  const said = words.toLowerCase();
  return [given, full, path.basename(full)].some((name) => name.trim().length >= 3 && said.includes(name.trim().toLowerCase()));
}

/** Why a file outside the usual folders may not be read even when the user names it, or null. */
function offLimits(file: string, homeDir: string): string | null {
  const fromHome = inside(homeDir, file);
  if (fromHome !== null) {
    const [first, second] = fromHome.split(path.sep);
    if (first === "Library" && second !== "Mobile Documents") return "it is in ~/Library, where apps keep keychains, mail and their data";
    if (fromHome.split(path.sep).includes("AppData")) return "it is in AppData, where apps keep their data";
  }
  if (SYSTEM_DIRS.some((dir) => file === dir || inside(dir, file) !== null)) return "it is in one of the system's own folders";
  return null;
}

/**
 * Checks a path the model passed to import_profile. `usersWords` is the user's own message naming the file, when
 * the model passed one; a file outside the usual folders is read only when those words name it.
 */
export function checkImportFile(file: string, places: ImportPlaces, usersWords = ""): ImportFile {
  const given = file.trim();
  const full = path.resolve(given.replace(/^~(?=$|[\\/])/, places.homeDir));
  const kind = PDF.test(full) ? "pdf" : TEXT.test(full) ? "text" : null;
  if (kind === null) return no(`${full} was not read: Tukole reads a resume only from a .pdf, .md or .txt file. Save it as one of those, or paste its text`);
  let stat: Stats;
  try {
    stat = statSync(full);
  } catch {
    return no(`There is no file at ${full}`);
  }
  if (!stat.isFile()) return no(`${full} is not a file`);
  const target = real(full);
  if (SECRET_NAME.test(path.basename(full)) || SECRET_NAME.test(path.basename(target))) return no(`${full} was not read: its name says it holds passwords or keys, not a resume`);
  const max = kind === "pdf" ? MAX_PDF_BYTES : MAX_TEXT_BYTES;
  if (stat.size > max) {
    return no(`${full} was not read: it is ${(stat.size / 1024 / 1024).toFixed(1)} MB, and Tukole reads a resume ${kind === "pdf" ? "PDF" : "text file"} of up to ${max / 1024 / 1024} MB. Paste its text instead`);
  }
  const hiddenFile = `${full} was not read: it is a hidden file or in a hidden folder, where keys and settings are kept`;
  if (path.basename(full).startsWith(".")) return no(hiddenFile);

  // The facts file and Tukole's drafts and copies of it hold the user's private lines, which an import would show.
  const own = homePaths(places.tukoleDir);
  if (target === real(own.factsFile) || inside(real(own.proposalsDir), target) !== null) {
    return no(`${full} was not read: it is the user's facts file, or Tukole's copy of it, which holds the lines they marked private. get_profile_facts shows what of it may be shown`);
  }

  // The rules apply to where links lead: a link on the Desktop to a file in ~/.ssh is a file in ~/.ssh.
  const roots = [places.tukoleDir, ...["Documents", "Desktop", "Downloads"].map((dir) => path.join(places.homeDir, dir))].map(real);
  const inRoot = roots.map((root) => inside(root, target)).find((rel) => rel !== null) ?? null;
  if (inRoot !== null) return hidden(inRoot) ? no(hiddenFile) : { ok: true, path: target, kind };

  if (hidden(target)) return no(hiddenFile);
  const why = offLimits(target, real(places.homeDir));
  if (why) return no(`${full} was not read: ${why}`);
  if (!named(given, full, usersWords)) {
    return no(
      `${full} was not read: it is outside the user's Tukole folder, Documents, Desktop and Downloads, and the user's own words do not name it. ` +
        "Ask the user to move it into one of those folders, or pass their message naming the file in users_message",
    );
  }
  return { ok: true, path: target, kind };
}
