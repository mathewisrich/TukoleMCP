import { DATES, readPlace } from "./import-heading.ts";
import { REMOTE } from "./places.ts";

/**
 * Text copied out of a PDF viewer, as people paste a resume into a chat: the lines as the page laid them out, and no
 * bullet marks. Each bullet is a line that starts a sentence, and a long one runs on to the next line. In a work or
 * projects section written that way, this tells the heading lines from the bullets, and joins each bullet's lines
 * back into one, word for word. Nothing is added or reworded.
 */

export interface PastedLine {
  text: string;
  bullet: boolean;
}

const wordCount = (line: string): number => line.split(/\s+/).filter(Boolean).length;
/** A full stop that ends a short form, not a sentence: "Inc.", "Ltd.", "U.S.". */
const SHORT_FORM = /\b(?:inc|ltd|co|corp|jr|sr|st|dr|vs|[a-z])\.$/i;
/** A line that ends a sentence: ".", "!", "?" or ":", maybe with a closing bracket or quote after. */
const endsSentence = (line: string): boolean => /[.!?:]["'’”)\]]*$/.test(line) && !SHORT_FORM.test(line);
/** A line too long, or too finished, to be a heading. */
const sentenceLike = (line: string): boolean => endsSentence(line) || wordCount(line) > 12;
/** A line that carries on the one above: it starts with a small letter ("catalog went"), not a name like "iOS". */
const CARRIES_ON = /^[a-z](?![A-Z])/;
/** The end of a line that a sentence runs on from: a comma, "and", "the", "to". */
const RUNS_ON =
  /(?:[,;&/(]|\b(?:and|or|but|nor|the|a|an|of|to|in|on|at|by|for|with|from|into|onto|as|than|that|which|who|whose|its|their|his|her|our|my|your|per|via|across|over|under|between|through|while|where|when|plus|including))$/;
/** Small words that may sit in a name written in capitals: "Bank of America", "Head of Sales". */
const SMALL = /^(?:of|and|the|at|for|in|on|de|du|la|le|von|van|der|&)$/;
/** The marks between a project's name and what it is built with: "Name | Go, Redis". */
const PROJECT_MARK = /\s(?:\||·|—|–)\s|\t/;

/**
 * A line that ends with its dates, maybe with the place after them: "Analyst Example Bank Jan 2025 to Present",
 * "Engineer, Acme 2019 - 2021, Austin, TX". A date that follows a small word is a bullet's ("in 2019"), not a heading's.
 */
function endsWithDates(line: string | undefined): boolean {
  if (line === undefined || endsSentence(line) || wordCount(line) > 20) return false;
  const last = [...line.matchAll(new RegExp(DATES.source, "gi"))].at(-1);
  if (!last) return false;
  const after = line
    .slice(last.index + last[0].length)
    .replace(/[|·•—–,()[\]]/g, " ")
    .trim();
  const place = readPlace(after);
  if (after !== "" && !REMOTE.test(after) && place?.replace(/\W/g, "") !== after.replace(/\W/g, "")) return false;
  return !/(?:^|\s)\p{Ll}[\p{L}'’-]*[\s(]*$/u.test(line.slice(0, last.index));
}

/** A short line of a heading: a title, a company, a place. Its words start with capitals. */
function headingPiece(line: string | undefined): boolean {
  if (line === undefined || wordCount(line) > 10 || endsSentence(line)) return false;
  if (readPlace(line) !== null) return true;
  return /^[\p{Lu}\d]/u.test(line) && line.split(/\s+/).every((w) => !/^\p{Ll}/u.test(w) || SMALL.test(w));
}

/** A project's heading: "Name | what it is built with", or a short name alone over its first bullet. */
function projectHeading(line: string, next: string | undefined): boolean {
  if (endsSentence(line) || wordCount(line) > 16) return false;
  const [name = "", ...rest] = line.split(PROJECT_MARK);
  if (rest.length > 0 && wordCount(name) <= 6) return true;
  return headingPiece(line) && wordCount(line) <= 6 && next !== undefined && sentenceLike(next);
}

/**
 * Whether line i starts an entry: a job's line with its dates ("Title Company Jan 2023 to Present"), or short lines
 * of a heading just above one ("Example Company Austin, TX" over "Analyst Jan 2023 to Present"); for a project, its
 * "Name | tools" line. The first line of a section starts one unless it reads as a sentence.
 */
function startsEntry(kind: "work" | "project", lines: readonly string[], i: number, first: boolean): boolean {
  const [line, next, after] = [lines[i]!, lines[i + 1], lines[i + 2]];
  if (kind === "project") return projectHeading(line, next) || (first && !sentenceLike(line));
  if (endsWithDates(line)) return true;
  if (headingPiece(line) && (endsWithDates(next) || (headingPiece(next) && endsWithDates(after)))) return true;
  return first && !sentenceLike(line);
}

/**
 * Reads a work or projects section copied out of a PDF viewer: its heading lines as they are, and its bullets, each
 * joined back into one line. A line joins the bullet above it when it starts with a small letter, or when the line
 * above did not end its sentence (".", "!", "?" or ":") in a resume whose bullets end with one. Lines that `keep` names
 * (a "Skills: ..." line) are passed on as they are. Null when the section has no sentences, so it is not of this kind.
 */
export function readPastedSection(lines: readonly string[], kind: "work" | "project", keep: (line: string) => boolean): PastedLine[] | null {
  const text = lines.map((l) => l.trim());
  if (!text.some((l, i) => wordCount(l) >= 6 && (endsSentence(l) || CARRIES_ON.test(text[i + 1] ?? "")))) return null;
  // Whether this writer ends a bullet with a full stop. Without one, only a comma or a word like "and" at a line's end
  // says that the bullet runs on.
  const stops = text.filter((l) => wordCount(l) >= 4 && endsSentence(l)).length;
  const fullStops = stops >= 2 && stops * 4 >= text.length;
  const out: PastedLine[] = [];
  let state: "start" | "heading" | "bullets" = "start";
  // Whether the line above is a bullet's, so this one may carry it on.
  let open = false;
  for (let i = 0; i < text.length; i++) {
    const line = text[i]!;
    const above = text[i - 1] ?? "";
    if (keep(line)) {
      out.push({ text: line, bullet: false });
      open = false;
      continue;
    }
    // A small letter after an unfinished line carries it on. After a finished one it may also start a project's name
    // ("queue-pilot | Go"), so the heading is looked for first.
    if (open && CARRIES_ON.test(line) && !endsSentence(above)) {
      out[out.length - 1]!.text += ` ${line}`;
      continue;
    }
    // Under a heading line, the next line is the heading's too (its place, its company) until a bullet starts. Where
    // bullets end with a full stop, any line that is not a sentence; where they do not, only a line shaped like one.
    const heading =
      state === "heading" ? headingPiece(line) || endsWithDates(line) || (fullStops && !sentenceLike(line)) : startsEntry(kind, text, i, state === "start");
    if (heading) {
      out.push({ text: line, bullet: false });
      state = "heading";
      open = false;
      continue;
    }
    if (open && (CARRIES_ON.test(line) || (!endsSentence(above) && (fullStops || RUNS_ON.test(above))))) {
      out[out.length - 1]!.text += ` ${line}`;
      continue;
    }
    out.push({ text: line, bullet: true });
    state = "bullets";
    open = true;
  }
  return out;
}
