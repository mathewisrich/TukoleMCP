import { namesIn, numbersIn } from "../resume/fact-check.ts";
import { escapeRegExp, withoutAccents } from "../strings.ts";

/**
 * A company name with case, accents, punctuation and "&" or "and" taken out, so "Société Générale" is
 * "Societe Generale" and "Johnson & Johnson" is "Johnson and Johnson".
 */
const companyKey = (text: string): string =>
  withoutAccents(text).toLowerCase().replace(/&|\band\b/g, "").replace(/[^a-z0-9]/g, "");

/** True when a company name matches one on the blocked list, ignoring case, accents and punctuation. */
export function isBlockedCompany(company: string, blocked: readonly string[]): boolean {
  const name = companyKey(company);
  return blocked.some((entry) => {
    const b = companyKey(entry);
    return b !== "" && (name === b || name.includes(b) || b.includes(name));
  });
}

/** The person a message is written to, as far as it is known. */
export interface Recipient {
  name?: string;
  title?: string;
  company?: string;
  email?: string;
}

/**
 * The blocked company a person works at, read from every place it shows: their company, the employer named in their
 * title ("Recruiter at Acme Pay", "Talent @ Acme"), and their email's domain (pat@acmepay.com). Null when none is.
 * The user's current employer, its people and its customers are never contacted.
 */
export function blockedRecipient(to: Recipient, blocked: readonly string[]): string | null {
  const places: string[] = [];
  if (to.company?.trim()) places.push(to.company);
  // In a title only the employer after " at " or "@" counts: role words ("Recruiter") are no company.
  for (const part of (to.title ?? "").split(/\s+at\s+|\s*@\s*/i).slice(1)) if (part.trim()) places.push(part.split(/[|,(]/)[0]!);
  const domain = /@([a-z0-9.-]+\.[a-z]{2,})\s*$/i.exec(to.email?.trim() ?? "")?.[1];
  if (domain) places.push(domainName(domain));
  for (const place of places) {
    const hit = blocked.find((entry) => isBlockedCompany(place, [entry]));
    if (hit) return hit;
  }
  return null;
}

/** "mail.acmepay.co.uk" → "acmepay": the part of a domain that names the company. */
function domainName(domain: string): string {
  const parts = domain.toLowerCase().split(".").filter(Boolean);
  const tail = parts.length >= 3 && /^(co|com|org|net|ac|gov)$/.test(parts[parts.length - 2]!) ? 3 : 2;
  return parts[parts.length - tail] ?? "";
}

export type Channel = "linkedin note" | "linkedin message" | "email";

/** What each channel takes. A connection note is counted in characters, because LinkedIn cuts it there. */
export const CHANNEL_LIMITS: Record<Channel, { characters?: number; words?: number }> = {
  "linkedin note": { characters: 200 },
  "linkedin message": { words: 75 },
  email: { words: 120 },
};

const WORN = /\b(i hope (this|you)|hope you(['’]re| are) (doing )?well|i came across your profile|passionate|excited|thrilled|would love|reach(ing)? out|touch base|quick call|pick your brain|any opportunities|just following up|bumping this|synerg\w+|leverage)\b/gi;
const NOT_FOR_A_NOTE = /\b(visa|sponsor\w*|work authori[sz]ation|h-?1b|opt\b|cpt\b|f-?1 (?:visa|student|status)|green card|citizenship|permanent residen\w*|immigra\w+|salary|compensation)\b/gi;
/** An email address written in a message. */
const ADDRESS = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;
/** A sentence in the sender's own voice: a claim about them. */
const FIRST_PERSON = /\b(?:i|i['’](?:m|ve|d|ll)|my|mine|we|we['’](?:re|ve)|our|ours)\b/i;
/** Capitalised words that name nothing to check: greetings, sign-offs, days and months. */
const PLAIN_CAPS = new Set(
  "i hi hello hey dear thanks thank best regards cheers sincerely ok monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december".split(" "),
);

const WEEKDAY = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri)";
const HOUR = "\\d{1,2}(?::[0-5]\\d)?";
/** A time of day: "2pm", "2:30 p.m.", "10-11am", "14:00". */
const CLOCK = new RegExp(`\\b${HOUR}(?:\\s?(?:-|–|to|and)\\s?${HOUR})?\\s?[ap]\\.?m\\b\\.?|\\b(?:[01]?\\d|2[0-3]):[0-5]\\d\\b`, "gi");
/** A weekday and an hour: "Tuesday at 2", "Thu 3-4". */
const WEEKDAY_TIME = new RegExp(`\\b${WEEKDAY}\\.?,?\\s+(?:(?:at|around|after|before|from|between)\\s+)?${HOUR}(?:\\s?(?:-|–|to|and)\\s?${HOUR})?\\b`, "gi");
/** Words that put a sentence on the calendar. */
const SCHEDULE_WORDS = new RegExp(`\\b(?:${WEEKDAY}|today|tomorrow|this week|next week)\\b`, "i");
/** A length of time a call could take: "15 minutes", "a 15-minute", "20-30 min", "1 hour". */
const LENGTH = "\\b\\d{1,3}(?:\\s?(?:-|–|to)\\s?\\d{1,3})?[\\s-]?(?:minutes?|mins?|hours?|hrs?)\\b";
const ANY_LENGTH = new RegExp(LENGTH, "gi");
/** The length of the call itself: "a 15-minute call", "20 min chat", "15 minutes of your time". */
const CALL_LENGTH = new RegExp(`${LENGTH}(?=[\\s-]+(?:call|chat|talk|conversation|meeting|coffee|intro)\\b|\\s+of your time\\b)`, "gi");

/**
 * The message with its times and call lengths taken out, so the number check reads only numbers that could be a
 * claim. A time of day or a weekday's hour ("Tuesday at 2pm") never is. A length of time is left out when it is the
 * call's own length ("a 15-minute call"), or when its sentence asks or sets a time ("Do you have 15 minutes?",
 * "15 minutes on Thursday"); anywhere else it may be a claim ("cut deploys from 40 minutes to 5") and is checked.
 */
export function withoutTimes(message: string): string {
  return message
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => {
      const setsTime = /\?["')\]]*$/.test(sentence.trim()) || SCHEDULE_WORDS.test(sentence) || sentence.search(CLOCK) >= 0;
      return sentence.replace(WEEKDAY_TIME, " ").replace(CLOCK, " ").replace(setsTime ? ANY_LENGTH : CALL_LENGTH, " ");
    })
    .join("\n");
}

/** What else a first message is checked against, when the caller knows it. */
export interface OutreachContext {
  /**
   * The names on the sender's own record that their facts' sentences may not repeat: employers, schools, project
   * names and skills from the resume's headings and skills lines. Giving a context turns on the check that every
   * name in a sentence about the sender comes from the facts, these names, or the person and job written about.
   */
  own?: readonly string[];
  /** The person written to. Their name, title and company may be named, and are checked against the blocked list. */
  to?: Recipient;
  /** The job the message is about: its title and company may be named. */
  job?: { title?: string; company?: string };
  /** The user's current employer and their "Do not contact" list. */
  blocked?: readonly string[];
  /** Addresses known to be real: the user's own, a company's public careers@. Any other address is a guess. */
  addresses?: readonly string[];
}

const distinct = (text: string, pattern: RegExp): string[] => {
  const seen = new Map<string, string>();
  for (const m of text.matchAll(pattern)) if (!seen.has(m[0].toLowerCase())) seen.set(m[0].toLowerCase(), m[0]);
  return [...seen.values()];
};

/** Every word in a text, lower case and with accents off, whole ("next.js", "ci/cd") and in its parts ("next", "js"). */
function wordsIn(text: string): Set<string> {
  const plain = withoutAccents(text).toLowerCase();
  const words = new Set<string>();
  for (const word of plain.match(/[a-z0-9]+(?:[.+#/'’&-][a-z0-9]+)*/g) ?? []) {
    words.add(word);
    for (const part of word.split(/[.+#/'’&-]/)) if (part) words.add(part);
  }
  return words;
}

/**
 * The names a message gives the sender's own work that nothing it was written from says: an employer, school,
 * product, skill or title in a sentence about the sender ("I built a fraud pipeline at Stripe and Google"). Only
 * statements in the first person are read; a question, or a line about the reader's team, may name what it likes.
 */
export function untracedNames(message: string, known: string): string[] {
  const words = wordsIn(known);
  const traced = (name: string): boolean => {
    const plain = withoutAccents(name).toLowerCase();
    if (PLAIN_CAPS.has(plain) || words.has(plain)) return true;
    // "Claude-powered", "Next.js": the capitalised parts are the names.
    const parts = name.split(/[.+#/'’&-]/).filter((p) => /^[A-Z]/.test(p));
    return parts.length > 0 && parts.every((p) => PLAIN_CAPS.has(p.toLowerCase()) || words.has(withoutAccents(p).toLowerCase()));
  };
  const found = new Set<string>();
  for (const sentence of message.split(/(?<=[.!?])\s+|\n+/)) {
    const said = sentence.trim();
    if (said === "" || /\?["')\]]*$/.test(said) || !FIRST_PERSON.test(said)) continue;
    for (const name of namesIn(said)) if (!traced(name)) found.add(name);
  }
  return [...found];
}

/**
 * Checks a first message for one channel: it fits, it opens by greeting the person by first name, it uses no
 * number that is not in the sender's facts (a time to talk and the call's length aside: withoutTimes), none of the
 * worn phrases every such message has, nothing about visas or
 * pay, and no email address that is not known to be real (one made from a company's pattern is only a guess). With
 * a context it also checks that every name in a claim about the sender traces to their facts, and that the person
 * is not at the user's current employer or on their "Do not contact" list. Returns every problem, so one rewrite
 * can fix them all.
 */
export function checkOutreach(message: string, channel: Channel, firstName: string, allowedText: string, context?: OutreachContext): { ok: boolean; problems: string[]; size: string } {
  const text = message.trim();
  const limit = CHANNEL_LIMITS[channel] ?? CHANNEL_LIMITS["linkedin message"];
  const words = text.split(/\s+/).filter(Boolean).length;
  const problems: string[] = [];
  if (text === "") problems.push("it is empty");
  if (limit.characters && text.length > limit.characters) problems.push(`${text.length} characters; a ${channel} takes ${limit.characters}`);
  if (limit.words && words > limit.words) problems.push(`${words} words; a ${channel} takes ${limit.words}`);
  if (firstName !== "" && !new RegExp(`^(hi|hello|hey) ${escapeRegExp(firstName)}\\b`, "i").test(text)) problems.push(`it should open with "Hi ${firstName},"`);
  for (const worn of distinct(text, WORN)) problems.push(`"${worn}" is a phrase every such message uses; say the plain thing`);
  for (const barred of distinct(text, NOT_FOR_A_NOTE)) problems.push(`it mentions "${barred}"; a first message says nothing about visas, work authorization or pay`);
  if (/!/.test(text)) problems.push("no exclamation marks");
  const allowed = new Set(numbersIn(allowedText));
  const added = numbersIn(withoutTimes(text)).find((n) => !allowed.has(n));
  if (added) problems.push(`it uses the number "${added}", which is not in the facts given`);
  // An address in a message reads as known. One the facts do not hold was made up or made from a company's pattern.
  const real = new Set([...distinct(allowedText, ADDRESS), ...(context?.addresses ?? [])].map((a) => a.trim().toLowerCase()));
  const blocked = context?.blocked ?? [];
  for (const address of distinct(text, ADDRESS)) {
    const at = blocked.length > 0 ? blockedRecipient({ email: address }, blocked) : null;
    if (at) problems.push(`it gives the address "${address}", at ${at}: the user's current employer or on their "Do not contact" list, so nothing is written to anyone there`);
    else if (!real.has(address.toLowerCase())) problems.push(`it gives the address "${address}", which is not in the facts; an address made from a company's pattern is only a guess and is never written as if known: leave it out`);
  }
  if (context) {
    const to = context.to ?? {};
    const at = blocked.length > 0 ? blockedRecipient(to, blocked) : null;
    if (at) problems.push(`it is to someone at ${at}: the user's current employer or on their "Do not contact" list, so nothing is written to anyone there`);
    const known = [allowedText, firstName, to.name, to.title, to.company, context.job?.title, context.job?.company, ...(context.own ?? [])].filter(Boolean).join("\n");
    const names = untracedNames(text, known);
    if (names.length > 0) problems.push(`it names ${names.map((n) => `"${n}"`).join(", ")} in a claim about the user, and the facts given do not; use only employers, schools, skills and titles from the facts`);
  }
  return { ok: problems.length === 0, problems, size: limit.characters ? `${text.length} of ${limit.characters} characters` : `${words} of ${limit.words} words` };
}
