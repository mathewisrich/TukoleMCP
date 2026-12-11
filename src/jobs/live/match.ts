import { anyOf, passes } from "../filters.ts";
import { scoreJob, scoreProfile, type ScoreProfile } from "../score.ts";
import { extractFacts, type JobFlag } from "../text.ts";
import { ENTRY, genericRemote, NOT_MAKER, NOT_SOFTWARE, placeMatches, type Plan, type Term } from "./query.ts";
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
  | { kind: "reject"; reason: string }
  | { kind: "pending"; needs: string[]; matched: string[] }
  | { kind: "accept"; matched: string[] };

const DAY_MS = 86_400_000;
const BLOCKING: readonly JobFlag[] = ["citizenship", "clearance", "citizen_or_pr", "no_sponsorship"];
/** Titles of people who do the work, as opposed to sell, recruit or run it. A field may be found in such a posting's text. */
const MAKER = /(?<![a-z])(?:engineer|engineering|developer|scientist|researcher|research|linguist|annotator|specialist|expert|architect|programmer|mts|member of technical staff)s?(?![a-z])/i;

/** What the posting says, from its text. Pay stated by the board comes first. */
export function factsOf(c: Candidate): Facts | null {
  if (c.description === null) return null;
  const facts = extractFacts(c.description, c.hadHiddenText);
  return {
    flags: facts.flags,
    pay: c.pay ?? (facts.pay ? { ...facts.pay, currency: "USD" } : null),
    yearsRequired: facts.yearsRequired,
  };
}

/** The posting is open to someone who needs a visa: it says it sponsors, or welcomes OPT or CPT without also saying no. */
export const opensToVisas = (flags: readonly JobFlag[]): boolean =>
  flags.includes("sponsors_visa") || (flags.includes("welcomes_opt_cpt") && !flags.includes("no_sponsorship"));

const usdTop = (pay: Pay | null): number | null => (pay && (pay.currency || "USD").toUpperCase() === "USD" ? pay.max || pay.min : null);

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
    if (ENTRY.strong.test(title)) matched.push("entry level");
    else if (ENTRY.seniorish.test(title)) return reject("title is past entry level");
    else if (ENTRY.title.test(title) || ENTRY.firstRung.test(title)) matched.push("entry level");
    else if (text === null) needs.push("entry level");
    else {
      // A plain title ("Software Engineer") counts only when its posting says it is for new graduates or the
      // first years ("0-2 years"). The fewest years a posting names is no sign: "1+ years of SQL" sits in senior ones too.
      const years = factsNow()?.yearsRequired ?? null;
      if (years !== null && years > 2) return reject(`asks for ${years}+ years`);
      if (!saysEntry(text)) return reject("posting does not say it is for new graduates");
      matched.push("entry level");
    }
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

  // Place.
  if (plan.remote && !(c.remote || /\bremote\b/i.test(c.location))) return reject("not remote");
  if (plan.place) {
    const here = placeMatches(plan.place, c.location);
    if (plan.remote ? !(here || genericRemote(c.location)) : !here) return reject(`not in ${plan.place.label}`);
  }

  // Dates. A board that gives no date cannot pass a date filter.
  if (plan.postedWithinDays !== null || plan.olderThanDays !== null) {
    if (!c.postedAt) return reject("the board gives no posting date");
    const age = (now.getTime() - c.postedAt.getTime()) / DAY_MS;
    if (plan.postedWithinDays !== null && age > plan.postedWithinDays) return reject(`posted ${Math.floor(age)} days ago`);
    if (plan.olderThanDays !== null && age <= plan.olderThanDays) return reject(`posted ${Math.floor(age)} days ago`);
  }

  // Pay: the board's figure, or the posting's.
  if (plan.minPay !== null) {
    const top = usdTop(factsNow()?.pay ?? c.pay);
    if (top !== null) {
      if (top < plan.minPay) return reject("pays less than asked");
    } else if (text === null) needs.push("pay");
    else return reject("states no yearly pay in US dollars");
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

const ENTRY_ALL = new RegExp(ENTRY.text.source, "gi");
const TURNED = /\b(?:not|no|never|isn['’]?t|aren['’]?t|won['’]?t|nor)\b/i;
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
  const titleWords = (plan.fields.length > 0 ? plan.fields : plan.roles.length > 0 ? plan.roles : plan.topics).flatMap((t: Term) => t.alts);
  return scoreProfile(titleWords.slice(0, 60), plan.place?.alts ?? []);
}

/** A score out of about 140: the job score out of 100, and points for the words matched and for a direct search hit. */
export function rank(c: Candidate, plan: Plan, profile: ScoreProfile, now: Date, facts: Facts | null, matched: readonly string[]): { score: number; why: string[] } {
  const base = scoreJob({ title: c.title, location: c.location, remote: c.remote, postedAt: c.postedAt }, profile, now);
  const inTitle = [...plan.fields, ...plan.topics, ...plan.domains].filter((t) => t.title.test(c.title)).length;
  let extra = Math.min(16, 8 * inTitle) + Math.min(9, 3 * matched.length);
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
