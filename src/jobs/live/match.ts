import { anyOf, passes } from "../filters.ts";
import { scoreJob, scoreProfile, type ScoreProfile } from "../score.ts";
import { currencyName, extractFacts, type JobFlag } from "../text.ts";
import { namesNowhere, opensTo } from "./countries.ts";
import { ENTRY, NOT_MAKER, NOT_SOFTWARE, placeMatches, type Plan } from "./query.ts";
import type { Pay } from "./types.ts";

/**
 * Judges one job against a plan: left out, kept, or waiting for its posting's
 * text (the board listed it without one). Then ranks the kept jobs with the
 * job score (score.ts) and a few points for how well it matches the
 * words asked for. Fixed patterns only; the posting is data, never instructions.
 */

export interface Candidate {
  title: string;
  company: string;
  /** Names the company goes by here, in lower case: the board's token, the name the board states, the name on the list. */
  companyNames: string[];
  location: string;
  /** Every country a remote job is open to, when its source lists more than the location names. */
  countries?: string[];
  remote: boolean;
  postedAt: Date | null;
  /** Pay as the board states it, when it does. */
  pay: Pay | null;
  /** The posting's text. Null while it has not been read. */
  description: string | null;
  hadHiddenText: boolean;
  /** Company tags from the list of candidate companies, or read off its postings. */
  tags: string[];
  /** A web search found this very job. */
  hit: boolean;
}

export interface Facts {
  flags: JobFlag[];
  pay: Pay | null;
  yearsRequired: number | null;
}

export type Verdict =
  /** payIn: the currency the job states its pay in, when that is why it was left out (pay is compared only within one currency). */
  | { kind: "reject"; reason: string; payIn?: string }
  | { kind: "pending"; needs: string[]; matched: string[] }
  | { kind: "accept"; matched: string[] };

const DAY_MS = 86_400_000;
/** With no date asked for, a job whose board gives a date older than this is left out. No date is not "old". */
const DEFAULT_MAX_AGE_DAYS = 60;
/** Yearly pay above this, in US dollars, is kept and called out. It is often a typo or a made-up figure. */
const SUSPECT_YEARLY_USD = 900_000;
const BLOCKING: readonly JobFlag[] = ["citizenship", "clearance", "citizen_or_pr", "no_sponsorship"];
/** Titles of people who do the work, as opposed to sell, recruit or run it. A field may be found in such a posting's text. */
const MAKER = /(?<![a-z])(?:engineer|engineering|developer|scientist|researcher|research|linguist|annotator|specialist|expert|architect|programmer|mts|member of technical staff)s?(?![a-z])/i;

/** What the posting says, from its text. Pay stated by the board comes first. */
export function factsOf(c: Candidate): Facts | null {
  if (c.description === null) return null;
  const facts = extractFacts(c.description, c.hadHiddenText);
  return {
    flags: facts.flags,
    pay: c.pay ?? facts.pay,
    yearsRequired: facts.yearsRequired,
  };
}

/** The posting is open to someone who needs a visa: it says it sponsors, or welcomes OPT or CPT without also saying no. */
export const opensToVisas = (flags: readonly JobFlag[]): boolean =>
  flags.includes("sponsors_visa") || (flags.includes("welcomes_opt_cpt") && !flags.includes("no_sponsorship"));

/**
 * Judges a job. `factsNow` gives factsOf(c), worked out once and only when a
 * check needs it. Cheap checks come first, so most jobs are left out on their
 * title alone and their text is never scanned.
 */
export function judge(c: Candidate, plan: Plan, now: Date, factsNow: () => Facts | null): Verdict {
  const title = c.title;
  const text = c.description;
  const needs: string[] = [];
  const matched: string[] = [];
  const reject = (reason: string): Verdict => ({ kind: "reject", reason });

  if (plan.titleLacks?.test(title)) return reject("title has a word asked to be left out");
  if (plan.titleHas && !plan.titleHas.test(title)) return reject("title lacks the asked-for words");
  if (plan.companies.length > 0) {
    const names = c.companyNames.map(squash);
    if (!plan.companies.some((want) => names.some((name) => name === squash(want) || (squash(want).length >= 4 && name.includes(squash(want)))))) {
      return reject("another company");
    }
  }
  for (const role of plan.roles) {
    if (!role.title.test(title)) return reject(`title is not a ${role.label} role`);
  }
  if (plan.softwareOnly && NOT_SOFTWARE.test(title)) return reject("title is not a software role");
  if (plan.makersOnly && NOT_MAKER.test(title)) return reject("a manager's, recruiter's or seller's title");

  // The level. Internships only when asked for.
  const wantsIntern = plan.level === "intern" || Boolean(plan.titleHas?.test("intern") || plan.titleHas?.test("internship"));
  if (!wantsIntern && ENTRY.intern.test(title)) return reject("an internship");
  if (plan.level === "entry") {
    // A title that says "new grad" is not enough: a required PhD, or 2 or more years, still leaves it out.
    // A plain title that states no years stays. Many new-grad postings never say "new grad".
    // "1+ years of SQL" is not that: the fewest years a posting names sits in senior ones too, so those stay out
    // unless the posting also says it is for new graduates.
    if (!plan.wantsDoctorate && DOCTORATE_WORD.test(title)) return reject("title is for PhD graduates");
    if (!plan.wantsDoctorate && text !== null && phdOnly(text)) return reject("asks for a PhD");
    const years = text === null ? null : (factsNow()?.yearsRequired ?? null);
    if (years !== null && years >= 2) return reject(`asks for ${years}+ years`);
    if (ENTRY.strong.test(title)) matched.push("entry level");
    else if (ENTRY.seniorish.test(title)) return reject("title is past entry level");
    else if (ENTRY.title.test(title) || ENTRY.firstRung.test(title)) matched.push("entry level");
    else if (text === null) needs.push("entry level");
    else if (ENTRY.text.test(text) && !saysEntry(text)) return reject("posting does not say it is for new graduates");
    else if (saysEntry(text) || years === null) matched.push("entry level");
    else return reject("posting does not say it is for new graduates");
  } else if (plan.level === "intern") {
    if (!ENTRY.intern.test(title)) return reject("not an internship");
  } else if (plan.level && plan.levelTerm && !plan.levelTerm.test(title)) {
    return reject(`title is not ${plan.level}`);
  }

  // Fields: at least one in the title; the rest in the title or the posting. When the query also names a topic
  // ("African languages NLP"), the topic is what narrows it: a maker's title will do, with the field in the posting.
  if (plan.fields.length > 0) {
    const inTitle = plan.fields.filter((f) => f.title.test(title));
    if (inTitle.length === 0) {
      if (plan.topics.length === 0 || !MAKER.test(title)) return reject("title is not in the asked-for field");
      if (text === null) needs.push(plan.fields[0]!.label);
      else {
        const inText = plan.fields.find((f) => f.text.test(text));
        if (!inText) return reject("title is not in the asked-for field");
        inTitle.push(inText);
      }
    }
    matched.push(...inTitle.map((f) => f.label));
    for (const f of plan.fields) {
      if (inTitle.includes(f)) continue;
      if (text === null) needs.push(f.label);
      else if (f.text.test(text)) matched.push(f.label);
      else return reject(`not about ${f.label}`);
    }
  }

  // Topics: in the title or the posting; any of them after an "or", otherwise all.
  if (plan.topics.length > 0) {
    const names = `${c.company} ${c.companyNames.join(" ")}`;
    const found = plan.topics.filter((t) => t.title.test(title) || t.text.test(names) || (text !== null && t.text.test(text)));
    const missing = plan.topics.filter((t) => !found.includes(t));
    matched.push(...found.map((t) => t.label));
    const enough = plan.topicsAny ? found.length > 0 : missing.length === 0;
    if (!enough) {
      if (text !== null) return reject(`does not mention ${missing.map((t) => t.label).join(" or ")}`);
      needs.push(...missing.map((t) => t.label));
    }
  }

  // Domains: the company's tags, its name, the title or the posting. When companies are asked for by name, the
  // domain is the team's: "payments engineer at Stripe" wants payments in the title, not in Stripe's description of itself.
  for (const d of plan.domains) {
    if (plan.companies.length > 0) {
      if (!d.title.test(title)) return reject(`title is not about ${d.label}`);
      matched.push(d.label);
      continue;
    }
    const byTag = d.tags.some((tag) => c.tags.includes(tag));
    if (byTag || d.text.test(title) || d.text.test(`${c.company} ${c.companyNames.join(" ")}`)) matched.push(d.label);
    else if (text === null) needs.push(d.label);
    else if (d.text.test(text)) matched.push(d.label);
    else return reject(`not a ${d.label} company`);
  }

  // Where the work is done: remote, hybrid or on-site.
  const remoteJob = c.remote || /\bremote\b/i.test(c.location);
  const workPlace = workPlaceCheck(c, plan, remoteJob);
  if (workPlace === NEEDS_POSTING) {
    if (text === null) needs.push("hybrid");
    else if (!HYBRID_TEXT.test(text)) return reject("posting does not say hybrid");
  } else if (workPlace !== null) return reject(workPlace);

  // Place. A remote job counts when it is in the place asked for, or open to people in its country ("Remote (UK)"
  // is not open to someone in Chicago), or to people where the user lives when no place was asked for.
  if (plan.place) {
    const here = placeMatches(plan.place, c.location);
    if (plan.remote && remoteJob ? !(here || remoteOpen(plan, openWhere(c))) : !here) return reject(`not in ${plan.place.label}`);
  } else {
    // No place asked for: the job is in the user's country, or remote and open to people there (query.ts, inCountry).
    const country = plan.inCountry ?? (remoteJob ? plan.openTo : null);
    if (country && !opensTo(country, remoteJob ? openWhere(c) : c.location)) return reject(remoteJob ? `not open to people in ${country.label}` : `not in ${country.label}`);
  }

  // Dates. A board that gives no date cannot pass a date filter the user asked for.
  // With none asked for, a known date older than 60 days is left out. Asking for older jobs (olderThanDays) or a
  // window (postedWithinDays) lifts that. A missing date is not treated as old.
  if (plan.postedWithinDays !== null || plan.olderThanDays !== null) {
    if (!c.postedAt) return reject("the board gives no posting date");
    const age = (now.getTime() - c.postedAt.getTime()) / DAY_MS;
    if (plan.postedWithinDays !== null && age > plan.postedWithinDays) return reject(`posted ${Math.floor(age)} days ago`);
    if (plan.olderThanDays !== null && age <= plan.olderThanDays) return reject(`posted ${Math.floor(age)} days ago`);
  } else if (c.postedAt) {
    const age = (now.getTime() - c.postedAt.getTime()) / DAY_MS;
    if (age > DEFAULT_MAX_AGE_DAYS) return reject(`posted ${Math.floor(age)} days ago`);
  }

  // Pay: the board's figure, or the posting's, compared only in the currency asked for. Nothing is converted.
  if (plan.minPay !== null) {
    const pay: Pay | null = factsNow()?.pay ?? c.pay;
    if (pay) {
      const currency = (pay.currency || "USD").toUpperCase();
      if (currency !== plan.payCurrency) return { kind: "reject", reason: `states pay in ${currencyName(currency)}`, payIn: currency };
      if ((pay.max || pay.min) < plan.minPay) return reject("pays less than asked");
    } else if (text === null) needs.push("pay");
    else return reject("states no yearly pay");
  }

  // Visas: only the posting's own words count.
  if (plan.sponsorsVisa || plan.welcomesOptCpt || plan.excludeBlocked) {
    const facts = factsNow();
    if (!facts) needs.push("visa wording");
    else {
      if (plan.sponsorsVisa && !opensToVisas(facts.flags)) return reject("posting does not say it sponsors visas");
      if (plan.welcomesOptCpt && !facts.flags.includes("welcomes_opt_cpt")) return reject("posting does not say it welcomes OPT or CPT");
      if (plan.excludeBlocked && facts.flags.some((f) => BLOCKING.includes(f))) return reject("posting asks for citizenship or says no sponsorship");
    }
  }

  // Phrases the posting must or must not say (filters.ts).
  if (plan.postingHas.length > 0 || plan.postingLacks.length > 0) {
    if (text === null) needs.push("posting words");
    else if (!postingPasses(text, plan)) return reject("posting does not say the asked-for words");
    else if (plan.postingHas.length > 0) matched.push("posting words");
  }

  if (needs.length > 0) return { kind: "pending", needs: [...new Set(needs)], matched: [...new Set(matched)] };
  return { kind: "accept", matched: [...new Set(matched)] };
}

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Where a remote job is open to: its location, or every country its source lists. */
const openWhere = (c: Candidate): string => (c.countries?.length ? `Remote · ${c.countries.join(", ")}` : c.location);

/** "Hybrid" in a job's place or title. "Hybrid cloud" and "hybrid apps" are kinds of work, not a place. */
const HYBRID = /\bhybrid\b(?![\s-]+(?:cloud|clouds|apps?|applications?|mobile|vehicles?|cars?|electric|systems?|models?|integration|infrastructure)\b)/i;
/**
 * A posting that says the job is hybrid: "a hybrid role", "hybrid work schedule", "(Hybrid)", "Hybrid - Austin",
 * "three days a week in the office". "Hybrid cloud" is not one.
 */
const HYBRID_TEXT =
  /\bhybrid[\s-]+(?:work(?:ing)?|schedule|role|position|arrangement|setup|set-up|policy|opportunity|workplace|office|in[\s-]office|on[\s-]?site)\b|\b(?:is|are|be|this)\s+(?:a\s+)?hybrid\b(?![\s-]+cloud)|\(\s*hybrid\s*\)|\bhybrid\s*[:|–-]\s|\b(?:[1-4]|one|two|three|four)(?:\s*(?:-|to|or)\s*(?:[2-5]|two|three|four|five))?\s+days?\s+(?:a|per|each)\s+week\s+(?:in|at)\s+(?:the|our|an?)\s+(?:office|studio|hq|headquarters)\b|\b(?:in|at)\s+(?:the|our)\s+office\s+(?:[1-4]|one|two|three|four)(?:\s*(?:-|to|or)\s*(?:[2-5]|two|three|four|five))?\s+days?\b/i;
/** Only the posting can say whether the job is hybrid. */
const NEEDS_POSTING = "needs posting";

/**
 * Whether a job is done where the plan asks: null when it is, the reason when it is not, or NEEDS_POSTING when only
 * its posting can say it is hybrid. A job is remote when the board marks it so or its place says remote, hybrid when
 * its place or title says hybrid, and otherwise taken to be on-site: boards seldom say when a job is hybrid.
 */
function workPlaceCheck(c: Candidate, plan: Plan, remote: boolean): string | null {
  const wants = plan.workPlaces;
  if (wants.length === 0) return null;
  const hybrid = HYBRID.test(c.location) || HYBRID.test(c.title);
  if ((remote && wants.includes("remote")) || (hybrid && wants.includes("hybrid"))) return null;
  if (!wants.includes("hybrid") && !wants.includes("on-site")) return "not remote";
  if (hybrid) return "a hybrid job";
  if (remote) return "a remote job";
  return wants.includes("on-site") ? null : NEEDS_POSTING;
}

/** A remote job's place opens it to the user: they said anywhere, or it is open to their country, or (when that is not known) it names nowhere. */
function remoteOpen(plan: Plan, location: string): boolean {
  if (plan.anywhere) return true;
  return plan.openTo ? opensTo(plan.openTo, location) : namesNowhere(location);
}

const ENTRY_ALL = new RegExp(ENTRY.text.source, "gi");
const TURNED = /\b(?:not|no|never|isn['’]?t|aren['’]?t|won['’]?t|nor)\b/i;
const DOCTORATE_WORD = /\b(?:ph\.?\s*d\.?|doctorate|doctoral)\b/i;
const DOCTORATE = new RegExp(DOCTORATE_WORD.source, "gi");

/**
 * The posting requires a doctorate. Only the few words just before the degree count as a turn
 * ("no PhD required"), so an earlier "no" in the same sentence does not ("No relocation offered; a PhD is required").
 * "PhD preferred" does not count.
 */
function phdOnly(text: string): boolean {
  let seen = 0;
  for (const m of text.matchAll(DOCTORATE)) {
    if (++seen > 8) break;
    const near = text.slice(Math.max(0, m.index - 24), m.index);
    const before = near.slice(Math.max(near.lastIndexOf(";"), near.lastIndexOf(","), near.lastIndexOf("."), near.lastIndexOf("\n"), near.lastIndexOf("!"), near.lastIndexOf("?")) + 1);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 32);
    if (TURNED.test(before) || TURNED.test(after)) continue;
    if (/\b(?:preferred|plus|optional|equivalent)\b/i.test(after)) continue;
    const around = text.slice(Math.max(0, m.index - 16), m.index + m[0].length + 40);
    if (/\b(?:required|mandatory|necessary)\b|\bmust have\b|\brequires an?\b/i.test(around)) return true;
  }
  return false;
}

/** Yearly US-dollar pay over $900,000. The job stays; the search says the figure looks suspect. */
export function payIsSuspect(pay: Pay | null): boolean {
  if (!pay) return false;
  return (pay.currency || "USD").toUpperCase() === "USD" && Math.max(pay.min, pay.max) > SUSPECT_YEARLY_USD;
}

/** The posting says the job is for new graduates or the first years, and its sentence does not turn it around ("not intended for new graduates"). */
function saysEntry(text: string): boolean {
  let seen = 0;
  for (const m of text.matchAll(ENTRY_ALL)) {
    if (++seen > 20) break;
    const before = text.slice(Math.max(0, m.index - 80), m.index);
    const sentence = before.slice(Math.max(before.lastIndexOf("."), before.lastIndexOf("\n"), before.lastIndexOf("!"), before.lastIndexOf("?")) + 1);
    if (!TURNED.test(sentence)) return true;
  }
  return false;
}

const lacksCache = new Map<string, RegExp | null>();
/** The posting says one of the asked-for phrases (when there are any) and none of the ruled-out ones. */
function postingPasses(text: string, plan: Plan): boolean {
  if (plan.postingHas.length > 0) return passes(text, { phrases: plan.postingHas, notPhrases: plan.postingLacks });
  const key = plan.postingLacks.join("\u0000");
  if (!lacksCache.has(key)) {
    if (lacksCache.size > 50) lacksCache.clear();
    const source = anyOf(plan.postingLacks);
    lacksCache.set(key, source === null ? null : new RegExp(source, "i"));
  }
  const not = lacksCache.get(key) ?? null;
  return !(not && not.test(text));
}

/** The score profile for a plan: the asked-for words count as the top role match, the asked-for place as the top place. */
export function profileFor(plan: Plan): ScoreProfile {
  const terms = (plan.fields.length > 0 ? plan.fields : plan.roles.length > 0 ? plan.roles : plan.topics).slice(0, 20);
  // Each term's own title pattern, so a title that says its words in any order ("Analyst, FP&A") counts.
  const role = terms.length === 0 ? null : new RegExp(terms.map((t) => `(?:${t.title.source})`).join("|"), "i");
  return { role, place: scoreProfile([], plan.place?.alts ?? []).place };
}

/** A score out of about 140: the job score out of 100, and points for the words matched and for a direct search hit. */
export function rank(c: Candidate, plan: Plan, profile: ScoreProfile, now: Date, facts: Facts | null, matched: readonly string[]): { score: number; why: string[] } {
  const base = scoreJob({ title: c.title, location: c.location, remote: c.remote, postedAt: c.postedAt }, profile, now);
  const inTitle = [...plan.fields, ...plan.topics, ...plan.domains].filter((t) => t.title.test(c.title)).length;
  // A title that names the job asked for exactly ("Staff Accountant" for a staff accountant) before its variants ("Accountant II").
  const exact = plan.roles.filter((r) => r.named?.test(c.title)).length;
  let extra = Math.min(16, 8 * inTitle) + Math.min(9, 3 * matched.length) + Math.min(8, 4 * exact);
  const why = base.parts.filter((p) => p.points > 0).map((p) => `${p.name}: ${p.reason}`);
  if (c.hit) {
    extra += 10;
    why.push("a web search found this job");
  }
  if (facts && (plan.sponsorsVisa || plan.welcomesOptCpt) && opensToVisas(facts.flags)) extra += 4;
  if ((facts?.pay ?? c.pay) !== null) extra += 2;
  if (facts?.flags.some((f) => BLOCKING.includes(f))) extra -= 6;
  return { score: base.score + extra, why };
}
