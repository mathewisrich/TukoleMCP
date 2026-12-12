import type { FilledField } from "../browser/fill.ts";
import type { MasterResume } from "../resume/master.ts";
import { escapeRegExp } from "../strings.ts";

/**
 * What may go into a tool result. Every tool result is read by the chat model
 * in the user's app, so it is sent to a model. Two of Tukole's rules decide
 * what is left out:
 *
 * - Lines the user marked private never leave the machine (facts.ts keeps
 *   them out of everything it shares).
 * - Work-authorization, sponsorship, citizenship, gender, pronouns, race,
 *   veteran and disability answers are the user's own words and never go to a
 *   model. The saved answers of those kinds are never passed on, and any text
 *   that touches those subjects is held back too, wherever it turns up.
 */

/** The saved answers that are the user's own words on eligibility and identity. Never in a tool result. */
export const PROTECTED_ANSWER_KEYS: ReadonlySet<string> = new Set([
  "authorized_to_work",
  "requires_sponsorship",
  "work_status",
  "authorized_countries",
  "citizenship",
  "resident_elsewhere",
  "gender",
  "veteran",
  "hispanic_latino",
  "race",
  "disability",
  "pronouns",
]);

/**
 * Subjects of the protected answers. Wider than it needs to be on purpose: a
 * fact held back by mistake costs a little, one let through costs a rule.
 * Written so that ordinary engineering words ("race condition", "F1 score",
 * "Visa and Mastercard") do not trip it.
 */
const PROTECTED_TOPICS: readonly RegExp[] = [
  /\bwork(?:ing)?[\s-]+(?:authori[sz]ation|authori[sz]ed|permit|status|eligibility)\b/i,
  /\b(?:authori[sz]ed|eligible|permitted) to work\b/i,
  /\bright to work\b/i,
  /\bsponsorship\b/i,
  /\bsponsor(?:ed|ing|s)?\s+(?:a\s+|my\s+|your\s+|their\s+|for\s+)?(?:visas?|h-?1b|green cards?|work permits?)\b/i,
  /\b(?:visa|immigration)\s+(?:status|sponsorship|type|holder|transfer|petition|case|application)\b/i,
  /\b(?:student|work|tourist|dependent|h-?1b|f-?1|j-?1|o-?1|e-?2|l-?1)\s+visas?\b/i,
  /\bH-?1B\b/i,
  /\bF-?1\s+(?:status|student|visa)\b/i,
  // "Visa: F-1", a "Visa" heading over "- Yes", "my visa ends in June": a line about the user's own visa.
  /\bvisas?\s*[:=]/i,
  /^\s*(?:my\s+)?visas?\s*$/im,
  /\bmy\s+visa\b/i,
  /\bvisa\b[^.\n]{0,30}\b(?:F-?1|J-?1|M-?1|H-?1B|H-?4|O-?1A?|TN|L-?1|L-?2|E-?3|B-?1|B-?2)\b/i,
  /\b(?:J-?1|M-?1|H-?4|L-?2|E-?3)\s+(?:status|student|visa|holder)\b/i,
  /\b(?:STEM\s+)?OPT\b/,
  /\bCPT\b(?!\s+codes?)/,
  /\bEB-?[1-5]A?\b/i,
  /\bO-1A?\b/,
  /\bNIW\b/,
  /\bEAD\b/,
  /\bI-(?:20|94|140|485|765|983)\b/i,
  /\bgreen\s+card\b/i,
  /\bpermanent\s+resident/i,
  /\bcitizenship\b/i,
  /\b(?:u\.?s\.?|us|american|united states)\s+citizen\b/i,
  /\bimmigra(?:tion|nt|nts)\b/i,
  /\bnaturali[sz](?:ed|ation)\b/i,
  /\basylum\b/i,
  /\brefugee\b/i,
  /\bgender\b/i,
  /\bpronouns?\b/i,
  /\btransgender\b/i,
  /\bveterans?\b/i,
  /\bmilitary\s+(?:service|status)\b/i,
  /\bracial\b/i,
  /\brace\s*(?::|\/|\bor\b|\band\b)\s*(?:ethnicity)?/i,
  /\bethnicity\b/i,
  /\bethnic\s+(?:background|group|origin|identity)\b/i,
  /\bhispanic\b/i,
  /\blatin[oax]\b/i,
  /\bdisability\s*(?::|status|self[\s-]identification|answer)/i,
  /\b(?:i|they|he|she)\s+(?:have|has)\s+a\s+disability\b/i,
  /\bprefer not to (?:say|answer|disclose)\b/i,
  // The same kind of fact, though no form law names it: age, pregnancy, faith, orientation, a criminal record.
  /\b(?:date of birth|birth\s?date|DOB)\b/i,
  /\bage\s*[:=]\s*\d/i,
  /\b(?:i am|i'm|im)\s+\d{2}\s+(?:years?\s+old|yrs?\s+old|y\/o)\b/i,
  /\bpregnan(?:t|cy)\b/i,
  /\bmaternity\s+leave\b/i,
  /\breligio(?:n|us)\s*(?::|affiliation|beliefs?|preference)/i,
  /\bsexual\s+orientation\b/i,
  /\b(?:gay|lesbian|bisexual|asexual|pansexual|queer)\b/i,
  /\bcriminal\s+(?:record|history|conviction|background|charges?)\b/i,
  /\b(?:felon(?:y|ies)?|convicted|misdemeanou?rs?|incarcerat(?:ed|ion))\b/i,
];

/** True when the text touches one of the protected subjects. */
export function touchesProtectedTopic(text: string | null | undefined): boolean {
  if (!text) return false;
  return PROTECTED_TOPICS.some((pattern) => pattern.test(text));
}

const HELD_BACK = "(held back: it touches a private answer, which never goes to a model)";

/** The text, or a note that it was held back. */
export function shareableText(text: string): string {
  return touchesProtectedTopic(text) ? HELD_BACK : text;
}

/** The user's resume for a chat model, with any line about a protected answer left out. */
export function shareableResume(master: MasterResume): { resume: MasterResume; heldBack: number } {
  let heldBack = 0;
  const keep = <T>(items: readonly T[], text: (item: T) => string): T[] =>
    items.filter((item) => {
      if (!touchesProtectedTopic(text(item))) return true;
      heldBack++;
      return false;
    });
  // A heading can say it too ("Software Engineer Intern (CPT)"): that part of the heading is held back, the entry kept.
  const hold = (text: string): string => (touchesProtectedTopic(text) ? (heldBack++, "(held back)") : text);
  const location = master.basics.location !== undefined && touchesProtectedTopic(master.basics.location) ? (heldBack++, undefined) : master.basics.location;
  const resume: MasterResume = {
    basics: { name: master.basics.name, contacts: keep(master.basics.contacts, (c) => c), ...(location !== undefined ? { location } : {}) },
    education: keep(master.education, (e) => `${e.school} ${e.degree} ${e.location}`),
    experience: master.experience.map((e) => ({ ...e, title: hold(e.title), org: hold(e.org), dates: hold(e.dates), location: hold(e.location), bullets: keep(e.bullets, (b) => b.text) })),
    projects: master.projects.map((p) => ({ ...p, name: hold(p.name), stack: hold(p.stack), bullets: keep(p.bullets, (b) => b.text) })),
    skills: master.skills.map((s) => ({ label: s.label, items: keep(s.items, (i) => i) })),
    additional: keep(master.additional, (a) => `${a.label} ${a.text}`),
    ...(master.educationFirst !== undefined ? { educationFirst: master.educationFirst } : {}),
  };
  return { resume, heldBack };
}

export interface SharedField {
  question: string;
  required: boolean;
  done: "filled" | "left for the user";
  note: string;
}

/** Each field of a filled form, without what was typed into any field that holds a private answer. */
export function shareableFields(fields: readonly FilledField[]): SharedField[] {
  return fields.map((f) => {
    const holdsPrivate = f.sensitive || (f.answerKey !== null && PROTECTED_ANSWER_KEYS.has(f.answerKey)) || touchesProtectedTopic(f.label) || touchesProtectedTopic(f.note);
    return {
      question: f.label,
      required: f.required,
      done: f.action === "filled" ? "filled" : "left for the user",
      note: holdsPrivate ? "(held back: the user checks this one in the form)" : f.note,
    };
  });
}

/** Whether a text shows one of these values (the user's private answers), as whole words. */
export function showsPrivate(text: string, values: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return values.some((v) => {
    const at = lower.indexOf(v.toLowerCase());
    if (at < 0) return false;
    return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(v)}(?![\\p{L}\\p{N}])`, "iu").test(text);
  });
}
