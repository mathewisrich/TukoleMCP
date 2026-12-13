import type { MasterResume } from "../resume/master.ts";
import { educationDates } from "../resume/education-dates.ts";
import { touchesProtectedTopic } from "../safety/privacy.ts";
import { withoutAccents } from "../strings.ts";

/**
 * The user's facts, in one plain file they can read and edit (facts.md). Every
 * resume line, form answer and message Tukole helps write traces back to a line
 * here, and nothing is ever made up.
 *
 * The file is Markdown with a few shapes:
 *
 *   ## Contact                      "- Name: ...", "- Email: ..."
 *   ## Work: Title | Company | Jan 2023 - Present | Austin, TX
 *   ## Project: Name | Tools
 *   ## Education: School | Degree | 2019 - 2023 | City
 *   ## Skills                       "- Languages: Go, TypeScript"
 *   ## Do not contact               one company per line
 *   ## Private: form answers        "- Authorized to work in the US: Yes"
 *   ## Anything else                one fact per line
 *
 * A fact is a line that starts with "- ". Plain paragraphs are notes to the
 * reader and are not facts, except under "Do not contact", where each line is a
 * company. Anything under a heading with "private" in it, and any line marked
 * "[private]", stays on this machine: it is never in a tool result, so it never
 * reaches a model.
 *
 * A heading is read at any level ("#" to "######"), and as the ways people write
 * one by hand: a whole line in bold, and, when it says private, a line underlined
 * with "---", "##" with no space, or a short or colon-ended line ("Private notes:").
 * A private heading holds everything down to the next heading of the same or a
 * higher level, and a bullet indented under a private bullet is private too.
 */

export const FACTS_TEMPLATE = `# My facts

<!-- tukole:facts v1 -->
Tukole reads this file each time it is asked. Edit it freely: it stays on this computer.
Each fact is one line that starts with "- ". Everything Tukole helps write for you traces back to a line here.

Private: anything under a heading with the word "private" in it, and any line that starts
with "- [private]", stays on this computer. It is never shown to the chat app's model.

Work, projects and education go under headings like these (copy the shape, fill in your own):

    ## Work: Job title | Company | Jan 2023 - Present | City or Remote
    - What you built, what it does, and what came of it.

    ## Project: Project name | Tools it uses
    - What it does and who uses it.

    ## Education: School | Degree | 2019 - 2023 | City

The chat app can also read your resume and propose this file for you (import_profile).

## Contact
- Name:
- Email:
- Phone:
- Location:
- LinkedIn:
- GitHub:
- Website:

## Skills
- Languages:
- Tools:

## Other facts

## Do not contact
Companies Tukole never looks up people at or drafts messages for, one per line.
Your current employer (a Work entry that ends in Present) is added by itself.

## Private: form answers
Tukole types these into application forms itself, only on plainly worded questions with exactly
one matching choice, and shows them back for you to check. They never go to a model. Leave a line
empty to answer that question yourself on each form.
- Authorized to work in the US (Yes or No):
- Will need visa sponsorship now or in the future (Yes or No):
- Countries you are authorized to work in:
- Country of citizenship:
- Permanent resident of another country (Yes or No):
- Gender:
- Veteran status:
- Hispanic or Latino (Yes or No):
- Race or ethnicity:
- Disability:
- Pronouns:
- Home address:
- Postal code:
- State you live in:
- Country you live in:
`;

export interface Fact {
  /** Stable for a line in place: an entry's bullets are numbered in order, unless the line names its own id with {#id}. */
  id: string;
  text: string;
  /** The heading it sits under. */
  section: string;
  isPrivate: boolean;
  /** Its line in the file, from 1. */
  line: number;
}

export interface Profile {
  /** Contact details printed on a resume anyway: name, email, phone, place, links. */
  contact: Record<string, string>;
  /** The resume as data, with every bullet's id. Private lines are not in it. */
  master: MasterResume;
  /** Every fact line, private ones marked. Resume bullets are facts too. */
  facts: Fact[];
  /**
   * What Tukole types into application forms, by the keys the form filler uses. The private answers are here
   * too: this map never goes into a tool result.
   */
  answers: Map<string, { label: string; value: string }>;
  /** The answer keys whose value came from a private part of the file. What is typed for them is never shown. */
  privateAnswers: Set<string>;
  /** Companies Tukole finds nobody at and drafts nothing for: the current employer and the "Do not contact" list. */
  blocked: string[];
  /** The companies typed under "Do not contact", with or without a dash. */
  doNotContact: string[];
  /** How many lines are marked private (form answers not counted). */
  privateCount: number;
  /** Lines Tukole could not read as meant, said plainly so the user can fix them. */
  notes: string[];
}

type Kind = "contact" | "work" | "project" | "education" | "skills" | "additional" | "blocked" | "answers" | "other";

/** A role, project or school heading. It names a job or a place, so the words after its prefix decide nothing else. */
const NAMED_KINDS: readonly (readonly [Kind, RegExp])[] = [
  ["work", /^(work|experience|job|role|employment)\s*:/i],
  ["project", /^projects?\s*:/i],
  ["education", /^education\s*:/i],
];
const isNamed = (kind: Kind): boolean => kind === "work" || kind === "project" || kind === "education";

/**
 * What a heading holds, decided by its prefix first. "Work: Form Answers Specialist | Initech" is a job. Any other
 * heading that says "form answers", or "answers" with "form" or "application", is the user's saved form answers, however
 * it is typed: "Private: form answers", "Form answers:", "My form answers", "Form answers (private)", "Application answers".
 * The approve tool leaves the same sections out of an import (formAnswersLines).
 */
function kindOf(heading: string): Kind {
  const h = heading.trim();
  for (const [kind, pattern] of NAMED_KINDS) if (pattern.test(h)) return kind;
  if (/\bform\s+answers\b/i.test(h) || (/\banswers\b/i.test(h) && /\b(?:forms?|applications?)\b/i.test(h))) return "answers";
  if (/^(contact|about me|basics)\b/i.test(h)) return "contact";
  if (/^(technical\s+)?skills\b/i.test(h)) return "skills";
  if (/^additional\b/i.test(h)) return "additional";
  if (/^(do not contact|don'?t contact|never contact|blocked)\b/i.test(h)) return "blocked";
  return "other";
}

const CONTACT_KEYS: readonly (readonly [string, RegExp])[] = [
  ["full_name", /^(full |legal |your )?name$/i],
  ["email", /^e-?mail( address)?$/i],
  ["phone", /^(phone|mobile|cell)( number)?$/i],
  ["location", /^(location|city|based in|home city|where you live)$/i],
  ["linkedin", /^linkedin\b/i],
  ["github", /^github\b/i],
  ["website", /^(website|portfolio|site|personal site|web site|homepage)$/i],
  ["current_company", /^current (company|employer)$/i],
  ["current_title", /^current (title|role|job title)$/i],
];

/** Form answers by their label in the file. A label may also be the key itself ("authorized_to_work"). */
const ANSWER_KEYS: readonly (readonly [string, RegExp])[] = [
  ["requires_sponsorship", /sponsor/i],
  ["authorized_countries", /countr(y|ies)\b.*authori[sz]ed|authori[sz]ed.*countr(y|ies)/i],
  ["authorized_to_work", /authori[sz]ed to work|work authori[sz]ation/i],
  ["work_status", /work status|visa status|immigration status/i],
  ["resident_elsewhere", /permanent resident/i],
  ["citizenship", /citizenship/i],
  ["hispanic_latino", /hispanic|latin[oax]/i],
  ["race", /\brace\b|ethnic/i],
  ["gender", /\bgender\b/i],
  ["veteran", /veteran/i],
  ["disability", /disab/i],
  ["pronouns", /pronoun/i],
  ["employed_before", /ever worked|worked (at|for) (the|this) company|employed (here|by the company) before/i],
  ["home_address", /address/i],
  ["postal_code", /\bzip\b|postal/i],
  ["state", /^state\b|state (you live|of residence)/i],
  ["country", /^country\b|country (you live|of residence)/i],
  ["school", /^school\b|^university\b/i],
  ["degree", /^degree\b/i],
  ["current_company", /current (company|employer)|most recent employer/i],
  ["current_title", /current (title|job title)|most recent (job )?title/i],
];

const ALL_KEYS = new Set([...CONTACT_KEYS, ...ANSWER_KEYS].map(([key]) => key));
const keyFor = (table: readonly (readonly [string, RegExp])[], label: string): string | null => {
  const plain = label.trim().toLowerCase();
  if (ALL_KEYS.has(plain) && table.some(([key]) => key === plain)) return plain;
  return table.find(([, pattern]) => pattern.test(label.trim()))?.[0] ?? null;
};

/** The same key for a blank starter line and an answer the user has already given. */
export const formAnswerKey = (label: string): string | null => keyFor(ANSWER_KEYS, label);

const BULLET = /^ {0,2}[-*•]\s+(.*)$/;
/**
 * The private mark, the ways people write it: "[private]" or "(private)" anywhere in the line, with spaces inside
 * or bold around it, or "private:" at the start. "My salary is 85k [private]" is as private as "[private] My salary".
 * Some editors save the brackets escaped, "\[private\]": that is the mark too.
 */
const MARK = String.raw`[*_]{0,2}\\?[\[(]\s*private\s*\\?[\])][*_]{0,2}`;
const PRIVATE_MARK = new RegExp(MARK, "i");
const PRIVATE_MARKS = new RegExp(String.raw`\s*${MARK}\s*`, "gi");
const PRIVATE_LEAD = /^[*_]{0,2}private[*_]{0,2}\s*[:–-]\s*/i;
/** "private" as a word, but not the finance and tech phrases that only contain it ("Private Equity", "private key"). */
const SAYS_PRIVATE =
  /\bprivate\b(?!\s+(?:equity|credit|debt|capital|banking|bank|banker|wealth|markets?|sector|clients?|client|school|practice|company|companies|placement|label|cloud|network|key|keys|beta|repo|repos|repositories|api|members?|methods?))/i;
const OWN_ID = /\s*\{#([A-Za-z0-9][A-Za-z0-9_-]{0,60})\}\s*$/;

export const slug = (text: string): string =>
  withoutAccents(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "") || "entry";

/**
 * Dates of a job held now: "Jan 2023 - Present", "2021 - current", "since 2022", a range left open ("2023 -"), and
 * "2018 - Till Date" or "2019 - Date" as Indian and Nigerian resumes write it.
 */
const runsToNow = (dates: string): boolean => /\b(?:present|current|now|today|ongoing|till date|to date)\b|^\s*since\b|[-–—]\s*(?:date\s*)?$/i.test(dates);

/** "Label: value", or null when the line has no colon. */
function keyValue(text: string): { label: string; value: string } | null {
  const at = text.indexOf(":");
  if (at <= 0) return null;
  return { label: text.slice(0, at).trim(), value: text.slice(at + 1).trim() };
}

const parts = (heading: string): string[] => heading.replace(/^[^:]*:/, "").split("|").map((p) => p.trim());

interface Item {
  text: string;
  isPrivate: boolean;
  line: number;
  ownId: string | null;
}

interface RawSection {
  heading: string;
  kind: Kind;
  isPrivate: boolean;
  line: number;
  /** 1 to 6, as the number of "#" says. */
  level: number;
  items: Item[];
}

interface Section extends RawSection {
  id: string;
}

/**
 * Whether a heading makes what is under it private. A job, school or project heading names a place ("Private Duty
 * Nurse", "Private University"): it is private only when marked. Any other heading with the word "private" in it is
 * private, whatever follows the word.
 */
const headingIsPrivate = (title: string, kind: Kind): boolean => (isNamed(kind) ? PRIVATE_MARK.test(title) || PRIVATE_LEAD.test(title) : /\bprivate\b/i.test(title));

/** A heading that reads like the user's form answers but is not read as them ("My answers", "Private answers"). */
const looksLikeAnswers = (title: string): boolean => /\banswers?\b/i.test(title) && !/\binterview/i.test(title);

/** One line of the file as Tukole reads it. */
type Line =
  | { role: "blank" }
  | { role: "heading"; level: number; title: string }
  | { role: "underline" }
  | { role: "bullet"; indent: number; text: string }
  | { role: "text"; text: string };

/** "## Title", "#Title", "## Title ##". Seven "#" is not a heading. */
const ATX = /^ {0,3}(#{1,6})(?!#)([ \t]*)(.*?)[ \t]*#*[ \t]*$/;
/** The line under an underlined heading: "===" for one "#", "---" for two. */
const UNDERLINE = /^ {0,3}(={3,}|-{3,})[ \t]*$/;
/** A whole line in bold, read as a heading: "**Private notes**", "__Notes:__". */
const BOLD_LINE = /^ {0,3}(\*\*|__)(?=\S)(.+?)(?<=\S)\1[ \t]*:?[ \t]*$/;
/** A whole line in italics. */
const ITALIC_LINE = /^ {0,3}([*_])(?=\S)(.+?)(?<=\S)\1[ \t]*:?[ \t]*$/;
/** Levels below Markdown's six: a bold line, then a plain line that says private. */
const BOLD_LEVEL = 7;
const PLAIN_LEVEL = 8;

/** Each line's text with comments taken out. Comments are notes to the reader, never facts. */
function visibleText(markdown: string): string[] {
  let inComment = false;
  return markdown.split(/\r?\n/).map((raw) => {
    let text = raw;
    if (inComment) {
      const end = text.indexOf("-->");
      if (end < 0) return "";
      inComment = false;
      text = text.slice(end + 3);
    }
    text = text.replace(/<!--[\s\S]*?-->/g, "");
    const open = text.indexOf("<!--");
    if (open >= 0) {
      inComment = true;
      text = text.slice(0, open);
    }
    return text;
  });
}

function classify(texts: readonly string[]): Line[] {
  const lines: Line[] = [];
  for (let i = 0; i < texts.length; i++) {
    const text = texts[i]!;
    if (text.trim() === "") {
      lines.push({ role: "blank" });
      continue;
    }
    const atx = ATX.exec(text);
    // Without the space Markdown reads no heading ("#1 in sales"), so "##Private notes" is read as one only when it
    // says private: reading it can then only keep more on this computer.
    if (atx && atx[3] !== "" && (atx[2] !== "" || headingIsPrivate(atx[3]!, kindOf(atx[3]!)))) {
      lines.push({ role: "heading", level: atx[1]!.length, title: atx[3]! });
      continue;
    }
    const bullet = BULLET.exec(text);
    if (bullet) {
      lines.push({ role: "bullet", indent: text.length - text.trimStart().length, text: bullet[1]! });
      continue;
    }
    // An underlined heading, "Private notes" over "-----", is read when it says private. A rule under any other line
    // changes nothing, as before, and neither does one under a line that carries the mark: "[private] Soylent Co"
    // over "---" is a marked line followed by a rule, so the company stays on the Do not contact list.
    const under = UNDERLINE.exec(texts[i + 1] ?? "");
    const title = text.trim();
    if (under && !/^ {4}/.test(text) && !PRIVATE_MARK.test(title) && headingIsPrivate(title, kindOf(title))) {
      lines.push({ role: "heading", level: under[1]!.startsWith("=") ? 1 : 2, title }, { role: "underline" });
      i++;
      continue;
    }
    lines.push({ role: "text", text });
  }
  return lines;
}

const normal = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
/** The starter file's own lines under a heading, so they are never read as the user's. */
function starterLines(heading: string): Set<string> {
  const lines = FACTS_TEMPLATE.split("\n");
  const out = new Set<string>();
  for (const line of lines.slice(lines.indexOf(`## ${heading}`) + 1)) {
    if (line.startsWith("## ")) break;
    if (line.trim() !== "") out.add(normal(line));
  }
  return out;
}
const STARTER_DO_NOT_CONTACT = starterLines("Do not contact");

/** A plain line under "Do not contact": a company, unless it is the starter file's own words or has no letter in it. */
function companyLine(text: string): Item | null {
  if (STARTER_DO_NOT_CONTACT.has(normal(text))) return null;
  let name = text.trim().replace(/^\d+[.)]\s+/, "").replace(/^(\*\*|__)(.+)\1$/, "$2");
  const isPrivate = PRIVATE_LEAD.test(name) || PRIVATE_MARK.test(name);
  name = name.replace(PRIVATE_LEAD, "").replace(PRIVATE_MARKS, " ").trim();
  return /[\p{L}\p{N}]/u.test(name) ? { text: name, isPrivate, line: 0, ownId: null } : null;
}

interface Walk {
  sections: RawSection[];
  /** For each line, from 0: the index of the section it is in, or null before the first. */
  sectionOf: (number | null)[];
  /** The lines, from 0, that are headings or a heading's underline. */
  headingLines: Set<number>;
  notes: string[];
}

/**
 * Reads the file's lines into sections. A "##" heading, a role, project, school, contact, skills, "Do not contact" or
 * form answers heading at any level, or another heading at the level of the section it follows starts a section. A
 * deeper heading ("### Highlights" under a job) keeps the section it is in. Privacy runs by level: a private heading
 * holds everything down to the next heading of the same or a higher level, whichever section it falls in.
 */
function walk(markdown: string): Walk {
  const lines = classify(visibleText(markdown));
  const sections: RawSection[] = [];
  const sectionOf: (number | null)[] = [];
  const headingLines = new Set<number>();
  const notes: string[] = [];
  let current: RawSection | null = null;
  let privatePart: { level: number; line: number; noted: boolean } | null = null;
  /** The bullets above this one in an indented list, to say whether one it sits under is private. */
  let parents: { indent: number; isPrivate: boolean }[] = [];

  const heading = (level: number, title: string, line: number): void => {
    if (privatePart && level <= privatePart.level) privatePart = null;
    const kind = level <= 6 ? kindOf(title) : "other";
    const isPrivate = level <= 6 ? headingIsPrivate(title, kind) : SAYS_PRIVATE.test(title) || PRIVATE_MARK.test(title);
    if (isPrivate && !privatePart) privatePart = { level, line, noted: false };
    parents = [];
    // Said by line number only: a heading may say what the user keeps private.
    const answersLike = !isNamed(kindOf(title)) && (kindOf(title) === "answers" || looksLikeAnswers(title));
    if (answersLike && kind !== "answers") {
      notes.push(
        `line ${line}: this heading is not read as your form answers, so Tukole does not type the lines under it into forms; name it "## Private: form answers" to have them used` +
          (privatePart ? "" : ". Until then the chat app can see them"),
      );
    }
    if (level > 6) return;
    const starts = kind !== "other" || level === 2 || (current !== null && level > 1 && level <= current.level);
    if (!starts) return;
    if (privatePart && privatePart.level === 1 && privatePart.line !== line && !privatePart.noted) {
      privatePart.noted = true;
      notes.push(`line ${privatePart.line}: this heading has one "#" and says private, so everything below it stays on this computer, the "##" parts under it too, down to the next heading with one "#"`);
    }
    current = { heading: title, kind, isPrivate: privatePart !== null, line, level, items: [] };
    sections.push(current);
  };

  lines.forEach((l, i) => {
    const line = i + 1;
    if (l.role === "heading") {
      heading(l.level, l.title, line);
      headingLines.add(i);
    } else if (l.role === "underline") {
      headingLines.add(i);
    } else if (l.role === "bullet" && current) {
      while (parents.length > 0 && parents.at(-1)!.indent >= l.indent) parents.pop();
      let item = l.text.trim();
      const isPrivate = PRIVATE_LEAD.test(item) || PRIVATE_MARK.test(item) || privatePart !== null || (parents.at(-1)?.isPrivate ?? false);
      parents.push({ indent: l.indent, isPrivate });
      item = item.replace(PRIVATE_LEAD, "").replace(PRIVATE_MARKS, " ").trim();
      // The word without the mark: say so by line number only, so the user can mark it before the model sees it.
      // Form answers and the "Do not contact" list never reach the model, so they need no mark.
      const shown = current.kind !== "answers" && current.kind !== "blocked";
      if (shown && !isPrivate && !current.isPrivate && SAYS_PRIVATE.test(item)) {
        notes.push(`line ${line}: has the word "private" but no mark, so the chat app can see it; start it with "[private]" to keep it on this computer`);
      }
      const own = OWN_ID.exec(item);
      if (own) item = item.slice(0, own.index).trim();
      if (item !== "") current.items.push({ text: item, isPrivate, line, ownId: own?.[1] ?? null });
    } else if (l.role === "text") {
      // "One per line", as the starter file says: a company typed without a dash is still on the list.
      if (current?.kind === "blocked") {
        const company = companyLine(l.text);
        if (company) current.items.push({ ...company, isPrivate: company.isPrivate || privatePart !== null, line });
      } else {
        const text = l.text.trim();
        const bold = BOLD_LINE.exec(text);
        // "_Private notes_": "_" is a word character, so the word is looked for with the emphasis marks taken off.
        const saysPrivate = SAYS_PRIVATE.test(text.replace(/[*_]+/g, " ")) || PRIVATE_MARK.test(text);
        if (bold) {
          heading(BOLD_LEVEL, bold[2]!.replace(/:\s*$/, ""), line);
          headingLines.add(i);
        } else if (saysPrivate && (text.endsWith(":") || ITALIC_LINE.test(text) || text.split(/\s+/).length <= 4)) {
          // "Private notes:", "_Private_", "Keep these private": a plain line that names a private part is read as its
          // heading. Any other plain line is a note to the reader, as before.
          heading(PLAIN_LEVEL, text.replace(/^[*_]+(?=\S)|(?<=\S)[*_]+(?=:?\s*$)/g, ""), line);
          headingLines.add(i);
        }
      }
    }
    sectionOf.push(current ? sections.length - 1 : null);
  });
  return { sections, sectionOf, headingLines, notes };
}

/**
 * The lines of a facts file that are the user's form answers: each answers heading and every line under it, from 1,
 * read the same way parseFacts reads them. approve_profile_import leaves them out of an import.
 */
export function formAnswersLines(markdown: string): { line: number; heading: boolean }[] {
  const { sections, sectionOf, headingLines } = walk(markdown);
  return sectionOf.flatMap((s, i) => (s !== null && sections[s]!.kind === "answers" ? [{ line: i + 1, heading: headingLines.has(i) }] : []));
}

/** Reads the facts file. Never throws on a badly written line: it is skipped and named in `notes`. */
export function parseFacts(markdown: string): Profile {
  const read = walk(markdown);
  const notes = read.notes;
  const usedIds = new Set<string>();
  const uniqueId = (base: string): string => {
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);
    return id;
  };
  const sections: Section[] = read.sections.map((s) => {
    const title = s.heading;
    const base = s.kind === "work" || s.kind === "project" ? slug(parts(title)[s.kind === "work" ? 1 : 0] || parts(title)[0] || title) : slug(title);
    return { ...s, id: uniqueId(base) };
  });

  const contact: Record<string, string> = {};
  const answers = new Map<string, { label: string; value: string }>();
  const facts: Fact[] = [];
  const blocked: string[] = [];
  const doNotContact: string[] = [];
  const master: MasterResume = { basics: { name: "", contacts: [] }, education: [], experience: [], projects: [], skills: [], additional: [] };
  let privateCount = 0;
  const privateAnswers = new Set<string>();
  const setAnswer = (key: string, label: string, value: string, isPrivate = false): void => {
    if (value === "" || answers.has(key)) return;
    answers.set(key, { label, value });
    if (isPrivate) privateAnswers.add(key);
  };

  for (const s of sections) {
    const live = s.items.filter((it) => !(s.isPrivate || it.isPrivate));
    if (s.kind !== "answers") privateCount += s.items.length - live.length;
    if (s.kind === "contact") {
      for (const it of s.items) {
        const kv = keyValue(it.text);
        const isPrivate = s.isPrivate || it.isPrivate;
        // A private contact line may hold a form answer too: an import writes "- [private] Home address: ...".
        const key = kv ? (keyFor(CONTACT_KEYS, kv.label) ?? (isPrivate ? keyFor(ANSWER_KEYS, kv.label) : null)) : null;
        if (!kv || kv.value === "") continue;
        if (!key) {
          facts.push({ id: uniqueId(`${s.id}-${slug(kv.label)}`), text: it.text, section: s.heading, isPrivate, line: it.line });
          continue;
        }
        if (isPrivate) {
          setAnswer(key, kv.label, kv.value, true);
          continue;
        }
        contact[key] ??= kv.value;
      }
      continue;
    }
    if (s.kind === "answers") {
      for (const it of s.items) {
        const kv = keyValue(it.text);
        if (!kv) {
          notes.push(`line ${it.line}: a form answer needs "question: answer"`);
          continue;
        }
        const key = formAnswerKey(kv.label);
        if (!key) {
          // By line number only: what the user typed here never reaches a model, in a note either.
          if (kv.value !== "") notes.push(`line ${it.line}: Tukole does not know which form question this line answers, so it is not used`);
          continue;
        }
        // The form answers never go to a model, whatever their heading says, so every one of them is held back.
        setAnswer(key, kv.label, kv.value, true);
      }
      continue;
    }
    if (s.kind === "blocked") {
      for (const it of s.items) blocked.push(it.text);
      doNotContact.push(...s.items.map((it) => it.text));
      continue;
    }
    if (s.kind === "skills") {
      for (const it of live) {
        const kv = keyValue(it.text);
        // A comma inside brackets is part of the skill: "Claude API (tool use, prompt caching)" is one skill.
        const items = (kv ? kv.value : it.text).split(/\s*[,;]\s*(?![^()]*\))/).filter(Boolean);
        const label = kv?.label ?? "Skills";
        // Lines under one label are one group: skills listed a few to a line ("Go, Python", then "Kafka, Redis")
        // show once, under one "Skills", not as a "Skills" line each.
        const group = master.skills.find((g) => g.label.toLowerCase() === label.toLowerCase());
        if (group) group.items.push(...items.filter((item) => !group.items.includes(item)));
        else if (items.length > 0) master.skills.push({ label, items });
      }
      continue;
    }
    if (s.kind === "additional") {
      for (const it of live) {
        const kv = keyValue(it.text);
        if (kv && kv.value !== "") master.additional.push({ label: kv.label, text: kv.value });
      }
      continue;
    }
    // Work, projects, education and other facts: each line is a fact with an id.
    let n = 0;
    const bullets: { id: string; text: string }[] = [];
    for (const it of s.items) {
      n++;
      const id = it.ownId ? uniqueId(it.ownId) : uniqueId(`${s.id}-${n}`);
      const isPrivate = s.isPrivate || it.isPrivate;
      facts.push({ id, text: it.text, section: s.heading, isPrivate, line: it.line });
      if (!isPrivate) bullets.push({ id, text: it.text });
    }
    if (s.isPrivate) continue;
    const p = parts(s.heading);
    if (s.kind === "work") {
      const [title = "", org = "", dates = "", location = ""] = p;
      if (org === "") notes.push(`line ${s.line}: a Work heading reads "Work: Title | Company | Dates | Place"; this one has no company`);
      master.experience.push({ id: s.id, title, org, dates, location, bullets });
    } else if (s.kind === "project") {
      const [name = "", stack = ""] = p;
      master.projects.push({ id: s.id, name, stack, bullets });
    } else if (s.kind === "education") {
      const [school = "", degree = "", dates = "", location = ""] = p;
      master.education.push({ school, degree, dates, location });
    }
  }

  master.basics = {
    name: contact["full_name"] ?? "",
    contacts: ["email", "phone", "linkedin", "github", "website"].map((k) => contact[k]).filter((v): v is string => Boolean(v)),
    ...(contact["location"] ? { location: contact["location"] } : {}),
  };
  // What a form asks that the contact details and the resume already say.
  const name = contact["full_name"]?.trim().split(/\s+/) ?? [];
  if (name.length >= 2) {
    setAnswer("first_name", "First name", name[0]!);
    setAnswer("last_name", "Last name", name.at(-1)!);
  }
  for (const key of ["full_name", "email", "phone", "location", "linkedin", "github", "website", "current_company", "current_title"]) {
    if (contact[key]) setAnswer(key, key.replace(/_/g, " "), contact[key]!);
  }
  const now = master.experience.find((e) => runsToNow(e.dates));
  if (now) {
    setAnswer("current_company", "Current employer", now.org);
    setAnswer("current_title", "Current job title", now.title);
  }
  const school = master.education[0];
  if (school) {
    setAnswer("school", "School", school.school);
    setAnswer("degree", "Degree", school.degree);
    // The first school's month and year, for a form's education block (Greenhouse).
    const when = educationDates(school.dates ?? "");
    if (when.startMonth) setAnswer("education_start_month", "First school on your resume: start month", when.startMonth);
    if (when.startYear) setAnswer("education_start_year", "First school on your resume: start year", when.startYear);
    if (when.endMonth) setAnswer("education_end_month", "First school on your resume: end month", when.endMonth);
    if (when.endYear) setAnswer("education_end_year", "First school on your resume: end (or expected) year", when.endYear);
  }
  // The current employer, its people and its customers are never contacted.
  for (const e of master.experience) if (runsToNow(e.dates) && e.org) blocked.push(e.org);
  const employer = answers.get("current_company")?.value;
  if (employer) blocked.push(employer);

  return {
    contact,
    master,
    facts,
    answers,
    privateAnswers,
    blocked: [...new Set(blocked.map((b) => b.trim()).filter(Boolean))],
    doNotContact,
    privateCount,
    notes,
  };
}

/**
 * True when the file says nothing about the user yet: the template, untouched. A "Do not contact" list or an
 * "Additional" line is something the user typed, so a file holding only that is not empty, and an import never
 * replaces it.
 */
export function isEmptyProfile(profile: Profile): boolean {
  return (
    profile.facts.length === 0 &&
    Object.keys(profile.contact).length === 0 &&
    profile.master.skills.length === 0 &&
    profile.master.additional.length === 0 &&
    profile.doNotContact.length === 0
  );
}

/** The facts a chat model may see: not marked private and not about a private answer. */
export function shareableFacts(facts: readonly Fact[]): { facts: { id: string; text: string; from: string }[]; markedPrivate: number; aboutPrivateAnswers: number } {
  let markedPrivate = 0;
  let aboutPrivateAnswers = 0;
  const out: { id: string; text: string; from: string }[] = [];
  for (const f of facts) {
    if (f.isPrivate) markedPrivate++;
    else if (touchesProtectedTopic(`${f.section}\n${f.text}`)) aboutPrivateAnswers++;
    else out.push({ id: f.id, text: f.text, from: f.section });
  }
  return { facts: out, markedPrivate, aboutPrivateAnswers };
}

/** The template's own sections that a proposal leaves out, so an approved import still has them. */
export function templateTail(): string {
  const at = FACTS_TEMPLATE.indexOf("## Do not contact");
  return FACTS_TEMPLATE.slice(at);
}
