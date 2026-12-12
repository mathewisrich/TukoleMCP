import { touchesProtectedTopic } from "../safety/privacy.ts";
import { DATES, DEGREE_WORDS, readHeading, readPlace, readRunTogether, SCHOOL_WORDS, type HeadingKind } from "./import-heading.ts";
import { readPastedSection } from "./import-paste.ts";
import { REMOTE } from "./places.ts";

/**
 * Proposing a facts file (facts.ts) from the text of a resume or portfolio. Every line in a proposal is copied from
 * that text: the reader sorts lines into sections and entries and splits heading lines into their pieces
 * (import-heading.ts), and adds nothing. A PDF's text comes from readPdf (resume/pdf.ts), which writes a list bullet
 * as "• " and a wide gap within a line as a tab, so the layout is read from where the words sit rather than guessed.
 * Text a chat app passes on from a file the user attached may come as Markdown ("## Experience", "**Title**"); the
 * marks are taken off first. Text copied out of a PDF viewer has no bullet marks at all, and its long bullets run on
 * over two lines; import-paste.ts finds those bullets and joins their lines back up.
 *
 * Where a heading's pieces could be read more than one way, the proposal keeps the words as written and says so under
 * that heading ("<!-- Check: ... -->"), and `toCheck` lists it for the user to look at before they approve.
 */

const SOURCE_BULLET = /^\s*(?:[-*+•–·▪●◦‣⁃∙○□➢➤►▸▹✓✔]|\d{1,2}[.)])\s+/;
/** A line under a school that says one more thing about it: "GPA: 3.8", "Relevant coursework: Databases". */
const DETAIL = /^[\p{L}][\p{L}'’ ]{1,30}:\s*\S/u;
/** A line that starts with a degree: "B.Ed.", "M.Sc. Mathematics", "Bachelor of Commerce", "HND Accounting". */
const DEGREE_LINE =
  /^(?:bachelor|master|doctor(?:ate)? of|ph\.?\s?d|associate (?:of|degree)|diploma|(?:[bm]\.?\s?(?:s\.?c?|a|eng|tech|com|ed|phil|pharm)|mba|bba|bsn|msn|hnd|ond|nce|pgce|pgde|llb|llm|mbbs)\b\.?)/i;
/** "Skills: Excel, SQL" or "Languages: English, Hindi": a section and its one line, written as one. */
const INLINE_SECTION = /^([\p{L}][\p{L} &/'-]{2,30}):\s*(\S.*)$/u;
/** A title over the whole page, not the person's name. */
const DOCUMENT_TITLE = /^(?:resume|résumé|curriculum vitae|cv|bio-?data)$/i;
/** A name, and after it the letters of a license or degree: "Test Candidate, RN, BSN". */
const NAME_LINE = /^([\p{L}][\p{L} .'’-]{1,60}?)((?:,\s*[A-Z][A-Za-z.]{0,7}-?[A-Z]?){0,4})$/u;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
/**
 * A phone number: "+44 555 555 0100" and other numbers with a country code, "(555) 555-0100", and the national
 * forms of the UK, Nigeria ("0803 555 0100") and India ("55555 50100").
 */
const PHONE = /(?:\+\d{1,3}[\s.-]?\(?\d{1,5}\)?(?:[\s.-]?\d{2,5}){1,4}|\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}|\b0\d{2,4}[\s.-]?\d{3,4}[\s.-]?\d{3,4}|\b\d{5}[\s-]\d{5})\b/;
const URL = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s|,]*)?/gi;
/** A street address ("100 Example Street", "12 Elm St., Apt 4"): it stays private. */
const STREET =
  /\b\d{1,6}\s+(?:[A-Z][\w.'-]*\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Way|Court|Ct|Place|Pl|Terrace|Parkway|Pkwy|Circle|Highway|Hwy)\b\.?(?:,?\s*(?:Apt|Apartment|Unit|Suite|#)\.?\s*[\w-]+)?/;

type SourceKind = "contact" | "work" | "project" | "education" | "skills" | "other";

/** The nouns of a section heading, and the kind of section each names. "personal" sections are written as private. */
const SECTION_NOUNS: readonly (readonly [SourceKind | "personal", RegExp])[] = [
  ["work", /^(?:work|experience|employment|employment history|work history|career history|professional history|internships?|placements?|rotations?|positions held)$/],
  ["project", /^(?:projects?|products?|portfolio|open[- ]source(?: work| contributions)?)$/],
  ["education", /^(?:education|academics?|training|qualifications|academic qualifications|educational qualifications|education and qualifications)$/],
  ["skills", /^(?:skills|skill set|technologies|tools|tech stack|competencies|expertise|areas of expertise|abilities|skills and abilities)$/],
  ["contact", /^(?:contact|contact (?:info|information|details))$/],
  // Personal details on Indian and Nigerian resumes (date of birth, marital status, state of origin), and other
  // people's names and numbers under References: none of it is the user's to share.
  ["personal", /^(?:personal (?:details|information|data|particulars)|bio-?data|references?|referees?)$/],
  [
    "other",
    /^(?:awards?|honou?rs|publications|certifications?|certificates?|licen[cs]es?|licensure|registrations?|professional qualifications|memberships?|affiliations?|courses|coursework|leadership|volunteer(?:ing)?|languages|interests|hobbies|summary|profile|personal profile|personal statement|objective|about(?: me)?|achievements|accomplishments|highlights|activities|research|talks|patents|declaration|additional(?: information)?)$/,
  ],
];
/** A section of certifications ("Certifications", "Professional Certificates"): it goes on the resume as written. */
const CERTIFICATIONS = /^(?:certifications?|certificates?)$/;
/** Words that may stand before a heading's noun: "Professional Experience", "Clinical Experience", "Key Skills". */
const QUALIFIERS =
  /^(?:(?:work|professional|relevant|industry|internship|research|teaching|clinical|nursing|sales|retail|management|career|selected|personal|academic|technical|key|core|notable|side|other|recent|additional|programming|software|engineering|leadership|volunteer|computer|it|language|continuing)\s+)+/;

/**
 * The kind of section a line heads, and whether it is private, or null when it is not a heading. A heading is short,
 * and each of its parts is a section's name: "Experience", "PRODUCTS & PROJECTS", "Skills and Interests". The first
 * part names the section.
 */
function sectionOf(line: string): { kind: SourceKind; personal: boolean } | null {
  const text = line.replace(/[:\s]+$/, "").trim().toLowerCase();
  if (text.length > 40 || !/^\p{L}[\p{L} &/,+'-]*$/u.test(text)) return null;
  const noun = (words: string): SourceKind | "personal" | undefined => SECTION_NOUNS.find(([, nouns]) => nouns.test(words))?.[0];
  let found: { kind: SourceKind; personal: boolean } | null = null;
  for (const part of text.split(/\s*(?:&|\band\b|\/|,|\+)\s*/)) {
    // The whole part first, so "Professional Qualifications" is not read as "Qualifications".
    const kind = noun(part) ?? noun(part.replace(QUALIFIERS, ""));
    if (!kind) return null;
    found ??= kind === "personal" ? { kind: "other", personal: true } : { kind, personal: false };
  }
  return found;
}

/**
 * "Skills: Excel, SQL" or "Languages: English, Hindi" on a line of its own: a section of one line, or null. The
 * label and the words after it.
 */
function oneLineSection(plain: string): { label: string; value: string; kind: SourceKind; personal: boolean } | null {
  const inline = INLINE_SECTION.exec(plain);
  const found = inline ? sectionOf(inline[1]!) : null;
  if (!inline || !found || (found.kind !== "skills" && !/^(?:languages|interests|hobbies)$/i.test(inline[1]!.trim()))) return null;
  return { label: inline[1]!, value: inline[2]!.trim(), ...found };
}

/**
 * Text copied out of a PDF viewer has no bullet marks. In a work or projects section with none, each bullet's lines
 * are joined back into one and marked "• ", so the reader takes them as bullets. Returns the lines, and which of them
 * head such a section.
 */
function markPastedBullets(lines: readonly string[]): { lines: string[]; pasted: Set<number> } {
  const out: string[] = [];
  const pasted = new Set<number>();
  for (let i = 0; i < lines.length; ) {
    const kind = sectionOf(lines[i]!.trim())?.kind;
    out.push(lines[i]!);
    i++;
    if (kind !== "work" && kind !== "project") continue;
    let end = i;
    while (end < lines.length && !sectionOf(lines[end]!.trim())) end++;
    const body = lines.slice(i, end);
    const read = body.some((l) => SOURCE_BULLET.test(l)) ? null : readPastedSection(body, kind, (l) => oneLineSection(l) !== null);
    if (read) {
      pasted.add(out.length - 1);
      out.push(...read.map((l) => (l.bullet ? `• ${l.text}` : l.text)));
    } else out.push(...body);
    i = end;
  }
  return { lines: out, pasted };
}

/**
 * A line with Markdown's marks taken off, as a chat app may write a resume it read from an attached file: "## Work",
 * "**Senior Analyst**", "*2019 - Present*", "[test@example.com](mailto:test@example.com)". A list bullet stays.
 */
function withoutMarkdown(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/^\s{0,3}>\s?/, "")
    .replace(/\[([^\]]*)\]\(([^)\s]*)\)/g, (_, label: string, url: string) => (/[.@]/.test(label) || url === "" ? label : url.replace(/^mailto:/i, "")))
    .replace(/\*\*([^*]+?)\*\*|__([^_]+?)__/g, "$1$2")
    .replace(/(^|[\s|(/])[*_]([^\s*_](?:[^*_]*[^\s*_])?)[*_](?=$|[\s|,.:;)/])/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!|])/g, "$1");
}

/** A rule drawn across the page in Markdown ("---", "***", "==="): not a line of the resume. */
const RULE = /^\s*(?:[-*_=]\s*){3,}$/;

/** A heading line that holds only a place or only dates ("Chicago, IL", "March 2017 - Present"). */
function placeOrDatesOnly(line: string): boolean {
  const rest = line.replace(DATES, " ").replace(/[|·•—–\t]/g, " ").trim();
  if (rest === "") return true;
  const place = readPlace(rest);
  return place !== null && place.replace(/\W/g, "") === rest.replace(/\W/g, "");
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
  /** Every line of it is written as private. */
  personal: boolean;
  /** Copied out of a PDF viewer: no bullet marks, and a job's title and company may run together. */
  pasted: boolean;
  entries: SourceEntry[];
  lines: string[];
}

interface Heading {
  heading: string;
  check: string[];
}

function workHeading(entry: SourceEntry, pasted: boolean): Heading {
  const { role, org, dates, place, check } = (pasted ? readRunTogether(entry.headers) : null) ?? readHeading(entry.headers, "work");
  return { heading: `## Work: ${[role, org, dates, place].map(noPipes).join(" | ")}`, check };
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
function educationLines(entry: SourceEntry): Heading & { details: string[] } {
  const fromHeaders = readHeading(entry.headers, "education");
  const degreeInHeaders = DEGREE_WORDS.test(fromHeaders.role) && !SCHOOL_WORDS.test(fromHeaders.role);
  const { role, org, dates, place, check } = degreeInHeaders ? fromHeaders : readHeading(entry.headers, "education", entry.bullets);
  return { heading: `## Education: ${[org, role, dates, place].map(noPipes).join(" | ")}`, check, details: degreeInHeaders ? entry.bullets : [] };
}

/**
 * Takes the contact details out of a line at the top of a resume (or under a Contact heading) and returns what is
 * left. A street address is kept apart: it is written as private.
 */
function readContact(line: string, contact: Record<string, string>): string {
  let rest = line;
  const take = (key: string, found: string | null | undefined): void => {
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
  const place = readPlace(rest);
  if (place && !REMOTE.test(place)) take("Location", place);
  return rest.replace(/[|•·,\s]+/g, " ").trim();
}

export interface FactsProposal {
  markdown: string;
  counts: { work: number; projects: number; education: number; skills: number; other: number; markedPrivate: number };
  /**
   * Headings the reader could not be sure of, one plain sentence each, for the user to check before they approve.
   * None quotes a heading that touches a private subject.
   */
  toCheck: string[];
}

/**
 * Turns the text of a resume or portfolio into a proposed facts file. Every line in it is copied from the text:
 * the reader only sorts lines into sections and entries, and adds nothing. Lines about work authorization, visas
 * or personal questions, personal details and references, and a street address, are marked private. The user reads
 * the proposal, edits it if they like, and approves it.
 */
export function proposeFacts(text: string, today: string): FactsProposal {
  const { lines, pasted } = markPastedBullets(
    text
      .replace(/\r/g, "")
      .split("\n")
      .filter((l) => !RULE.test(l))
      .map((l) => withoutMarkdown(l).replace(/\s+$/, ""))
      .filter((l) => l.trim() !== ""),
  );
  const contact: Record<string, string> = {};
  const intro: string[] = [];
  const sections: SourceSection[] = [];
  let section: SourceSection | null = null;
  let lastWasBullet = false;
  let nameRead = false;

  for (const [at, raw] of lines.entries()) {
    const line = raw.trim();
    const plain = line.replace(SOURCE_BULLET, "").trim();
    const isBullet = SOURCE_BULLET.test(raw);
    const heading = sectionOf(line);
    if (heading) {
      section = { heading: titleCase(line.replace(/[:\s]+$/, "")), ...heading, pasted: pasted.has(at), entries: [], lines: [] };
      sections.push(section);
      lastWasBullet = false;
      continue;
    }
    // "Skills: Excel, SQL" on a line of its own is a skills section of one line; the section around it goes on. In a
    // skills section, "Languages: Go, Python" is one more line of skills.
    const inline = isBullet || section?.kind === "skills" ? null : oneLineSection(plain);
    if (inline) {
      const { label, value, kind, personal } = inline;
      sections.push({ heading: titleCase(label), kind, personal, pasted: false, entries: [], lines: [kind === "skills" ? plain : value] });
      continue;
    }
    if (!section || section.kind === "contact") {
      // The top of a resume: the name, then contact details. A "Resume" or "Curriculum Vitae" over the page is skipped.
      if (!nameRead && !section) {
        if (DOCUMENT_TITLE.test(line)) continue;
        nameRead = true;
        const name = NAME_LINE.exec(line);
        if (name && name[1]!.trim().split(/\s+/).length <= 5) {
          contact["Name"] = name[1]!.trim();
          // The letters after the name ("RN, BSN") are a fact of their own.
          const letters = name[2]!.replace(/^,\s*/, "").trim();
          if (letters !== "") intro.push(letters);
          continue;
        }
      }
      if (readContact(line, contact).length > 12) intro.push(oneLine(plain));
      continue;
    }
    if (section.kind === "skills" || section.kind === "other") {
      // A wrapped line carries on the line above it: after a bullet, or after a comma or "|" in a narrow column.
      const above = section.lines.at(-1);
      if (above !== undefined && !isBullet && ((lastWasBullet && /^[a-z(]/.test(plain)) || /[,|]$/.test(above))) section.lines[section.lines.length - 1] += ` ${plain}`;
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
    // A wrapped bullet's next line, in small letters. Text copied out of a PDF viewer had its bullets joined already,
    // and a line in small letters there may be a project's name.
    if (entry && lastWasBullet && /^[a-z(]/.test(plain) && entry.bullets.length > 0 && !section.pasted) {
      entry.bullets[entry.bullets.length - 1] += ` ${plain}`;
      continue;
    }
    lastWasBullet = false;
    // A heading line that ends with a comma was wrapped: "Example College of Education," then "Mysuru".
    if (entry && entry.bullets.length === 0 && /,$/.test(entry.headers.at(-1) ?? "")) {
      entry.headers[entry.headers.length - 1] += ` ${plain}`;
      continue;
    }
    if (section.kind === "education" && entry && entry.headers.length > 0 && DETAIL.test(plain) && !DEGREE_WORDS.test(plain.split(":")[0]!)) {
      entry.bullets.push(plain);
      continue;
    }
    const school = section.kind === "education";
    const startsEntry =
      !entry ||
      entry.bullets.length > 0 ||
      // A role's heading has up to three lines, besides one with only its place or dates ("Chicago, IL" on its own).
      // A school's has no bullets after it to end it, so it ends at the next school, degree or dates instead.
      entry.headers.filter((h) => !placeOrDatesOnly(h)).length >= (school ? 5 : 3) ||
      // Each entry has one set of dates, and each school entry one school and one degree.
      (DATES.test(plain) && entry.headers.some((h) => DATES.test(h))) ||
      (school && SCHOOL_WORDS.test(plain) && entry.headers.some((h) => SCHOOL_WORDS.test(h))) ||
      (school && DEGREE_LINE.test(plain) && entry.headers.some((h) => DEGREE_LINE.test(h)));
    if (startsEntry) entries.push({ headers: [plain], bullets: [] });
    else entry.headers.push(plain);
  }

  let markedPrivate = 0;
  const factLine = (text: string, personal = false): string => {
    const fact = oneLine(text);
    if (personal || touchesProtectedTopic(fact)) {
      markedPrivate++;
      return `- [private] ${fact}`;
    }
    return `- ${fact}`;
  };
  const toCheck: string[] = [];
  /** A heading, with what to check about it as notes under it, which the facts file does not read as facts. */
  const checked = (kind: HeadingKind, { heading, check }: Heading): string[] => {
    for (const sentence of check) {
      // A heading that touches a private subject is never quoted to the chat app.
      const shown = touchesProtectedTopic(sentence) ? 'Tukole was not sure how to read one of these headings. It is marked "Check" in the file.' : sentence;
      toCheck.push(`${kind === "work" ? "Work" : "Education"}: ${shown}`);
    }
    return [heading, ...check.map((sentence) => `<!-- Check: ${sentence.replace(/-->/g, "->")} -->`)];
  };
  const counts = { work: 0, projects: 0, education: 0, skills: 0, other: 0, markedPrivate: 0 };
  const out: string[] = [
    "# My facts",
    "",
    `<!-- tukole:facts v1 -->`,
    `<!-- Proposed by Tukole on ${today} from the text you gave. Every line below is copied from that text; nothing was added.`,
    "     Lines about work authorization, visas or personal questions are marked [private]. Check the headings: a Work heading",
    '     reads "Work: Title | Company | Dates | Place". A "Check" note under a heading says what Tukole was not sure of.',
    "     Edit anything here, then tell the chat app to approve it. -->",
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
    out.push("## Summary", ...intro.map((line) => factLine(line)), "");
    counts.other += intro.length;
  }
  for (const s of sections) {
    if (s.kind === "skills") {
      out.push("## Skills", ...s.lines.map((line) => factLine(line)), "");
      counts.skills += s.lines.length;
      continue;
    }
    if (s.kind === "other") {
      if (s.lines.length === 0) continue;
      // Certifications go on the resume: the facts file prints its "Additional" lines, each "Label: words".
      if (CERTIFICATIONS.test(s.heading.toLowerCase().replace(QUALIFIERS, ""))) {
        out.push("## Additional", ...s.lines.map((line) => factLine(`${s.heading}: ${line}`, s.personal)), "");
        counts.other += s.lines.length;
        continue;
      }
      // The facts file reads an "Additional" section as resume lines only, so those lines go in as plain facts.
      out.push(`## ${/^additional\b/i.test(s.heading) ? "Other facts" : s.heading}`, ...s.lines.map((line) => factLine(line, s.personal)), "");
      counts.other += s.lines.length;
      continue;
    }
    for (const entry of s.entries) {
      if (s.kind === "work") {
        out.push(...checked("work", workHeading(entry, s.pasted)), ...entry.bullets.map((line) => factLine(line)), "");
        counts.work++;
      } else if (s.kind === "project") {
        out.push(projectHeading(entry), ...entry.bullets.map((line) => factLine(line)), "");
        counts.projects++;
      } else if (s.kind === "education") {
        const school = educationLines(entry);
        out.push(...checked("education", school), ...school.details.map((line) => factLine(line)), "");
        counts.education++;
      }
    }
  }
  counts.markedPrivate = markedPrivate;
  return { markdown: `${out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`, counts, toCheck };
}
