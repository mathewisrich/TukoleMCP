import path from "node:path";
import { ATS_NAMES, type AtsKind } from "../jobs/ats.ts";
import { PROTECTED_ANSWER_KEYS } from "../safety/privacy.ts";
import { attachFile, clearBox, dayFor, fillText, holdingSubmits, listChoices, phoneCountry, phoneSetTo, pickOption, presentMarks, readFields, refuseCookies, searchChoice, searchPick, valuesOf, type FormRoot } from "./forms.ts";
import {
  CHOICE_KINDS,
  chooseOption,
  chooseOwnOption,
  countryChoice,
  countryNames,
  degreeChoice,
  ENTRY_ANSWER_KEYS,
  isPasswordField,
  isPrivateAsk,
  isPrivateChoice,
  isPrivateQuestion,
  ownDiallingCode,
  ownSearchTexts,
  placeChoice,
  planField,
  questionKey,
  resumeField,
  schoolChoice,
  searchTextsFor,
  tickedBy,
  tickLists,
  type FormField,
} from "./match.ts";
import { withoutAccents } from "../strings.ts";

/** What happened to one field of an application form. */
export interface FilledField {
  label: string;
  kind: string;
  required: boolean;
  /** filled: typed in from a saved answer. needs_you: left for the user. */
  action: "filled" | "needs_you";
  /** Which saved answer was used, when one was. */
  answerKey: string | null;
  /** Why it was left, or what was typed. */
  note: string;
  /** True when what was put in is a legal or personal statement the user should look at before sending. */
  sensitive: boolean;
  /** True when the user can answer this once and have it remembered for every later form. */
  ask: boolean;
  /** Left because the form is not on a job system Tukole knows (FillLimits.unknownSite). */
  heldForSite?: true;
}

/**
 * The hosts the job systems Tukole knows (jobs/ats.ts) serve their own application pages from. Workday is not here:
 * Tukole's browser never opens a Workday page.
 */
const JOB_SYSTEM_HOSTS: readonly (readonly [AtsKind, RegExp])[] = [
  ["greenhouse", /(?:^|\.)greenhouse\.io$/],
  ["lever", /(?:^|\.)lever\.co$/],
  ["ashby", /(?:^|\.)ashbyhq\.com$/],
  ["workable", /(?:^|\.)workable\.com$/],
  ["bamboohr", /\.bamboohr\.com$/],
  ["breezy", /\.breezy\.hr$/],
  ["pinpoint", /\.pinpointhq\.com$/],
  ["gem", /^jobs\.gem\.com$/],
  ["smartrecruiters", /(?:^|\.)smartrecruiters\.com$/],
  ["recruitee", /\.recruitee\.com$/],
  ["personio", /\.jobs\.personio\.(?:de|com)$/],
  ["teamtailor", /\.teamtailor\.com$/],
  ["rippling", /^ats\.rippling\.com$/],
  ["kula", /^careers\.kula\.ai$/],
  ["jazzhr", /\.applytojob\.com$/],
  ["jobvite", /^jobs\.jobvite\.com$/],
  ["icims", /\.icims\.com$/],
  ["oracle", /\.fa(?:\.[a-z0-9-]+)*\.oraclecloud\.com$/],
  ["successfactors", /^career\d*\.(?:successfactors|sapsf)\.(?:com|eu)$|\.jobs2web\.com$/],
  ["ukg", /^recruiting2?\.ultipro\.com$|\.rec\.pro\.ukg\.net$/],
  ["eightfold", /\.eightfold\.ai$/],
  ["paylocity", /^recruiting\.paylocity\.com$/],
  ["adp", /^workforcenow\.adp\.com$/],
  ["phenom", /\.phenompeople\.com$/],
  ["avature", /\.avature\.net$/],
];

/**
 * The job system an application form's page is on, by the page's address: its name ("Greenhouse"), or null when the
 * page is not on one Tukole knows. Only an https page counts. `alsoKnown` are hosts that stand in for a job system:
 * the tests serve theirs from 127.0.0.1.
 */
export function jobSystemAt(url: string, alsoKnown: readonly string[] = []): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host !== "" && alsoKnown.includes(host)) return host;
  if (u.protocol !== "https:") return null;
  const known = JOB_SYSTEM_HOSTS.find(([, pattern]) => pattern.test(host));
  return known ? ATS_NAMES[known[0]] : null;
}

/** What the filler knows about the job and the page, which narrows what it puts in. */
export interface FillLimits {
  /** The job is in the United States (jobInUS in match.ts): a work-authorization question that names no place is about it. */
  jobInUS?: boolean;
  /**
   * Set when the form is not on a job system Tukole knows: the page's site. There the user's work-authorization and
   * personal answers, their home address and the answers they keep private are left for them to put in by hand.
   */
  unknownSite?: string;
  /** The saved answers the user keeps in a private part of their facts file. */
  privateKeys?: ReadonlySet<string>;
  /** Answer keys already filled on this form (preserved on a re-fill or earlier pass) so once-per-form keys are not repeated. */
  alreadyFilledKeys?: ReadonlySet<string>;
}

/** The saved answers that make up the user's home address. */
const ADDRESS_KEYS: ReadonlySet<string> = new Set(["home_address", "postal_code"]);

/** Why an answer is left on a page that is not on a job system Tukole knows. */
export const unknownSiteNote = (site: string): string =>
  `not put in: the form is on ${site || "a page with no address of its own"}, which is not a job system Tukole knows, so your home address and private answers are left for you; put them in yourself, in Tukole's window, only if you trust the site`;

/** Fields that take typing. A number box ("Start date year", "Years of experience") and a date box are among them. */
const TYPED = new Set(["text", "email", "tel", "url", "textarea", "number", "date", "prefilled"]);

/**
 * In one entry of an education or work list, only these saved answers are used, and only in the first
 * entry: the school, degree, employer and title the user saved are their latest, and the first school's
 * dates as the resume gives them (ENTRY_ANSWER_KEYS in match.ts). Any other date, a place or a summary there
 * belongs to that one school or job, so it is never taken from a saved or remembered answer.
 */
const ENTRY_KEYS: ReadonlySet<string> = ENTRY_ANSWER_KEYS;
/** Saved answers that may be added to a search box's list when the list does not have them (Kula's Add and select). */
const ADDABLE_KEYS: ReadonlySet<string> = new Set(["school", "current_company"]);
/** Current-role keys belong only in the first work-history row, never duplicated into later rows. */
const ONCE_KEYS: ReadonlySet<string> = new Set(["current_title", "current_company"]);

/** What a field should hold once the fill is done, so it can be read back. */
type Want =
  | { how: "text" | "choice"; value: string }
  | { how: "phone"; value: string; code: string | null }
  | { how: "date"; value: string; day: Date }
  | { how: "file" | "ticked"; value: string };

const digits = (text: string): string => text.replace(/\D+/g, "");
const words = (text: string): string => withoutAccents(text.toLowerCase()).replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "").replace(/[^a-z0-9@]+/g, " ").trim();
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/**
 * Whether a question asks which country the user lives in ("Country", "Country of residence", "Which country are
 * you based in?"), and not where they would move to, work from or may work: only then is their saved country an answer.
 */
export function livesIn(question: string): boolean {
  const q = question.toLowerCase().replace(/\s+/g, " ").trim();
  if (!/\bcountr(y|ies)\b/.test(q) || /relocat|\bmove\b|willing|open to|prefer|interested|\bwork(ing)?\b|travel|hire|hiring/.test(q)) return false;
  return /^(your )?(current )?country( of residence)?\??$/.test(q) || /\b(live|living|reside|residing|residence|based|located)\b/.test(q);
}

/** A phone number with the user's own country code in front, unless it already has one. */
export function withCode(phone: string, code: string): string {
  if (/^\s*\+/.test(phone)) return phone.trim();
  const own = digits(code);
  // "1 555 555 0100" already starts with the US code; the rest is the number.
  const national = digits(phone).length > 10 && digits(phone).startsWith(own) ? phone.trim().replace(new RegExp(`^\\(?${own}\\)?[\\s.-]*`), "") : phone.trim();
  return `${code} ${national}`;
}

/**
 * Whether what a field holds after the fill is what was put in. Null when it is; otherwise why not.
 * A box that is empty once it loses focus did not keep the answer; a phone box that shows another
 * country's code, or a calendar that shows another month, holds a wrong one.
 */
export function heldWrong(want: Want, got: string | null): "empty" | "wrong" | "cut" | null {
  if (got === null || got.trim() === "") return "empty";
  switch (want.how) {
    case "file":
      return /^a file/.test(got) ? null : "wrong";
    case "ticked":
      return got === "ticked" ? null : "wrong";
    case "phone": {
      const typed = digits(want.value);
      const shown = digits(got);
      if (/^\s*\+/.test(got)) {
        const full = /^\s*\+/.test(want.value) ? typed : want.code ? digits(want.code) + typed : null;
        return full !== null && shown === full ? null : "wrong";
      }
      // The whole number must be there: a box that kept only "555-0100" lost the area code.
      return shown.length >= Math.min(typed.length, 10) && (typed.endsWith(shown) || shown.endsWith(typed)) ? null : "wrong";
    }
    case "date": {
      const year = String(want.day.getFullYear());
      if (!got.includes(year)) return "wrong";
      const month = want.day.getMonth();
      const name = MONTHS[month]!;
      if (new RegExp(`\\b(${name}|${name.slice(0, 3)})`, "i").test(got)) return null;
      const numbers = (got.match(/\d+/g) ?? []).map(Number);
      return numbers.includes(month + 1) ? null : "wrong";
    }
    case "choice": {
      const a = words(got);
      const w = words(want.value);
      return a === w || ` ${a} `.includes(` ${w} `) || ` ${w} `.includes(` ${a} `) ? null : "wrong";
    }
    default: {
      const a = words(got);
      const w = words(want.value);
      if (a === w) return null;
      return w.startsWith(a) && a.length >= 1 ? "cut" : "wrong";
    }
  }
}

/** Raised when the filler is about to type into a box asking a private question. It never does. */
class PrivateBox extends Error {}

/**
 * Types the saved answers into the fields they belong to and reports on every
 * field. It only ever types into a field, picks a choice, or refuses a cookie
 * banner that covers the form; it presses nothing else, so it cannot submit a
 * form. Once done it reads every answer back after the box has lost focus, and
 * one that the box did not keep, or kept wrong, is reported as left for the user.
 */
export async function fillForm(
  root: FormRoot,
  fields: readonly FormField[],
  answers: ReadonlyMap<string, { label: string; value: string }>,
  /** Answers the user gave before, by question key. */
  remembered: ReadonlyMap<string, string> = new Map(),
  signal?: AbortSignal,
  /** The resume made for this job, as a file on this machine, when there is one. */
  resumePath: string | null = null,
  limits: FillLimits = {},
): Promise<FilledField[]> {
  // No click made while filling (a Yes/No button, a choice, a calendar day) may send the form.
  return holdingSubmits(root, () => fillHeld(root, fields, answers, remembered, signal, resumePath, limits));
}

/**
 * How a private answer is taken from a search box's choices: the choice that says exactly the words searched, or the
 * one chooseOwnOption takes. Never the only choice that merely starts with them ("Yes, I am a U.S. citizen" for "Yes").
 */
const ownChoice = (answerKey: string, saved: string) => (shown: readonly string[], typed: string): number => {
  const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const exact = shown.flatMap((text, i) => (plain(text) === plain(typed) ? [i] : []));
  if (exact.length === 1) return exact[0]!;
  const own = chooseOwnOption(answerKey, shown, saved);
  return own === null ? -1 : shown.indexOf(own);
};

async function fillHeld(
  root: FormRoot,
  fields: readonly FormField[],
  answers: ReadonlyMap<string, { label: string; value: string }>,
  remembered: ReadonlyMap<string, string>,
  signal: AbortSignal | undefined,
  resumePath: string | null,
  limits: FillLimits,
): Promise<FilledField[]> {
  const report: FilledField[] = [];
  // What each filled field should hold, by its mark, with the line of the report that says it was filled.
  const wants = new Map<number, { line: FilledField; want: Want; typed: boolean; field: FormField }>();
  const filled = (line: FilledField, field: FormField, want: Want, typed: boolean): void => {
    report.push(line);
    wants.set(field.index, { line, want, typed, field });
  };
  let redrew = false;
  const sameKind = (a: string, b: string): boolean => a === b || (a === "prefilled" && b === "text") || (a === "text" && b === "prefilled");
  const markGone = async (index: number): Promise<boolean> =>
    index < 0 || !(await presentMarks(root, [index]).then((present) => present.has(index)).catch(() => false));
  // A cookie banner over the form swallows clicks and, as a modal, the typing too. It is refused first.
  await refuseCookies(root).catch(() => "");

  // Every word the filler types goes through here. A box asking about work authorization, citizenship
  // or a personal matter (or a password/passcode box) never gets anything typed into it, whatever plan or remembered answer led here.
  const typeInto = async (field: FormField, value: string): Promise<void> => {
    if (isPrivateQuestion(field.label) || isPasswordField(field)) throw new PrivateBox();
    await fillText(root, field.index, value);
  };
  const usedOnce = new Set<string>(limits.alreadyFilledKeys ?? []);
  const typedWant = (field: FormField, value: string): Want => (field.kind === "date" ? { how: "date", value, day: dayFor(value) } : { how: "text", value });

  let resume = resumeField(fields);
  // A question whose choices are tick boxes is handled as one question, not box by box. It is answered from
  // what the user said before for that question; a list of countries is answered with the user's own country.
  // Either way it is shown back as one line, and the other boxes are not listed as things left to do.
  const partOfList = new Set<number>();
  const tickedLines: { line: FilledField; indexes: number[] }[] = [];
  for (const list of tickLists(fields)) {
    for (const box of list.boxes) partOfList.add(box.index);
    // "Which countries are you authorized to work in? (tick all)", "I identify my race as (mark all that apply)", or
    // "Which of these describe you" known only by its boxes (White, Asian, ...): a private question is never ticked
    // for the user, from a remembered answer or from where they live. Nor is a remembered answer that is itself a
    // private choice ("Asian"), whatever list it lands in.
    const before = remembered.get(questionKey(list.question));
    if (isPrivateAsk(list.question, list.boxes.map((b) => b.option)) || (before !== undefined && isPrivateChoice(before))) {
      report.push({ label: list.question, kind: "tick boxes", required: list.required, sensitive: true, ask: false, action: "needs_you", answerKey: null, note: "a work-authorization or personal question; yours to tick" });
      continue;
    }
    const country = answers.get("country")?.value ?? "";
    const names = country ? countryNames(country) : [];
    const mine = list.boxes.filter((b) => names.includes(b.option.trim().toLowerCase().replace(/\./g, "")));
    // Only a question that names itself and asks which country the user lives in gets their country; a loose run of
    // boxes whose question could not be read, or one asking where they would move or work, is theirs to say.
    const named = !/^a list of \d+ tick boxes$/.test(list.question);
    const tick = before !== undefined ? tickedBy(list, before) : named && mine.length === 1 && livesIn(list.question) ? [mine[0]!.index] : [];
    const base = { label: list.question, kind: "tick boxes", required: list.required, sensitive: false };
    if (tick.length === 0) {
      report.push({ ...base, ask: true, action: "needs_you", answerKey: null, note: `tick any that apply: ${list.boxes.map((b) => b.option).join(" | ").slice(0, 300)}` });
      continue;
    }
    try {
      for (const index of tick) await root.locator(`[data-tukole-field="${index}"]`).first().check({ timeout: 3000, force: true });
      const said = list.boxes.filter((b) => tick.includes(b.index)).map((b) => b.option).join(", ");
      const line: FilledField = { ...base, ask: false, action: "filled", answerKey: before !== undefined ? null : "country", note: before !== undefined ? `ticked ${said}, as you answered before` : `ticked ${said}, from your saved country; check it is right for this question` };
      report.push(line);
      tickedLines.push({ line, indexes: tick });
    } catch {
      report.push({ ...base, ask: true, action: "needs_you", answerKey: null, note: "the boxes would not take a tick; do it yourself" });
    }
  }
  const queue: FormField[] = fields.filter((field) => !partOfList.has(field.index));
  const rereadAfterDetach = async (at: number): Promise<{ ok: boolean; requeued: number }> => {
    if (redrew) return { ok: false, requeued: 0 };
    redrew = true;
    const fresh = await readFields(root).catch(() => []);
    if (fresh.length === 0) return { ok: false, requeued: 0 };
    const taken = new Set<number>();
    const matchFresh = (old: FormField): FormField | null => {
      const hit = fresh.find((f) => !taken.has(f.index) && f.label === old.label && sameKind(f.kind, old.kind) && f.entry === old.entry);
      if (!hit) return null;
      taken.add(hit.index);
      return hit;
    };
    const remapped: Array<{ freshIndex: number; entry: { line: FilledField; want: Want; typed: boolean; field: FormField } }> = [];
    for (const entry of wants.values()) {
      const hit = matchFresh(entry.field);
      if (hit) remapped.push({ freshIndex: hit.index, entry: { ...entry, field: hit } });
    }
    tickedLines.length = 0;
    for (let j = at; j < queue.length; j++) {
      const old = queue[j]!;
      const hit = matchFresh(old);
      if (resume && old.index === resume.index) resume = hit;
      queue[j] = hit ?? { ...old, index: -1 };
    }
    const held = remapped.length > 0 ? await valuesOf(root, remapped.map((r) => r.freshIndex)).catch(() => null) : null;
    wants.clear();
    const requeue: FormField[] = [];
    for (const { freshIndex, entry } of remapped) {
      if (held !== null && heldWrong(entry.want, held.get(freshIndex) ?? null) !== null) {
        const pos = report.indexOf(entry.line);
        if (pos >= 0) report.splice(pos, 1);
        if (entry.line.answerKey && ONCE_KEYS.has(entry.line.answerKey)) usedOnce.delete(entry.line.answerKey);
        if (entry.want.how === "file") resume = entry.field;
        requeue.push(entry.field);
      } else {
        wants.set(freshIndex, entry);
      }
    }
    if (requeue.length > 0) queue.splice(at, 0, ...requeue);
    return { ok: true, requeued: requeue.length };
  };
  for (let i = 0; i < queue.length; i++) {
    let field = queue[i]!;
    signal?.throwIfAborted();
    if (wants.size > 0 && !redrew && (await markGone(field.index))) {
      await rereadAfterDetach(i);
      field = queue[i]!;
    }
    if (resume && field.index === resume.index) {
      const base = { label: field.label || "Resume", kind: field.kind, required: field.required, ask: false };
      if (!resumePath) {
        report.push({ ...base, sensitive: false, action: "needs_you", answerKey: null, note: "no resume is approved for this job yet; make one and approve it, then fill again, or attach your own" });
        continue;
      }
      try {
        await attachFile(root, field.index, resumePath);
        filled({ ...base, sensitive: true, action: "filled", answerKey: null, note: `attached ${path.basename(resumePath)}` }, field, { how: "file", value: path.basename(resumePath) }, false);
      } catch {
        if (!redrew && (await markGone(field.index)) && (await rereadAfterDetach(i)).ok) {
          i--;
          continue;
        }
        report.push({ ...base, sensitive: false, action: "needs_you", answerKey: null, note: "the form would not take the file; attach it yourself" });
      }
      continue;
    }
    const plan = planField(field, { inUS: limits.jobInUS === true });
    const sensitive = plan.action === "fill" && plan.sensitive === true;
    const base = { label: field.label, kind: field.kind, required: field.required, sensitive, ask: plan.action === "leave" && plan.ask === true && field.entry === undefined };
    const leave = (note: string, answerKey: string | null = null): void => {
      report.push({ ...base, action: "needs_you", answerKey, note });
    };
    if (field.index < 0) {
      leave("the page redrew this field; fill it in yourself", plan.action === "fill" ? plan.answerKey : null);
      continue;
    }
    const inEntry = field.entry !== undefined;
    if (plan.action === "leave") {
      // An answer remembered for a question ("Start date") is never put into an education or work entry: there
      // the same words ask about that one school or job.
      const before = (plan.ask || plan.own) && !inEntry ? remembered.get(questionKey(field.label)) : undefined;
      if (before === undefined) {
        leave(inEntry && (plan.ask || plan.own) ? "part of an education or work entry; fill it from your resume" : plan.reason);
        continue;
      }
      // A search box shows no choices until it is typed into, so a private list is known here by the answer itself.
      if (CHOICE_KINDS.has(field.kind) && isPrivateChoice(before)) {
        report.push({ ...base, sensitive: true, ask: false, action: "needs_you", answerKey: null, note: "a personal question; yours to answer" });
        continue;
      }
      // The user answered this very question before: put the same answer in, exactly.
      let want: Want | null = null;
      let opened = true;
      try {
        if (TYPED.has(field.kind)) {
          await typeInto(field, before);
          want = typedWant(field, before);
        } else if (field.kind === "select" || field.kind === "radio" || field.kind === "yesno") {
          const option = chooseOption(field.options, before);
          if (option) {
            await pickOption(root, field, option);
            want = { how: "choice", value: option };
          }
        } else if (field.kind === "combobox") {
          let pick = await searchPick(root, field.index, before);
          opened = pick.opened;
          if (!pick.picked && pick.opened) {
            const offered = await listChoices(root, field.index);
            const same = chooseOption(offered.choices, before) ?? chooseOwnOption("", offered.choices, before);
            if (same) pick = await searchPick(root, field.index, same);
          }
          if (pick.picked) want = { how: "choice", value: pick.picked };
        }
      } catch {
        want = null;
      }
      if (!want && !redrew && (await markGone(field.index)) && (await rereadAfterDetach(i)).ok) {
        i--;
        continue;
      }
      if (want) filled({ ...base, action: "filled", answerKey: null, note: plan.own ? "your own written answer to this question; read it once more" : "your remembered answer" }, field, want, TYPED.has(field.kind));
      else if (!opened) leave(`you answered “${before}” before, but the list would not open; pick it yourself`);
      else leave(`you answered “${before}” before, but the form has no choice worded exactly so; pick it yourself`);
      continue;
    }
    // In an education or work entry, only the first entry's school, degree, employer and title come from saved answers.
    // Even without explicit entry markup, current_title / current_company belong only in the first work-history row.
    if ((inEntry && (field.entry! > 0 || !ENTRY_KEYS.has(plan.answerKey))) || (ONCE_KEYS.has(plan.answerKey) && usedOnce.has(plan.answerKey))) {
      leave("part of an education or work entry; fill it from your resume", plan.answerKey);
      continue;
    }
    // On a page that is not on a job system Tukole knows, the user's work-authorization and personal answers, their
    // home address and what they keep private are never put in: any page can read a box as it is filled.
    if (
      limits.unknownSite !== undefined &&
      (sensitive || PROTECTED_ANSWER_KEYS.has(plan.answerKey) || ADDRESS_KEYS.has(plan.answerKey) || limits.privateKeys?.has(plan.answerKey) === true)
    ) {
      report.push({ ...base, action: "needs_you", answerKey: plan.answerKey, note: unknownSiteNote(limits.unknownSite), heldForSite: true });
      continue;
    }
    // Pronouns are given only where a form will not go in without them.
    if (plan.answerKey === "pronouns" && !field.required) {
      report.push({ ...base, ask: false, action: "needs_you", answerKey: "pronouns", note: "optional, so left empty as you asked" });
      continue;
    }
    const answer = answers.get(plan.answerKey);
    if (!answer || answer.value === "") {
      if (field.kind === "prefilled") {
        // Workable types a city from this computer's connection into Address. That is not the user's.
        // A city-shaped guess is replaced with the saved location. A street the site invented is cleared.
        // Any other prefilled box is left as it is.
        if (plan.answerKey === "home_address" || plan.answerKey === "location") {
          const current = ((await valuesOf(root, [field.index]).catch(() => null))?.get(field.index) ?? "").trim();
          const place = plan.answerKey === "home_address" && !/^\d/.test(current) ? (answers.get("location")?.value.trim() ?? "") : "";
          if (place) {
            await typeInto(field, place);
            filled({ ...base, action: "filled", answerKey: "location", note: "your saved location; the site had guessed a place" }, field, typedWant(field, place), true);
            continue;
          }
          if (current !== "") {
            await clearBox(root, field.index);
            leave("the site guessed this from where this computer is; cleared, since you have not saved it", plan.answerKey);
            continue;
          }
        }
        leave("already has something typed in; left as it is", plan.answerKey);
        continue;
      }
      // No saved detail, but the user may have answered this very question on an earlier form.
      const before = sensitive || inEntry ? undefined : remembered.get(questionKey(field.label));
      if (before !== undefined && TYPED.has(field.kind)) {
        try {
          await typeInto(field, before);
          filled({ ...base, action: "filled", answerKey: null, note: "your remembered answer" }, field, typedWant(field, before), true);
          continue;
        } catch {
          // Fall through to leaving it for the user.
        }
      }
      leave(`you have not saved your ${answer?.label.toLowerCase() ?? plan.answerKey} yet`, plan.answerKey);
      continue;
    }
    try {
      let want: Want;
      let note = sensitive ? `${answer.label}: ${answer.value}` : answer.label;
      if (TYPED.has(field.kind)) {
        // Never reached for a private answer (planField leaves those on a typed box); checked once more here.
        if (sensitive) {
          leave("a private question in a box you type into; yours to answer", plan.answerKey);
          continue;
        }
        let text = answer.value;
        if (plan.answerKey === "phone") {
          // A phone box that carries a country code reads the number by the country it is set to: the number
          // goes in with the user's own code ("+1 555 555 0100"), or not at all.
          const code = ownDiallingCode(answers.get("country")?.value ?? "", answers.get("location")?.value ?? "");
          const shown = /^\s*\+/.test(text) ? null : await phoneCountry(root, field.index);
          if (shown !== null) {
            if (!code) {
              leave("the phone box asks for a country code, and neither your saved country nor your location says which; type the number yourself", "phone");
              continue;
            }
            // A box already set to the user's own country takes the number as saved (Kula's box, set to the US, read
            // "+1 555…" as "1 (555) 555-010"); a box set to another country, or one that does not say, gets the code.
            const saved = answers.get("country")?.value.trim() ?? "";
            // With no saved country, the code came from a place in a US state.
            const names = saved ? countryNames(saved) : countryNames("United States");
            if (!phoneSetTo(shown, code, names)) text = withCode(text, code);
          }
          want = { how: "phone", value: text, code };
          if (text !== answer.value) note = `${answer.label}, with your country's code ${code}`;
        } else {
          // Browsers reject bare links ("linkedin.com/in/...") in <input type="url"> at submit time.
          const trimmed = text.trim();
          if (field.kind === "url" && !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#]|$)/i.test(trimmed)) text = `https://${trimmed}`;
          want = typedWant(field, text);
        }
        await typeInto(field, text);
        // A phone box with a short maxlength (e.g. maxlength="10") cuts off dashes/spaces from "555-555-0100";
        // retry with compact digits so the full number fits instead of being cleared on readback.
        if (want.how === "phone") {
          const got = (await valuesOf(root, [field.index]).catch(() => null))?.get(field.index) ?? null;
          if (got !== null && heldWrong(want, got) !== null) {
            const raw = digits(text);
            const addedCode = text !== answer.value && /^\s*\+/.test(text);
            const codeDigits = want.code ? digits(want.code) : "";
            const national = !addedCode && codeDigits && raw.length > 10 && raw.startsWith(codeDigits) ? raw.slice(codeDigits.length) : "";
            const tries = [...new Set([/^\s*\+/.test(text) ? `+${raw}` : "", addedCode ? "" : raw, national])].filter((t) => t !== "" && t !== text);
            for (const compact of tries) {
              await typeInto(field, compact);
              const after = (await valuesOf(root, [field.index]).catch(() => null))?.get(field.index) ?? null;
              if (after !== null && heldWrong(want, after) === null) break;
            }
          }
        }
      } else if (field.kind === "select" || field.kind === "radio" || field.kind === "yesno") {
        const ownStatus = plan.answerKey === "authorized_to_work" ? (answers.get("work_status")?.value ?? "") : "";
        let option: string | null;
        if (sensitive || plan.answerKey === "employed_before") {
          option = chooseOwnOption(plan.answerKey, field.options, answer.value, field.label) ?? (ownStatus ? chooseOwnOption("work_status", field.options, ownStatus) : null);
        } else if ((field.kind === "select" || field.kind === "radio") && plan.answerKey === "location") {
          const exact = chooseOption(field.options, answer.value);
          const placed = exact ? null : field.options[placeChoice(field.options, answer.value)] ?? null;
          option = exact ?? (placed && !/^other\b/i.test(placed.trim()) ? placed : null);
        } else if ((field.kind === "select" || field.kind === "radio") && plan.answerKey === "degree") {
          option = degreeChoice(field.options, answer.value);
        } else {
          option = chooseOption(field.options, answer.value);
        }
        if (!option) {
          leave(
            sensitive
              ? `your saved answer is “${answer.value}”, but no single choice says exactly that; pick it yourself`
              : "none of the choices matches your saved answer exactly",
            plan.answerKey,
          );
          continue;
        }
        await pickOption(root, field, option);
        want = { how: "choice", value: option };
      } else if (field.kind === "combobox" && sensitive) {
        let picked: string | null = null;
        let opened = false;
        for (const text of ownSearchTexts(plan.answerKey, answer.value)) {
          const pick = await searchPick(root, field.index, text, { choose: ownChoice(plan.answerKey, answer.value) });
          opened = opened || pick.opened;
          picked = pick.picked;
          if (picked || !pick.opened || (!redrew && (await markGone(field.index)))) break;
        }
        if (!picked && !redrew && (await markGone(field.index)) && (await rereadAfterDetach(i)).ok) {
          i--;
          continue;
        }
        if (!picked && opened) {
          // The box may word it its own way ("Black/African American (not Hispanic)"). Read what it offers and
          // take the one choice that says the same, by the same rules as an ordinary list.
          const offered = await listChoices(root, field.index);
          // A list of kinds of work status takes the user's own chosen sentence, when they have saved one.
          const status = plan.answerKey === "authorized_to_work" ? (answers.get("work_status")?.value ?? "") : "";
          const same = chooseOwnOption(plan.answerKey, offered.choices, answer.value, field.label) ?? (status ? chooseOwnOption("work_status", offered.choices, status) : null);
          if (same) picked = (await searchPick(root, field.index, same, { choose: ownChoice("", same) })).picked;
        }
        if (!picked) {
          if (!redrew && (await markGone(field.index)) && (await rereadAfterDetach(i)).ok) {
            i--;
            continue;
          }
          leave(opened ? `your saved answer is “${answer.value}”, but the list has no choice worded exactly so; pick it yourself` : "the list would not open; pick it yourself", plan.answerKey);
          continue;
        }
        want = { how: "choice", value: picked };
      } else if (field.kind === "combobox") {
        // A saved detail goes into a search-and-pick box only when the list shows one choice that says the same.
        let picked: string | null = null;
        let added = false;
        let opened = false;
        const choose = chooserFor(plan.answerKey);
        const texts = searchTextsFor(plan.answerKey, answer.value);
        for (const text of texts) {
          const pick = await searchPick(root, field.index, text, { choose, wanted: answer.value, tryUnfiltered: plan.answerKey === "country" });
          opened = opened || pick.opened;
          if (pick.picked) {
            picked = pick.picked;
            added = pick.added;
            break;
          }
          if (!pick.opened || (!redrew && (await markGone(field.index)))) break;
        }
        if (!picked && !redrew && (await markGone(field.index)) && (await rereadAfterDetach(i)).ok) {
          i--;
          continue;
        }
        // Generic retries would bypass the country matcher and could pick "Other".
        if (!picked && opened && plan.answerKey !== "country") {
          const offered = await listChoices(root, field.index);
          const same =
            chooseOwnOption(plan.answerKey, offered.choices, answer.value) ??
            (plan.answerKey === "degree" ? degreeChoice(offered.choices, answer.value) : null) ??
            chooseOption(offered.choices, answer.value);
          if (same) picked = (await searchPick(root, field.index, same)).picked;
          // Kula adds a name its list lacks: offered last, with the user's own words, and said so.
          if (!picked && ADDABLE_KEYS.has(plan.answerKey)) {
            const pick = await searchPick(root, field.index, answer.value, { choose: () => -1, allowAdd: true });
            picked = pick.picked;
            added = pick.added;
          }
        }
        if (!picked) {
          if (!redrew && (await markGone(field.index)) && (await rereadAfterDetach(i)).ok) {
            i--;
            continue;
          }
          leave(opened ? `your saved ${answer.label.toLowerCase()} is “${answer.value}”, but the list has no single matching choice; pick it yourself` : `the list would not open; pick your ${answer.label.toLowerCase()} yourself`, plan.answerKey);
          continue;
        }
        want = { how: "choice", value: picked };
        if (added) note = `${answer.label}: the list did not have “${answer.value}”, so it was added as you wrote it; check it`;
        else if (words(picked) !== words(answer.value)) note = `${answer.label}: picked “${picked}”`;
      } else {
        leave("a kind of field Tukole does not fill", plan.answerKey);
        continue;
      }
      if (!redrew && (await markGone(field.index))) {
        const reread = await rereadAfterDetach(i);
        if (reread.ok) {
          const fresh = queue[i + reread.requeued]!;
          const got = fresh.index >= 0 ? (await valuesOf(root, [fresh.index]).catch(() => null))?.get(fresh.index) ?? null : null;
          if (fresh.index < 0 || got === null || heldWrong(want, got) !== null) {
            i--;
            continue;
          }
          if (reread.requeued > 0) {
            if (ONCE_KEYS.has(plan.answerKey)) usedOnce.add(plan.answerKey);
            filled({ ...base, action: "filled", answerKey: plan.answerKey, note }, fresh, want, TYPED.has(field.kind));
            queue.splice(i + reread.requeued, 1);
            i--;
            continue;
          }
          field = fresh;
        }
      }
      if (ONCE_KEYS.has(plan.answerKey)) usedOnce.add(plan.answerKey);
      filled({ ...base, action: "filled", answerKey: plan.answerKey, note }, field, want, TYPED.has(field.kind));
    } catch (err) {
      if (!(err instanceof PrivateBox) && !redrew && (await markGone(field.index))) {
        if ((await rereadAfterDetach(i)).ok) {
          i--;
          continue;
        }
      }
      leave(err instanceof PrivateBox ? "a private question in a box you type into; yours to answer" : "the field would not take the answer", plan.answerKey);
    }
  }

  // Read every answer back once the boxes have lost focus: a box that throws typed words away on blur, or a
  // calendar that picked another month, must not be reported as filled.
  if (wants.size > 0 || tickedLines.length > 0) {
    await root.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const indexes = [...wants.keys(), ...tickedLines.flatMap((t) => t.indexes)];
    const present = await presentMarks(root, indexes).catch(() => new Set(indexes));
    const held = await valuesOf(root, indexes).catch(() => null);
    if (held) {
      for (const [index, { line, want, typed }] of wants) {
        // A field the page took away (it redrew the form) cannot be read back; it is left as reported.
        if (!present.has(index)) continue;
        const got = held.get(index) ?? null;
        let problem = heldWrong(want, got);
        // Greenhouse clears a text box in place while a later field is opened (the node stays, the words do not).
        // One more try, after that opening is done. A box that throws the words away on every blur still fails.
        if (problem === "empty" && typed && (want.how === "text" || want.how === "phone")) {
          await fillText(root, index, want.value).catch(() => undefined);
          await root.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => undefined);
          await new Promise((resolve) => setTimeout(resolve, 200));
          const again = (await valuesOf(root, [index]).catch(() => null))?.get(index) ?? null;
          problem = heldWrong(want, again);
        }
        if (!problem) continue;
        line.action = "needs_you";
        if (problem === "empty") {
          line.note = typed ? "the box did not keep what was typed; type or pick it yourself" : "the choice did not stay; pick it yourself";
          continue;
        }
        // A wrong value is taken out again where it can be, so a wrong answer never waits in the form.
        const cleared = typed && (await clearBox(root, index));
        const shown = (got ?? "").slice(0, 80);
        line.note = problem === "cut"
          ? `the box kept only “${shown}” of the answer${cleared ? " and was emptied" : ""}; put it in yourself`
          : `the box shows “${shown}”, not what was put in${cleared ? ", so it was emptied" : ""}; put in the right one yourself`;
      }
      for (const { line, indexes: boxes } of tickedLines) {
        if (boxes.some((i) => present.has(i) && held.get(i) !== "ticked")) {
          line.action = "needs_you";
          line.note = "the tick did not stay; tick it yourself";
        }
      }
    }
  }
  return report;
}

/** Manual answers and saved answers use the same matching rules. */
export function chooserFor(key: string) {
  if (key === "country") return countryChoice;
  return key === "location" ? placeChoice : key === "school" ? (shown: readonly string[], wanted: string): number => { const exact = searchChoice(shown, wanted); return exact >= 0 ? exact : schoolChoice(shown, wanted); } : searchChoice;
}
