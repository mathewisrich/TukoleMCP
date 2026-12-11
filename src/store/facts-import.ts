import { touchesProtectedTopic } from "../safety/privacy.ts";

/**
 * Proposing a facts file (facts.ts) from the text of a resume or portfolio. Every line in a proposal is copied from
 * that text: the reader sorts lines into sections and entries and splits heading lines into their pieces, and adds
 * nothing. A PDF's text comes from readPdf (resume/pdf.ts), which writes a list bullet as "• " and a wide gap
 * within a line as a tab, so the layout is read from where the words sit rather than guessed.
 */

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const WHEN = `(?:(?:${MONTH}|spring|summer|fall|autumn|winter)\\s+)?(?:19|20)\\d{2}|\\d{1,2}/(?:19|20)\\d{2}`;
const DATES = new RegExp(`(?:${WHEN})\\s*(?:-|–|—|to)\\s*(?:${WHEN}|present|current|now|today)|${WHEN}`, "i");
// A city and its state or country ("Austin, TX", "New York, NY", "Toronto, Canada"). Words are one space apart, so a
// company name a wide gap away on the same line is not taken in.
const PLACE = /\b([Rr]emote|[Hh]ybrid|[Oo]n-?site|REMOTE)\b|\b[A-Z][a-zA-Z.'-]*(?: [A-Z][a-zA-Z.'-]*){0,2},\s?(?:[A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)\b/g;
const TITLE_WORDS =
  /\b(engineer|developer|scientist|manager|intern|lead|founder|co-?founder|researcher|analyst|designer|architect|consultant|director|head|officer|assistant|associate|specialist|fellow|teacher|instructor|tutor|administrator|technician|programmer|cto|ceo|vp|president|member of technical staff)\b/i;
const SCHOOL_WORDS = /\b(university|college|institute|school|academy|polytechnic|universit[éeà])\b/i;
const DEGREE_WORDS = /\b(bachelor|master|ph\.?\s?d|doctor|b\.?\s?s\.?c?|m\.?\s?s\.?c?|b\.?\s?a\.?|m\.?\s?a\.?|a\.?\s?s\.?|b\.?\s?eng|m\.?\s?eng|mba|associate|diploma|certificate|degree|minor|major)\b/i;
const SOURCE_BULLET = /^\s*(?:[-*•–·▪●◦‣⁃∙○□➢➤►▸▹✓✔]|\d{1,2}[.)])\s+/;
/** A line under a school that says one more thing about it: "GPA: 3.8", "Relevant coursework: Databases". */
const DETAIL = /^[\p{L}][\p{L}'’ ]{1,30}:\s*\S/u;
/** The first words of a city whose name has two ("New York", "San Diego"), for a place written right after a company. */
const CITY_OPENERS = /^(?:new|san|santa|los|las|el|st\.?|saint|fort|salt|palo|long|ann|baton)$/i;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const URL = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s|,]*)?/gi;
/** A street address ("100 Example Street", "12 Elm St., Apt 4"): it stays private. */
const STREET =
  /\b\d{1,6}\s+(?:[A-Z][\w.'-]*\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Way|Court|Ct|Place|Pl|Terrace|Parkway|Pkwy|Circle|Highway|Hwy)\b\.?(?:,?\s*(?:Apt|Apartment|Unit|Suite|#)\.?\s*[\w-]+)?/;

type SourceKind = "contact" | "work" | "project" | "education" | "skills" | "other";

/** The nouns of a section heading, and the kind of section each names. */
const SECTION_NOUNS: readonly (readonly [SourceKind, RegExp])[] = [
  ["work", /^(?:work|experience|employment|employment history|work history|career history|internships?)$/],
  ["project", /^(?:projects?|products?|portfolio|open[- ]source(?: work| contributions)?)$/],
  ["education", /^(?:education|academics?|training)$/],
  ["skills", /^(?:skills|skill set|technologies|tools|tech stack|competencies)$/],
  ["contact", /^(?:contact|contact (?:info|information|details))$/],
  [
    "other",
    /^(?:awards?|honou?rs|publications|certifications?|certificates?|licenses|courses|coursework|leadership|volunteer(?:ing)?|languages|interests|hobbies|summary|profile|objective|about(?: me)?|achievements|activities|research|talks|patents|additional(?: information)?)$/,
  ],
];
/** Words that may stand before a heading's noun: "Professional Experience", "Selected Projects", "Technical Skills". */
const QUALIFIERS = /^(?:(?:work|professional|relevant|industry|internship|research|teaching|selected|personal|academic|technical|key|notable|side|other|recent|additional|core|programming|software|engineering|leadership|volunteer)\s+)+/;

/**
 * The kind of section a line heads, or null when it is not a heading. A heading is short, and each of its parts is a
 * section's name: "Experience", "PRODUCTS & PROJECTS", "Skills and Interests". The first part names the section.
 */
function sectionKind(line: string): SourceKind | null {
  const text = line.replace(/[:\s]+$/, "").trim().toLowerCase();
  if (text.length > 40 || !/^\p{L}[\p{L} &/,+'-]*$/u.test(text)) return null;
  let kind: SourceKind | null = null;
  for (const part of text.split(/\s*(?:&|\band\b|\/|,|\+)\s*/)) {
    const noun = part.replace(QUALIFIERS, "");
    const found = SECTION_NOUNS.find(([, nouns]) => nouns.test(noun))?.[0];
    if (!found) return null;
    kind ??= found;
  }
  return kind;
}

/** How many of a place's words before its comma name the city: one, or two for "New York" and "San Diego". */
const cityWords = (words: readonly string[]): number => (words.length >= 2 && CITY_OPENERS.test(words.at(-2)!) ? 2 : 1);

/**
 * A place that took in the words written just before it, with one space between ("Beta Labs Austin, TX"): those
 * words, and the place as the city's own words. Null when there is nothing to split.
 */
function splitPlace(place: string): { org: string; place: string } | null {
  const comma = place.indexOf(",");
  if (comma < 0) return null;
  const words = place.slice(0, comma).split(" ");
  const city = cityWords(words);
  if (words.length <= city) return null;
  return { org: words.slice(0, -city).join(" "), place: `${words.slice(-city).join(" ")}${place.slice(comma)}` };
}

/**
 * The place on a heading line: the last place-like piece, since a place usually ends the line. A piece with a job
 * title in it ("Senior Engineer, Acme Pay") is a title and a company, not a city and a state. Right after another
 * word with one space between ("Acme Pay New York, NY"), the place is only the city's own words.
 */
function findPlace(text: string): string | null {
  const match = [...text.matchAll(PLACE)].filter((m) => !TITLE_WORDS.test(m[0])).at(-1);
  if (!match) return null;
  return /\w $/.test(text.slice(0, match.index)) ? (splitPlace(match[0])?.place ?? match[0]) : match[0];
}

const titleCase = (text: string): string => text.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
/** A piece of a heading, with the facts file's own separator taken out. */
const noPipes = (text: string): string => text.replace(/\|/g, "/").replace(/\s+/g, " ").trim();
/** A line as one fact: a tab (a wide gap in a PDF) reads as a space. */
const oneLine = (text: string): string => text.replace(/\s*\t\s*/g, " ").trim();

interface SourceEntry {
  headers: string[];
  bullets: string[];
}

interface SourceSection {
  heading: string;
  kind: SourceKind;
  entries: SourceEntry[];
  lines: string[];
}

/**
 * Splits an entry's heading lines into their pieces: the dates, the place, and the rest. "at" splits a title from its
 * company ("Engineer at Acme"), but not a school's name ("University of Texas at Austin"), so education passes false.
 */
function headerPieces(headers: readonly string[], splitAt = true): { dates: string; place: string; pieces: string[] } {
  let dates = "";
  let place = "";
  const pieces: string[] = [];
  const separator = splitAt ? /\s*(?:\||·|•|—|–|\s-\s|\t|\s{2,}|,\s|\bat\b)\s*/ : /\s*(?:\||·|•|—|–|\s-\s|\t|\s{2,}|,\s)\s*/;
  for (const header of headers) {
    let rest = header;
    const d = DATES.exec(rest);
    if (d && dates === "") {
      dates = d[0].trim();
      rest = rest.replace(d[0], " ");
    }
    const p = place === "" ? findPlace(rest) : null;
    if (p) {
      place = p.trim();
      rest = rest.replace(p, " ");
    }
    pieces.push(...rest.split(separator).map((s) => s.trim()).filter((s) => s.length > 1));
  }
  return { dates, place, pieces };
}

function workHeading(entry: SourceEntry): string {
  const { dates, place, pieces } = headerPieces(entry.headers);
  const title = pieces.find((p) => TITLE_WORDS.test(p)) ?? pieces[0] ?? "";
  const org = pieces.find((p) => p !== title) ?? "";
  // With no company left, the place may have taken it in.
  const split = org === "" ? splitPlace(place) : null;
  return `## Work: ${[title, split?.org ?? org, dates, split?.place ?? place].map(noPipes).join(" | ")}`;
}

function projectHeading(entry: SourceEntry): string {
  // A project's dates and links are left out: the heading holds its name and what it is built with.
  const head = entry.headers.join("\t").replace(new RegExp(DATES.source, "gi"), " ");
  const [name = "", ...rest] = head
    .split(/\s*(?:\||·|—|–|:|\t|\s-\s|\s{2,})\s*/)
    .map((s) => s.trim())
    .filter((s) => s !== "" && !/^(?:https?:\/\/|www\.|github\.com\/)/i.test(s));
  return `## Project: ${noPipes(name)} | ${noPipes(rest.join(", "))}`;
}

/** An education heading, and the lines under it that say more ("GPA: 3.8"). A degree written as a bullet is taken in. */
function educationLines(entry: SourceEntry): { heading: string; details: string[] } {
  const fromHeaders = headerPieces(entry.headers, false);
  const degreeInHeaders = fromHeaders.pieces.some((p) => DEGREE_WORDS.test(p) && !SCHOOL_WORDS.test(p));
  const { dates, place, pieces } = degreeInHeaders ? fromHeaders : headerPieces([...entry.headers, ...entry.bullets], false);
  const school = pieces.find((p) => SCHOOL_WORDS.test(p)) ?? pieces[0] ?? "";
  const degree = pieces.find((p) => p !== school && DEGREE_WORDS.test(p)) ?? pieces.find((p) => p !== school) ?? "";
  return { heading: `## Education: ${[school, degree, dates, place].map(noPipes).join(" | ")}`, details: degreeInHeaders ? entry.bullets : [] };
}

/**
 * Takes the contact details out of a line at the top of a resume (or under a Contact heading) and returns what is
 * left. A street address is kept apart: it is written as private.
 */
function readContact(line: string, contact: Record<string, string>): string {
  let rest = line;
  const take = (key: string, found: string | undefined): void => {
    if (!found) return;
    contact[key] ??= found.trim();
    rest = rest.replace(found, " ");
  };
  take("Home address", STREET.exec(rest)?.[0]);
  take("Email", EMAIL.exec(rest)?.[0]);
  take("Phone", PHONE.exec(rest)?.[0]);
  for (const url of rest.match(URL) ?? []) {
    const key = /linkedin\.com/i.test(url) ? "LinkedIn" : /github\.com/i.test(url) ? "GitHub" : /\.[a-z]{2,}/i.test(url) && !/^\d/.test(url) ? "Website" : null;
    if (key) take(key, url);
    else rest = rest.replace(url, " ");
  }
  const place = findPlace(rest);
  if (place && !/^(remote|hybrid|on-?site)$/i.test(place)) take("Location", place);
  return rest.replace(/[|•·,\s]+/g, " ").trim();
}

export interface FactsProposal {
  markdown: string;
  counts: { work: number; projects: number; education: number; skills: number; other: number; markedPrivate: number };
}

/**
 * Turns the text of a resume or portfolio into a proposed facts file. Every line in it is copied from the text:
 * the reader only sorts lines into sections and entries, and adds nothing. Lines about work authorization, visas
 * or personal questions, and a street address, are marked private. The user reads the proposal, edits it if they
 * like, and approves it.
 */
export function proposeFacts(text: string, today: string): FactsProposal {
  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.trim() !== "");
  const contact: Record<string, string> = {};
  const intro: string[] = [];
  const sections: SourceSection[] = [];
  let section: SourceSection | null = null;
  let lastWasBullet = false;

  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    const plain = line.replace(SOURCE_BULLET, "").trim();
    const kind = sectionKind(line);
    if (kind) {
      section = { heading: titleCase(line.replace(/[:\s]+$/, "")), kind, entries: [], lines: [] };
      sections.push(section);
      lastWasBullet = false;
      continue;
    }
    if (!section || section.kind === "contact") {
      // The top of a resume: the name, then contact details.
      if (i === 0 && /^[\p{L}][\p{L} .'’-]{1,60}$/u.test(line) && line.split(/\s+/).length <= 5) {
        contact["Name"] = line;
        continue;
      }
      if (readContact(line, contact).length > 12) intro.push(oneLine(plain));
      continue;
    }
    const isBullet = SOURCE_BULLET.test(raw);
    if (section.kind === "skills" || section.kind === "other") {
      // A wrapped line carries on the line above it.
      if (!isBullet && lastWasBullet && /^[a-z(]/.test(plain) && section.lines.length > 0) section.lines[section.lines.length - 1] += ` ${plain}`;
      else section.lines.push(plain);
      lastWasBullet = isBullet;
      continue;
    }
    const entries = section.entries;
    const entry = entries.at(-1);
    if (isBullet) {
      if (!entry) entries.push({ headers: [], bullets: [plain] });
      else entry.bullets.push(plain);
      lastWasBullet = true;
      continue;
    }
    if (entry && lastWasBullet && /^[a-z(]/.test(plain) && entry.bullets.length > 0) {
      entry.bullets[entry.bullets.length - 1] += ` ${plain}`;
      continue;
    }
    lastWasBullet = false;
    if (section.kind === "education" && entry && entry.headers.length > 0 && DETAIL.test(plain) && !DEGREE_WORDS.test(plain.split(":")[0]!)) {
      entry.bullets.push(plain);
      continue;
    }
    const startsEntry =
      !entry ||
      entry.bullets.length > 0 ||
      entry.headers.length >= 3 ||
      // Each entry has one set of dates, and each school entry one school.
      (DATES.test(plain) && entry.headers.some((h) => DATES.test(h))) ||
      (section.kind === "education" && SCHOOL_WORDS.test(plain) && entry.headers.some((h) => SCHOOL_WORDS.test(h)));
    if (startsEntry) entries.push({ headers: [plain], bullets: [] });
    else entry.headers.push(plain);
  }

  let markedPrivate = 0;
  const factLine = (text: string): string => {
    const fact = oneLine(text);
    if (touchesProtectedTopic(fact)) {
      markedPrivate++;
      return `- [private] ${fact}`;
    }
    return `- ${fact}`;
  };
  const counts = { work: 0, projects: 0, education: 0, skills: 0, other: 0, markedPrivate: 0 };
  const out: string[] = [
    "# My facts",
    "",
    `<!-- tukole:facts v1 -->`,
    `<!-- Proposed by Tukole on ${today} from the text you gave. Every line below is copied from that text; nothing was added.`,
    "     Lines about work authorization, visas or personal questions are marked [private]. Check the headings: a Work heading",
    '     reads "Work: Title | Company | Dates | Place". Edit anything here, then tell the chat app to approve it. -->',
    "",
    "## Contact",
    ...["Name", "Email", "Phone", "Location", "LinkedIn", "GitHub", "Website"].map((k) => `- ${k}: ${contact[k] ?? ""}`.trimEnd()),
  ];
  if (contact["Home address"]) {
    out.push(`- [private] Home address: ${contact["Home address"]}`);
    markedPrivate++;
  }
  out.push("");
  if (intro.length > 0) {
    out.push("## Summary", ...intro.map(factLine), "");
    counts.other += intro.length;
  }
  for (const s of sections) {
    if (s.kind === "skills") {
      out.push("## Skills", ...s.lines.map(factLine), "");
      counts.skills += s.lines.length;
      continue;
    }
    if (s.kind === "other") {
      if (s.lines.length === 0) continue;
      // The facts file reads an "Additional" section as resume lines only, so those lines go in as plain facts.
      out.push(`## ${/^additional\b/i.test(s.heading) ? "Other facts" : s.heading}`, ...s.lines.map(factLine), "");
      counts.other += s.lines.length;
      continue;
    }
    for (const entry of s.entries) {
      if (s.kind === "work") {
        out.push(workHeading(entry), ...entry.bullets.map(factLine), "");
        counts.work++;
      } else if (s.kind === "project") {
        out.push(projectHeading(entry), ...entry.bullets.map(factLine), "");
        counts.projects++;
      } else if (s.kind === "education") {
        const { heading, details } = educationLines(entry);
        out.push(heading, ...details.map(factLine), "");
        counts.education++;
      }
    }
  }
  counts.markedPrivate = markedPrivate;
  return { markdown: `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`, counts };
}
