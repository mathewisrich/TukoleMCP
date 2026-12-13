import { cityIn, cityOf, REMOTE, regionOf } from "./places.ts";

/**
 * Reading the heading of one role or school on a resume: the lines above its bullets, such as
 * "Senior Financial Analyst, Lakeshore Health Partners, Chicago, IL" and "March 2017 - Present". The heading is cut
 * into its pieces at the marks between them (commas, "|", dashes, tabs, wide gaps), and each piece is given the job
 * it plainly has: the dates, the place, the job title or degree, the company or school. Nothing is added or reworded.
 *
 * Where the pieces do not say which is which, the reader keeps the words as they were written and says what the user
 * should check, rather than guess. "Harbor Foods, Wetherby" could be a company and its town or one long name, so it
 * stays whole as the company and the entry is marked.
 */

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
/** One point in time: "2019", "March 2017", "Mar. 2017", "March, 2017", "Mar-2019", "Summer 2021", "03/2019", "03.2019". */
const WHEN = `(?:(?:${MONTH}|spring|summer|fall|autumn|winter)(?:,?\\s+|-))?(?:19|20)\\d{2}|\\d{1,2}[/.](?:19|20)\\d{2}`;
/** The end of a job held now: "Present", "Current", and "Till date" or "Date" as Indian and Nigerian resumes write it. */
const NOW = "present|current|now|today|ongoing|till date|to date|date";
/** A resume's dates: a range ("Jan 2023 - Present", "2015 to 2019"), "Since 2020", or one point. */
export const DATES = new RegExp(`(?:${WHEN})\\s*(?:-|–|—|−|\\bto\\b|\\buntil\\b|\\btill\\b)\\s*(?:(?:${WHEN})|(?:${NOW})\\b)|\\bsince\\s+(?:${WHEN})|${WHEN}`, "i");

/** The words of a job title, in offices, hospitals, schools, shops and on sales floors as well as in tech. */
const TITLE_NOUNS =
  "engineer|developer|scientist|manager|intern|lead|founder|co-?founder|researcher|analyst|designer|architect|consultant|director|head|officer|assistant|associate|specialist|fellow|teacher|instructor|tutor|administrator|technician|programmer|cto|ceo|cfo|coo|vp|president|accountant|bookkeeper|auditor|controller|comptroller|treasurer|cashier|teller|clerk|banker|underwriter|actuary|economist|planner|buyer|merchandiser|representative|rep|agent|executive|salesperson|advisor|adviser|broker|nurse|midwife|practitioner|physician|therapist|pharmacist|paramedic|technologist|sonographer|radiographer|caregiver|carer|aide|attendant|receptionist|secretary|coordinator|co-?ordinator|supervisor|superintendent|principal|headteacher|headmaster|headmistress|lecturer|professor|educator|counsell?or|librarian|paraprofessional|trainer|coach|recruiter|generalist|owner|proprietor|operator|foreman|worker|keyholder|stocker|barista|server|chef|cook|driver|courier|volunteer|apprentice|trainee|registrar|matron|member of technical staff|team member|crew member";
export const TITLE_WORDS = new RegExp(`\\b(?:${TITLE_NOUNS})\\b`, "i");
const ENDS_AS_TITLE = new RegExp(`\\b(?:${TITLE_NOUNS})$`, "i");
export const SCHOOL_WORDS = /\b(university|college|institute|school|academy|polytechnic|universit[éeà])\b/i;
export const DEGREE_WORDS =
  /\b(bachelor|master|ph\.?\s?d|doctor|b\.?\s?s\.?c?|m\.?\s?s\.?c?|b\.?\s?a\.?|m\.?\s?a\.?|a\.?\s?s\.?|b\.?\s?eng|m\.?\s?eng|mba|associate|diploma|certificate|degree|minor|major|b\.?\s?tech|m\.?\s?tech|b\.?\s?com|m\.?\s?com|bba|bca|mca|b\.?\s?ed|m\.?\s?ed|bsn|msn|adn|llb|llm|hnd|ond|nce|pgce|pgde|mbbs|b\.?\s?pharm|mph)\b/i;
/** Words that end a company's name and never a city's: "Lakeshore Health Partners", "Example Mart Limited". */
const ORG_WORDS =
  /\b(inc|llc|ltd|limited|plc|llp|corp|corporation|company|co|group|holdings|partners|associates|bank|bancorp|hospital|clinic|health|healthcare|trust|foundation|council|authority|ministry|department|agency|services|solutions|systems|technologies|technology|labs|laboratories|foods|stores?|mart|supermarket|insurance|cooperative|co-op|union|consulting|capital|international|industries|enterprises|pharmacy|centre|center|network|media|logistics|energy|financial|finance|credit|investments|properties|realty|retail|supply|supplies|global|nhs|pvt)\b\.?$/i;
/** What a school heading says of a degree that is not a place: "First Class Honours", "Minor in Mathematics". */
const HONOURS = /\b(class|honou?rs|hons|division|distinction|merit|minor|major|gpa|cgpa|cum laude|dean'?s list|upper|lower)\b/i;
/** Endings of a company's name written after a comma: "Acme, Inc.", "Example Foods, Ltd". */
const COMPANY_ENDING = /^(?:inc|llc|l\.l\.c|ltd|limited|plc|llp|lp|corp|co|gmbh|pvt\.? ltd|pty\.? ltd|s\.?a|n\.?a|ag|bv|nv)\.?$/i;
/** Words that join a name to more of it, so a city is not cut off after them ("University of", "Bank of"). */
const JOINING = /^(?:of|at|the|and|&|for|de|du|la|le|in|on|upon|von|van|der)$/i;
/** How a job was held, which belongs with its title: "Staff Nurse, Part-time". */
const EMPLOYMENT = /^\(?(?:full[- ]time|part[- ]time|contract|temporary|temp|seasonal|permanent|locum|agency|bank|internship|volunteer|freelance|per diem|prn)\)?$/i;
/** A postcode after a place: a ZIP ("IL 62701"), a Canadian, British or Indian code. It is left off the place. */
const POSTCODE = /\s*[-–]?\s*(?:\d{5}(?:-\d{4})?|\d{6}|\d{3}\s\d{3}|[A-Z]\d[A-Z]\s?\d[A-Z]\d|[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2})$/;

/** The marks between the pieces of a heading. A work heading also splits at "at" ("Teacher at Example School"). */
const MARKS = /\s*(?:\||·|•|—|–|\s-\s|\t|\s{2,})\s*/;
const WORK_MARKS = /\s*(?:\||·|•|—|–|\s-\s|\t|\s{2,}|\bat\b)\s*/;

export type HeadingKind = "work" | "education";

export interface HeadingRead {
  /** The job title, or for a school the degree. */
  role: string;
  /** The company, or the school. */
  org: string;
  dates: string;
  place: string;
  /** What the reader was not sure of, one plain sentence each, for the user to check. Empty when it was sure. */
  check: string[];
}

const isRole = (kind: HeadingKind, piece: string): boolean =>
  kind === "work" ? TITLE_WORDS.test(piece) : DEGREE_WORDS.test(piece) && !SCHOOL_WORDS.test(piece);

/** How much a piece reads as a job title: 2 when it ends with a title's word ("Lead Teacher"), 1 when it has one. */
function titleScore(piece: string): number {
  const end = piece.replace(/\s*\([^)]*\)$/, "").replace(/\s+(?:[IVX]+|\d)$/, "");
  return ENDS_AS_TITLE.test(end) ? 2 : TITLE_WORDS.test(piece) ? 1 : 0;
}

/** True when a piece has the shape of a town's name: a few capitalized words, and none of a title, school or company. */
function cityShaped(piece: string): boolean {
  const words = piece.split(" ");
  if (words.length > 4 || /\d/.test(piece)) return false;
  if (!words.every((w) => /^\p{Lu}/u.test(w) || JOINING.test(w))) return false;
  return ![TITLE_WORDS, SCHOOL_WORDS, DEGREE_WORDS, HONOURS].some((words) => words.test(piece)) && !words.some((w) => ORG_WORDS.test(w));
}

/** A piece cut into its comma parts, with "Acme, Inc." kept as one. */
function commaParts(piece: string): string[] {
  const parts: string[] = [];
  for (const raw of piece.split(/\s*,\s*/)) {
    const part = raw.replace(/^[-–—:;\s]+|[-–—:;\s]+$/g, "");
    if (part.length < 2) continue;
    if (parts.length > 0 && COMPANY_ENDING.test(part) && regionOf(part) === null) parts[parts.length - 1] += `, ${part}`;
    else parts.push(part);
  }
  return parts;
}

/** A way of working written after a place, which stays with it: "Austin, TX (Remote)". */
const WAY_AFTER = /\s*\((?:fully\s+)?(?:remote|hybrid|on-?site)\b[^)]*\)$/i;

/** A region with any postcode after it taken off: "IL 62701" is "IL". */
const regionPart = (part: string): string | null => {
  const bare = part.replace(WAY_AFTER, "").replace(POSTCODE, "");
  return bare !== "" && regionOf(bare) !== null ? bare : null;
};

/** A place's words written straight after a company's ("Acme Pay New York" before ", NY"), when the city is known. */
function cityAtEnd(text: string, region: string): { org: string; city: string } | null {
  const words = text.split(" ");
  for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
    const city = words.slice(-n).join(" ");
    const before = words.slice(0, -n);
    if (cityIn(city, region) && !JOINING.test(before.at(-1)!)) return { org: before.join(" "), city };
  }
  return null;
}

const quote = (text: string): string => `"${text}"`;

/**
 * Finds the place at the end of one run of comma parts and takes it out of them. `hasOrg` says whether the heading
 * has a company or school besides the parts given, which tells "Peoria" in "Analyst, Brightline Insurance, Peoria,
 * IL" (a city) from "Brightline Insurance" in "Analyst, Brightline Insurance, IL" (the company). `isRole` says whether
 * a part is the job title or degree, which is never part of a place.
 */
function takePlace(parts: string[], hasOrg: (taken: readonly string[]) => boolean, isRole: (part: string) => boolean, check: string[]): string | null {
  const n = parts.length;
  const last = parts[n - 1]!;
  // "(Remote)" after the place goes with it, wherever the place begins.
  const way = WAY_AFTER.exec(last)?.[0] ?? "";
  const regions: string[] = [];
  while (regions.length < Math.min(n, 3)) {
    const region = regionPart(parts[n - 1 - regions.length]!);
    if (region === null) break;
    regions.unshift(region);
  }
  const k = regions.length;
  if (k === 0) {
    // A way of working, or a well-known city on its own: "Remote", "Tesco, Leeds", "Harbor Foods | London".
    const bare = last.replace(WAY_AFTER, "").replace(POSTCODE, "");
    if (REMOTE.test(last) || cityOf(bare)) {
      parts.pop();
      return REMOTE.test(last) ? last : `${bare}${way}`;
    }
    // "Delta AI Remote": a way of working written right after the company, with no mark between.
    const remote = /^(.*\S)\s+((?:Remote|REMOTE|Hybrid|On-?site)(?:\s*\([^)]*\))?)$/.exec(last);
    if (remote) {
      parts[n - 1] = remote[1]!;
      return remote[2]!;
    }
    return null;
  }
  const region = `${regions.join(", ")}${way}`;
  if (k === n) {
    parts.length = 0;
    return region;
  }
  const before = parts[n - k - 1]!;
  const orgElsewhere = hasOrg([before, ...parts.slice(n - k)]);
  if (REMOTE.test(before) || cityOf(before) || (orgElsewhere && cityShaped(before))) {
    parts.length = n - k - 1;
    return `${before}, ${region}`;
  }
  parts.length = n - k;
  if (orgElsewhere || isRole(before)) return region;
  // The part before the region is all the company there is. With one space between, a city's words may have run
  // on after the company's: "Acme Pay New York, NY" is Acme Pay in New York, when New York is a city of that country.
  const split = cityAtEnd(before, regions[0]!);
  if (split) {
    parts[n - k - 1] = split.org;
    return `${split.city}, ${region}`;
  }
  // A place of one state or country may have had its city run into the company's name ("Booz Allen Hamilton, VA"
  // or "Example Mart Agege, Lagos"). Unless the name plainly ends as a company's does, the user checks it.
  const words = before.split(" ");
  if (k === 1 && words.length > 1 && !ORG_WORDS.test(words.at(-1)!)) {
    check.push(`Tukole could not tell where the company ends and the place begins in ${quote(`${before}, ${region}`)}, so it kept ${quote(before)} as the company and ${quote(region)} as the place.`);
  }
  return region;
}

/** The place in a line of text, such as a resume's contact line ("Chicago, IL | test@example.com"), or null. */
export function readPlace(text: string): string | null {
  const pieces = text.split(MARKS).map(commaParts).filter((p) => p.length > 0);
  for (let i = pieces.length - 1; i >= 0; i--) {
    const parts = pieces[i]!;
    // Here a city stands alone or before its region, with no company beside it.
    const place = takePlace([...parts], () => true, () => false, []);
    if (place !== null) return place;
  }
  return null;
}

/**
 * Reads an entry's heading lines into the job title (or degree), the company (or school), the dates and the place.
 * Each comes from the lines word for word; what could not be told apart is kept together and named in `check`.
 */
export function readHeading(lines: readonly string[], kind: HeadingKind, more: readonly string[] = []): HeadingRead {
  const check: string[] = [];
  let dates = "";
  const read = (text: string): string[][] => {
    let rest = text;
    const d = dates === "" ? DATES.exec(rest) : null;
    if (d) {
      dates = d[0].trim();
      // If the dates sat inside brackets ("(2017 - Present)" or "(Jan 2023 - Present, Austin, TX)"),
      // unwrap that bracketed group cleanly so no dangling "(, " or ")" is left on the company or place.
      const start = d.index;
      const end = start + d[0].length;
      const openAt = rest.lastIndexOf("(", start);
      const openSq = rest.lastIndexOf("[", start);
      const open = Math.max(openAt, openSq);
      const openCh = open >= 0 ? rest[open]! : "";
      const closeCh = openCh === "[" ? "]" : ")";
      const close = open >= 0 ? rest.indexOf(closeCh, end) : -1;
      if (open >= 0 && close >= end && !rest.slice(open + 1, start).includes(closeCh) && !rest.slice(end, close).includes(openCh)) {
        const innerBefore = rest.slice(open + 1, start).replace(/[\s,;|·•–—-]+$/, "");
        const innerAfter = rest.slice(end, close).replace(/^[\s,;|·•–—-]+/, "");
        const inner = [innerBefore, innerAfter].filter(Boolean).join(", ");
        const before = rest.slice(0, open).trimEnd();
        const after = rest.slice(close + 1).trimStart();
        rest = inner !== "" ? [before, inner, after].filter(Boolean).join(" | ") : `${before} ${after}`;
      } else {
        rest = rest.replace(d[0], " ").replace(/[([]\s*[)\]]/g, " ");
      }
    }
    return rest.split(kind === "work" ? WORK_MARKS : MARKS).map(commaParts).filter((parts) => parts.length > 0);
  };
  const pieces = lines.flatMap(read);
  // Lines under a school that may hold its degree ("- B.S. Computer Science"): read for the degree and the dates only.
  const extra = more.flatMap(read).flat();

  // The place: at the end of the last piece that has one, since a place ends its line.
  let place = "";
  // Whether the heading has a company (or school) besides the parts taken: with a title or degree found, any other
  // piece; with none, two, one for the title and one for the company.
  const hasOrg = (taken: readonly string[]): boolean => {
    const rest = pieces.flat().filter((p) => !taken.includes(p));
    return rest.some((p) => isRole(kind, p)) ? rest.some((p) => !isRole(kind, p)) : rest.length >= 2;
  };
  for (let i = pieces.length - 1; i >= 0 && place === ""; i--) place = takePlace(pieces[i]!, hasOrg, (p) => isRole(kind, p), check) ?? "";

  const all = pieces.flat().filter((p) => p !== "");
  const joined = (parts: readonly string[]): string => together(parts, [...lines, ...more], dates);
  return kind === "work" ? workPieces(all, joined, dates, place, check) : schoolPieces(all, extra, joined, dates, place, check);
}

/**
 * Pieces kept as one, as the heading wrote them: "Greenway Care Homes Ltd — Harrogate" from that line, or with commas
 * between when they came from different lines or a wide gap.
 */
function together(parts: readonly string[], lines: readonly string[], dates: string): string {
  if (parts.length < 2) return parts[0] ?? "";
  for (const line of lines) {
    let start = -1;
    let end = 0;
    for (const part of parts) {
      const at = line.indexOf(part, end);
      if (at < 0) {
        start = -1;
        break;
      }
      if (start < 0) start = at;
      end = at + part.length;
    }
    const span = start < 0 ? "" : line.slice(start, end);
    if (span !== "" && !span.includes("\t") && (dates === "" || !span.includes(dates))) return span;
  }
  return parts.join(", ");
}

/** A company's legal ending, never a word of a job title: "LLC", "Inc.", "Ltd", "GmbH". */
const LEGAL_ENDING = /\b(?:llc|l\.l\.c|inc|incorporated|ltd|limited|corp|corporation|company|co|plc|llp|gmbh|pvt\.? ltd|pty\.? ltd)\.?$/i;

/** More words of a title right after its first title word: "Engineer Intern", "Engineer II", "Manager (Part-time)". */
const MORE_TITLE = new RegExp(`^(?:\\s+(?:(?:${TITLE_NOUNS})\\b|[IVX]+\\b|\\d\\b|\\([^)]*\\)))*`, "i");

/**
 * A job title and a company written side by side with no mark between, cut where the title ends, or null. The cut is
 * made only where it is sure: right after the first run of a title's words ("Senior Software Engineer II"), before a
 * company that ends with a legal ending ("Example Labs LLC") and has no title's word in it, and with no comma between.
 * "Teaching Assistant State University" is not cut: a school's name may hold more than the school. Nor is "Lead
 * Software Engineer Acme LLC", whose title runs on past its first title word.
 */
function cutAtCompany(text: string): { title: string; org: string } | null {
  const first = TITLE_WORDS.exec(text);
  if (!first) return null;
  const end = first.index + first[0].length;
  const at = end + MORE_TITLE.exec(text.slice(end))![0].length;
  const [title, org] = [text.slice(0, at), text.slice(at).trim()];
  if (!/^\s/.test(text.slice(at)) || !/^[\p{Lu}\d]/u.test(org) || JOINING.test(org.split(" ")[0]!) || TITLE_WORDS.test(org)) return null;
  return LEGAL_ENDING.test(org.replace(/\s*\([^)]*\)$/, "")) ? { title, org } : null;
}

/**
 * A job's heading as text copied out of a PDF viewer gives it: the title, the company and the dates on one line with
 * no mark between them ("AI Researcher Example Labs LLC Jan 2025 to Present"), maybe with the place alone on the next
 * line ("Austin, TX"). The page had a gap or a change of type between the title and the company, and the copy kept
 * one space. They are cut apart only where cutAtCompany is sure. Otherwise they are kept together as the company, so
 * a job held now still keeps its employer from being contacted, and the user is asked. Null when the heading has
 * another shape: a title alone on the line, or a mark in it.
 */
export function readRunTogether(lines: readonly string[]): HeadingRead | null {
  if (lines.length === 0 || lines.length > 2) return null;
  const [first, second] = [lines[0]!, lines[1]];
  const last = [...first.matchAll(new RegExp(DATES.source, "gi"))].at(-1);
  if (!last || first.slice(last.index + last[0].length).trim() !== "") return null;
  const words = first.slice(0, last.index).trim();
  // A line with marks in it, or with its place on it, is read the usual way; so is a title alone ("Analyst Jan 2023").
  if (words === "" || words.split(WORK_MARKS).length > 1 || !TITLE_WORDS.test(words) || titleScore(words) === 2) return null;
  if (commaParts(words).some((part) => regionPart(part) !== null || REMOTE.test(part))) return null;
  let place = "";
  if (second !== undefined) {
    const parts = commaParts(second);
    if (parts.length === 0) return null;
    place = takePlace(parts, () => true, () => false, []) ?? "";
    if (place === "" || parts.length > 0) return null;
  }
  const dates = last[0].trim();
  const cut = cutAtCompany(words);
  if (cut) return { role: cut.title, org: cut.org, dates, place, check: [] };
  return { role: "", org: words, dates, place, check: [`Tukole could not tell where the job title ends and the company begins in ${quote(words)}, so it kept them together as the company.`] };
}

function workPieces(pieces: string[], joined: (parts: readonly string[]) => string, dates: string, place: string, check: string[]): HeadingRead {
  // The title is the piece that reads most as one, and the first such; with none, the first piece. How the job was
  // held ("Part-time") stays with it.
  const scores = pieces.map(titleScore);
  const best = Math.max(0, ...scores);
  const at = best > 0 ? scores.indexOf(best) : 0;
  const rest = pieces.filter((_, i) => i !== at);
  const title = joined([pieces[at] ?? "", ...rest.filter((p) => EMPLOYMENT.test(p))]);
  const orgs = rest.filter((p) => !EMPLOYMENT.test(p));
  const org = joined(orgs);
  // A title and company with no mark between ("Data Analyst Example Foods Ltd"), where the cut is sure.
  const cut = org === "" ? cutAtCompany(title) : null;
  if (cut) {
    noteCityInName(cut.org, place, check);
    return { role: cut.title, org: cut.org, dates, place, check };
  }
  if (orgs.length > 1) {
    check.push(`Tukole could not tell which part of ${quote(org)} is the company and which is the place or team, so it kept them together as the company.`);
  } else if (org === "") {
    check.push(`Tukole found no company in ${quote(title)}.`);
  } else if (best === 0) {
    check.push(`Tukole took ${quote(title)} as the job title and ${quote(org)} as the company.`);
  }
  noteCityInName(org, place, check);
  return { role: title, org, dates, place, check };
}

function schoolPieces(pieces: string[], extra: string[], joined: (parts: readonly string[]) => string, dates: string, place: string, check: string[]): HeadingRead {
  const candidates = [...pieces, ...extra];
  const school = candidates.find((p) => SCHOOL_WORDS.test(p)) ?? candidates.find((p) => !isRole("education", p)) ?? candidates[0] ?? "";
  const degree = candidates.find((p) => p !== school && isRole("education", p)) ?? candidates.find((p) => p !== school) ?? "";
  const next = (piece: string): string | undefined => (pieces.includes(piece) ? pieces[pieces.indexOf(piece) + 1] : undefined);
  // A town written right after the school, unknown to Tukole, stays with the school for the user to check.
  const town = next(school);
  const hasTown = town !== undefined && town !== degree && cityShaped(town);
  const org = hasTown ? joined([school, town]) : school;
  if (hasTown) check.push(`Tukole could not tell if ${quote(town)} is the place, so it kept it with the school: ${quote(org)}.`);
  // What a degree is in, written after it with a comma: "Associate of Applied Science, Business Management". A minor
  // or honours ("Minor in Mathematics") is not what the degree is in.
  const field = next(degree);
  const hasField =
    field !== undefined && field !== school && field !== town && /^\p{L}/u.test(field) && !/\d/.test(field) && !HONOURS.test(field) && isRole("education", degree);
  noteCityInName(org, place, check);
  return { role: hasField ? joined([degree, field]) : degree, org, dates, place, check };
}

/**
 * With no place found, a known city at the end of the company's name ("Harbor Foods Leeds", copied with one space
 * where the page had a gap) may be the place. It stays in the name, and the user checks it.
 */
function noteCityInName(org: string, place: string, check: string[]): void {
  if (place !== "" || org === "") return;
  const words = org.split(" ");
  for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
    const city = words.slice(-n).join(" ");
    if (cityOf(city) && !JOINING.test(words.at(-n - 1)!)) {
      check.push(`Tukole could not tell if ${quote(city)} is the place or part of the name ${quote(org)}, so it left it in the name.`);
      return;
    }
  }
}
