import { readFileSync } from "node:fs";
import path from "node:path";
import { DATA } from "../../data.ts";
import { cleanPhrases } from "../filters.ts";
import { CURRENCY_MARK, currencyOf } from "../text.ts";
import { countryOf, placesNamed, US_CITIES, US_NAMES, US_STATES, type Country } from "./countries.ts";
import type { LiveRequest, Understood, WorkPlace } from "./types.ts";
import { escapeRegExp } from "../../strings.ts";

export { IN_US } from "./countries.ts";

/**
 * Reads a live search request: the plain-word filters in its query ("remote",
 * "posted this week", "$180k+", "sponsors OPT", "in New York"), and the words
 * left over, sorted into roles (title must say it), fields (title should say
 * it), domains (the company or posting is about it), levels and topics.
 *
 * Everything here is fixed patterns over the user's own words; nothing is
 * sent to a model. Every word becomes an escaped pattern, so no input can turn
 * into a slow or harmful one. Jobs a request may name ("financial analyst",
 * "registered nurse") and fields of work are data (data/titles.json), as are
 * industries and topics (data/domains.json).
 */

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;
export const DEFAULT_DEADLINE_MS = 25_000;
export const MAX_DEADLINE_MS = 60_000;
export const MIN_DEADLINE_MS = 1_000;


/** One word or phrase as a pattern: spaces and hyphens inside it match either; edges are whole-word. */
function phrase(alt: string): string {
  const body = alt
    .trim()
    .split(/[\s-]+/)
    .filter(Boolean)
    .map(escapeRegExp)
    .join("[\\s\\-–/]*");
  const start = /^[a-z0-9]/i.test(alt.trim()) ? "(?<![a-z0-9])" : "";
  const end = /[a-z0-9]$/i.test(alt.trim()) ? "(?![a-z0-9])" : "";
  return `${start}${body}${end}`;
}

/** Any of the words or phrases, whole words, ignoring case. Null for an empty list. */
export function anyWord(alts: readonly string[]): RegExp | null {
  const parts = [...new Set(alts.map((a) => a.trim().toLowerCase()).filter(Boolean))].map(phrase);
  return parts.length === 0 ? null : new RegExp(parts.join("|"), "i");
}

const words = (list: readonly string[]): string[] => [...new Set(list.map((a) => a.trim().toLowerCase()).filter(Boolean))];

/**
 * A title pattern: any of the phrases, or every word of a group in any order (["analyst", "fp&a"] in "Senior
 * Analyst, FP&A"), and none of the words ruled out. One pattern, anchored at the start, so a title is read once.
 * Null when there is nothing to look for.
 */
export function titlePattern(any: readonly string[], all: readonly (readonly string[])[] = [], not: readonly string[] = []): RegExp | null {
  const phrases = words(any).map(phrase);
  const groups = all.map(words).filter((g) => g.length > 0).map((g) => g.map((w) => `(?=[\\s\\S]*?${phrase(w)})`).join(""));
  const ways = [...(phrases.length > 0 ? [`[\\s\\S]*?(?:${phrases.join("|")})`] : []), ...groups];
  if (ways.length === 0) return null;
  const out = words(not).map(phrase);
  return new RegExp(`^${out.length > 0 ? `(?![\\s\\S]*?(?:${out.join("|")}))` : ""}(?:${ways.join("|")})`, "i");
}

// ------------------------------------------------------------ vocabulary

export type Level = "entry" | "senior" | "staff" | "principal" | "lead" | "intern";
type Kind = "role" | "level" | "field" | "domain" | "topic" | "generic";

export interface Entry {
  kind: Kind;
  label: string;
  alts: readonly string[];
  /** Company tags (data/companies.json) that count as this domain, or whose companies are worth reading first for it. */
  tags?: readonly string[];
  /** Words to look for in the names of boards, to find companies about this. */
  names?: readonly string[];
  level?: Level;
  /** Groups of words a title may say instead of one of alts, all of them in any order (data/titles.json). */
  all?: readonly (readonly string[])[];
  /** Words that rule a title out, unless the request says them too. */
  not?: readonly string[];
}

/** An engineer's title says "engineer", not only "engineering": "Head of Engineering", "Analyst, Engineering Operations" are not. */
const ENGINEER = ["engineer", "engineers", "developer", "developers", "swe", "sde", "programmer", "member of technical staff", "mts"];
const AI = [
  "ai", "a.i.", "ml", "ai/ml", "ml/ai", "machine learning", "artificial intelligence", "llm", "llms", "genai", "gen ai", "generative ai",
  "applied ai", "deep learning", "agentic", "ai agent", "ai agents", "mlops", "inference",
];
const NLP = [
  "nlp", "natural language", "language model", "language models", "llm", "llms", "speech", "linguist", "linguistics", "computational linguistics",
  "conversational ai", "asr", "speech recognition", "text-to-speech", "tts", "machine translation", "translation", "multilingual", "language technology",
  "language technologies", "language ai",
];

/** Industries and topics with known neighbours, which contributors add to without a code change. */
export const DOMAINS_FILE = path.join(path.dirname(DATA.companiesFile), "domains.json");

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : []);

/** The entries of one list in a domains file. An entry without a label, words or matches is a mistake worth hearing about. */
function entriesIn(file: string, list: unknown, kind: "domain" | "topic"): { keys: string[]; entry: Entry }[] {
  return (Array.isArray(list) ? (list as Record<string, unknown>[]) : []).map((raw, i) => {
    const label = typeof raw["label"] === "string" ? raw["label"].trim() : "";
    const keys = strings(raw["words"]).map((w) => w.toLowerCase());
    const alts = strings(raw["matches"]);
    if (!label || keys.length === 0 || alts.length === 0) throw new Error(`${file}: ${kind} ${i + 1} needs a label, words and matches`);
    // A topic with no board names looks for its own words in boards' names.
    const names = Array.isArray(raw["boardNames"]) ? strings(raw["boardNames"]) : undefined;
    return { keys, entry: { kind, label, alts, tags: strings(raw["tags"]), ...(names ? { names } : {}) } };
  });
}

/** The domains and topics in a file shaped like data/domains.json, each with the words a request may use for it. */
export function readDomains(file: string): { keys: string[]; entry: Entry }[] {
  const data = JSON.parse(readFileSync(file, "utf8")) as { domains?: unknown; topics?: unknown };
  return [...entriesIn(file, data.domains, "domain"), ...entriesIn(file, data.topics, "topic")];
}

/** Jobs people ask for by name ("financial analyst", "registered nurse"), and fields of work ("finance", "sales"). */
export const TITLES_FILE = path.join(path.dirname(DATA.companiesFile), "titles.json");

/**
 * The job titles (roles) and fields of work in a file shaped like data/titles.json. Each title's list holds
 * phrases, any of which will do, and lists of words that must all be there. Words every entry rules out
 * (notForAny: recruiters' titles) are added to each entry whose own titles do not say them.
 */
export function readTitles(file: string): { keys: string[]; entry: Entry }[] {
  const data = JSON.parse(readFileSync(file, "utf8")) as { notForAny?: unknown; titles?: unknown; fields?: unknown };
  const forAny = strings(data.notForAny).map((w) => w.toLowerCase());
  const read = (list: unknown, kind: "role" | "field", name: string): { keys: string[]; entry: Entry }[] =>
    (Array.isArray(list) ? (list as Record<string, unknown>[]) : []).map((raw, i) => {
      const label = typeof raw["label"] === "string" ? raw["label"].trim() : "";
      const keys = strings(raw["words"]).map((w) => w.toLowerCase());
      const titles = Array.isArray(raw["titles"]) ? (raw["titles"] as unknown[]) : [];
      const alts = titles.filter((t): t is string => typeof t === "string" && t.trim() !== "");
      const all = titles.filter(Array.isArray).map((group) => strings(group)).filter((group) => group.length > 0);
      if (!label || keys.length === 0 || alts.length + all.length === 0) throw new Error(`${file}: ${name} ${i + 1} needs a label, words and titles`);
      const own = anyWord([...alts, ...all.flat()]);
      const not = [...strings(raw["notTitles"]), ...(forAny.some((w) => own?.test(w)) ? [] : forAny)];
      const names = Array.isArray(raw["boardNames"]) ? strings(raw["boardNames"]) : undefined;
      return { keys, entry: { kind, label, alts, all, not, tags: strings(raw["tags"]), ...(names ? { names } : {}) } };
    });
  return [...read(data.titles, "role", "title"), ...read(data.fields, "field", "field")];
}

let vocab: ReadonlyMap<string, Entry> | null = null;

/** Words and phrases, each with what it means for a search. Data: a new word is one line, here or in data/domains.json. */
function vocabulary(): ReadonlyMap<string, Entry> {
  if (vocab) return vocab;
  const map = new Map<string, Entry>();
  const add = (keys: readonly string[], entry: Entry): void => {
    for (const key of keys) map.set(key, entry);
  };
  // Roles: the title must say one of these.
  add(["engineer", "engineers", "engineering", "developer", "developers", "dev", "devs", "swe", "sde", "programmer", "programmers", "coder",
    "software engineer", "software engineers", "software developer", "software developers", "software engineering"], { kind: "role", label: "engineer", alts: ENGINEER });
  add(["scientist", "scientists"], { kind: "role", label: "scientist", alts: ["scientist", "scientists", "researcher"] });
  add(["researcher", "researchers"], { kind: "role", label: "researcher", alts: ["researcher", "research", "scientist"] });
  add(["designer", "designers"], { kind: "role", label: "designer", alts: ["designer", "design"] });
  add(["analyst", "analysts"], { kind: "role", label: "analyst", alts: ["analyst", "analytics"] });
  add(["product manager", "product managers", "pm"], { kind: "role", label: "product manager", alts: ["product manager", "product lead", "product owner", "group product manager"] });
  add(["manager", "managers"], { kind: "role", label: "manager", alts: ["manager", "head of", "director"] });
  add(["engineering manager", "engineering managers", "engineering lead", "head of engineering", "engineering director", "director of engineering"],
    { kind: "role", label: "engineering manager", alts: ["engineering manager", "manager, engineering", "engineering lead", "head of engineering", "engineering director", "director of engineering", "director, engineering"] });
  add(["architect", "architects"], { kind: "role", label: "architect", alts: ["architect"] });
  // Levels.
  add(["new grad", "new grads", "new graduate", "new graduates", "recent grad", "recent grads", "recent graduate", "recent graduates", "graduate", "grad",
    "entry level", "entry-level", "entry", "junior", "jr", "early career", "early-career", "university grad", "campus", "fresh graduate",
    "fresher", "freshers", "graduate scheme", "graduate schemes", "grad scheme", "graduate program", "graduate programme",
    // No experience or degree asked for, or the first year: the entry level.
    "no experience", "no experience needed", "no experience required", "no experience necessary", "no prior experience", "no previous experience",
    "without experience", "no degree", "no degree needed", "no degree required", "no college degree", "without a degree", "without degree",
    "0-1 years", "0-1 year", "0-1 years experience", "0-1 years of experience", "0-2 years", "0-2 years experience", "0-2 years of experience",
    "0 to 1 years", "0 to 2 years", "less than 1 year", "less than a year"],
  { kind: "level", label: "new grad / entry level", alts: [], level: "entry" });
  add(["senior", "sr"], { kind: "level", label: "senior", alts: ["senior", "sr", "sr."], level: "senior" });
  add(["staff"], { kind: "level", label: "staff", alts: ["staff"], level: "staff" });
  add(["principal"], { kind: "level", label: "principal", alts: ["principal"], level: "principal" });
  add(["lead", "tech lead"], { kind: "level", label: "lead", alts: ["lead", "tech lead"], level: "lead" });
  add(["intern", "interns", "internship", "internships", "co-op", "coop"], { kind: "level", label: "intern", alts: ["intern", "internship", "co-op", "coop"], level: "intern" });
  // Fields: what the work is; the title should say it.
  add(["ai", "a.i.", "a.i", "ai/ml", "ml/ai", "ml", "machine learning", "artificial intelligence", "genai", "gen ai", "generative ai", "applied ai", "llm", "llms",
    "deep learning", "mlops", "agentic", "ai agents"], { kind: "field", label: "AI / ML", alts: AI, tags: ["ai"], names: ["ai", "ml", "intelligence"] });
  add(["nlp", "natural language processing", "natural language", "computational linguistics", "language models", "language model", "speech recognition"],
    { kind: "field", label: "NLP / language", alts: NLP, tags: ["ai"], names: ["language", "languages", "speech", "voice", "nlp", "lingo", "translate"] });
  add(["speech", "voice", "audio"], { kind: "field", label: "speech / voice", names: ["speech", "voice", "audio"], alts: ["speech", "voice", "audio", "asr", "tts", "text-to-speech", "speech recognition"] });
  add(["backend", "back-end", "back end", "server", "server-side"], { kind: "field", label: "backend", alts: ["backend", "back-end", "back end", "server", "server-side", "api", "apis", "platform", "distributed systems", "microservices"] });
  add(["frontend", "front-end", "front end", "ui"], { kind: "field", label: "frontend", alts: ["frontend", "front-end", "front end", "ui", "web", "react"] });
  add(["full stack", "full-stack", "fullstack"], { kind: "field", label: "full stack", alts: ["full stack", "full-stack", "fullstack"] });
  add(["mobile", "ios", "android", "react native"], { kind: "field", label: "mobile", alts: ["mobile", "ios", "android", "react native"] });
  add(["data", "analytics"], { kind: "field", label: "data", alts: ["data", "analytics", "etl"] });
  add(["data science"], { kind: "field", label: "data science", alts: ["data science", "data scientist", "machine learning"] });
  add(["infrastructure", "infra", "platform", "devops", "sre", "site reliability", "cloud"],
    { kind: "field", label: "infrastructure", alts: ["infrastructure", "infra", "platform", "devops", "sre", "site reliability", "cloud", "kubernetes"] });
  add(["security", "appsec", "infosec", "cybersecurity"], { kind: "field", label: "security", names: ["security", "cyber", "secure"], alts: ["security", "appsec", "infosec", "cybersecurity", "cyber security"] });
  add(["embedded", "firmware"], { kind: "field", label: "embedded", alts: ["embedded", "firmware"] });
  add(["computer vision", "vision", "cv"], { kind: "field", label: "computer vision", alts: ["computer vision", "vision", "perception", "imaging"] });
  add(["robotics", "robot", "autonomy"], { kind: "field", label: "robotics", names: ["robotics", "robot", "robots", "autonomy"], alts: ["robotics", "robot", "autonomy", "autonomous"] });
  add(["research"], { kind: "field", label: "research", alts: ["research", "researcher", "scientist"] });
  add(["product"], { kind: "field", label: "product", alts: ["product"] });
  add(["growth"], { kind: "field", label: "growth", alts: ["growth"] });
  add(["search", "ranking", "recommendations", "retrieval"], { kind: "field", label: "search / ranking", alts: ["search", "ranking", "retrieval", "recommendations", "recommender", "relevance"] });
  add(["forward deployed", "fde"], { kind: "field", label: "forward deployed", alts: ["forward deployed", "fde"] });
  add(["founding"], { kind: "field", label: "founding", alts: ["founding", "founding engineer"] });
  add(["quant", "quantitative"], { kind: "field", label: "quant", alts: ["quant", "quantitative"] });
  // Domains (what the company does) and topics with known neighbours, from data/domains.json.
  for (const { keys, entry } of readDomains(DOMAINS_FILE)) add(keys, entry);
  // Jobs asked for by name and fields of work, from data/titles.json: "staff accountant" is one job, not a level
  // ("staff") and a word.
  for (const { keys, entry } of readTitles(TITLES_FILE)) add(keys, entry);
  // Skills written more than one way. Any other word is a topic of its own.
  add(["go", "golang"], { kind: "topic", label: "Go", alts: ["golang", "go"] });
  add(["c++", "cpp"], { kind: "topic", label: "C++", alts: ["c++"] });
  add(["typescript", "ts"], { kind: "topic", label: "TypeScript", alts: ["typescript"] });
  // Words that say nothing a posting can be checked for. They still go to the web search.
  add(["software", "tech", "technology", "technical", "startup", "startups", "early stage", "early-stage", "team", "teams", "hybrid", "onsite", "on-site",
    "in-person", "full time", "full-time", "fulltime", "permanent", "contract", "us-based", "u.s.-based"], { kind: "generic", label: "", alts: [] });
  vocab = map;
  return map;
}

/** Words that carry no meaning for a search. */
const STOP = new Set([
  "find", "me", "my", "i", "im", "i'm", "we", "us", "our", "you", "your", "looking", "look", "search", "searching", "show", "get", "give", "list", "any", "some",
  "all", "jobs", "job", "roles", "role", "positions", "position", "openings", "opening", "opportunities", "opportunity", "vacancies", "vacancy", "posts",
  "postings", "posting", "posted", "listings", "that", "which", "who", "whose", "with", "at", "in", "on", "the", "a", "an", "and", "of", "to", "from", "by",
  "near", "around", "based", "please", "can", "could", "would", "will", "want", "like", "need", "needs", "hiring", "hire", "companies", "company", "work",
  "working", "good", "best", "top", "now", "currently", "open", "available", "paying", "pays", "pay", "salary", "plus", "year", "per", "within", "days",
  "day", "week", "weeks", "month", "months", "for", "is", "are", "be", "it", "its", "this", "these", "those", "or", "where", "take", "takes", "accept",
  "accepts", "accepting", "welcome", "welcomes", "welcoming", "friendly", "support", "supports", "offer", "offers", "offering", "people", "someone",
  "candidates", "applicants", "something", "anything", "also", "only", "just", "more", "than", "over", "under", "about", "into", "via", "&", "+", "-", "/",
  // Never a topic: a negation is read before this, and these words alone say nothing a posting can be checked for.
  "no", "not", "non", "nor", "never", "without", "except", "excluding", "but", "needed", "required", "necessary", "least",
]);

/** Words in a title that mark work outside software, left out when the query asks for an engineer and does not name them. */
const NON_SOFTWARE = [
  "sales", "pre-sales", "presales", "solutions", "solution", "support", "customer", "success", "hardware", "mechanical", "electrical", "civil", "structural",
  "manufacturing", "process", "chemical", "field", "facilities", "construction", "quality", "validation", "verification", "test", "qa", "rf", "analog",
  "asic", "network", "implementation", "technician", "maintenance", "hvac", "controls", "packaging", "silicon", "optical", "photonics", "thermal",
  "propulsion", "aerospace", "avionics", "nuclear", "environmental", "geotechnical", "piping", "instrumentation", "help desk", "desktop", "it support",
  "physical design", "design verification", "reliability engineer, hardware", "legal", "it engineering", "it engineer", "it operations",
  "it systems", "it infrastructure", "gtm", "go-to-market",
];

/** Title words that say a job is past entry level. */
const SENIORISH = [
  "senior", "sr", "sr.", "staff", "principal", "lead", "manager", "director", "head", "vp", "vice president", "architect", "distinguished", "fellow", "chief",
  "ii", "iii", "iv", "v", "mid-level", "mid level", "experienced", "expert", "tech lead", "l3", "l4", "l5", "l6", "l7", "level 2", "level 3", "level 4",
];
const ENTRY_TITLE = [
  "new grad", "new graduate", "graduate", "grad", "entry level", "entry-level", "entry", "junior", "jr", "jr.", "early career", "early-career",
  "university", "campus", "associate", "apprentice", "apprenticeship", "residency", "level 1", "class of 2026", "class of 2027", "2026 start", "2027 start",
];
/** "Software Engineer I", "Developer 1", "Engineer I/II": the first rung. */
const FIRST_RUNG = /(?<![a-z0-9])(?:engineer|developer|swe|scientist|analyst)\s*(?:,\s*)?(?:i|1)(?![a-z0-9])(?!\s*(?:i|ii|iii)\b)/i;
const ENTRY_TEXT = [
  "new grad", "new grads", "new graduate", "new graduates", "recent graduate", "recent graduates", "recent grad", "recent grads", "entry-level", "entry level",
  "early career", "early-career", "early in your career", "university graduate", "university graduates", "graduating", "class of 2025", "class of 2026",
  "class of 2027", "0-2 years", "0 - 2 years", "0–2 years", "0 to 2 years", "1-2 years", "1–2 years", "0-1 years", "0+ years", "no prior experience",
  "no experience required", "no experience needed", "no experience necessary", "no previous experience",
];

/** Titles of people who run, hire for or sell the work. */
const NOT_MAKER_WORDS = [
  "manager", "managers", "director", "head of", "vp", "vice president", "chief", "president", "recruiter", "recruiting",
  "recruitment", "sourcer", "talent", "coordinator", "counsel", "attorney", "marketing", "account executive", "account manager", "sales",
  "business development", "partnerships",
];

const SENIORISH_RE = anyWord(SENIORISH)!;
const NOT_MAKER_RE = anyWord(NOT_MAKER_WORDS)!;
const ENTRY_TITLE_RE = anyWord(ENTRY_TITLE)!;
/** Entry words that hold even next to a senior one ("Senior/Junior Engineer"); "Associate" and "Engineer I" do not ("Senior Associate", "Senior Software Engineer I"). */
const ENTRY_STRONG_RE = anyWord(ENTRY_TITLE.filter((w) => !["associate", "level 1"].includes(w)))!;
const ENTRY_TEXT_RE = anyWord(ENTRY_TEXT)!;
const INTERN_RE = anyWord(["intern", "internship", "co-op", "coop", "summer intern"])!;
const NON_SOFTWARE_RE = anyWord(NON_SOFTWARE)!;

// ---------------------------------------------------------------- places

export interface Place {
  label: string;
  /** Null for the United States, which is matched by its own pattern. */
  pattern: RegExp | null;
  /** The place's names, for the job score (score.ts). */
  alts: string[];
  /** The one country the place named is in ("Vancouver, WA" is the United States), when its words say. */
  country?: string;
  /** The US state the place named is in, as its code ("Portland, OR" is OR). */
  state?: string;
}

const PLACES: readonly { label: string; keys: readonly string[]; alts: readonly string[] }[] = [
  { label: "New York", keys: ["new york city", "new york", "nyc", "manhattan", "brooklyn"], alts: ["new york", "nyc", "ny", "brooklyn", "manhattan", "new york city"] },
  { label: "San Francisco Bay Area", keys: ["san francisco", "sf bay area", "bay area", "silicon valley", "sf"], alts: ["san francisco", "sf", "bay area", "south san francisco", "palo alto", "mountain view", "menlo park", "san mateo", "oakland", "san jose", "sunnyvale", "redwood city", "berkeley"] },
  { label: "Los Angeles", keys: ["los angeles"], alts: ["los angeles", "santa monica", "culver city", "pasadena", "el segundo", "irvine"] },
  { label: "Seattle", keys: ["seattle"], alts: ["seattle", "bellevue", "redmond", "kirkland"] },
  { label: "Austin", keys: ["austin"], alts: ["austin"] },
  { label: "Boston", keys: ["boston"], alts: ["boston", "cambridge", "somerville"] },
  { label: "Chicago", keys: ["chicago"], alts: ["chicago"] },
  { label: "Denver", keys: ["denver", "boulder"], alts: ["denver", "boulder"] },
  { label: "Atlanta", keys: ["atlanta"], alts: ["atlanta"] },
  { label: "Miami", keys: ["miami"], alts: ["miami"] },
  { label: "Dallas", keys: ["dallas"], alts: ["dallas", "plano", "irving", "fort worth"] },
  { label: "Houston", keys: ["houston"], alts: ["houston"] },
  { label: "Washington, DC", keys: ["washington dc", "washington, dc", "washington d.c.", "dc", "d.c."], alts: ["washington, dc", "washington dc", "dc", "d.c.", "arlington", "reston"] },
  { label: "Texas", keys: ["texas"], alts: ["texas", "tx", "austin", "dallas", "houston", "san antonio"] },
  { label: "California", keys: ["california"], alts: ["california", "ca", "san francisco", "los angeles", "san diego", "san jose", "palo alto"] },
  { label: "Toronto", keys: ["toronto"], alts: ["toronto"] },
  { label: "London", keys: ["london"], alts: ["london"] },
  { label: "Berlin", keys: ["berlin"], alts: ["berlin"] },
  { label: "Canada", keys: ["canada"], alts: ["canada", "toronto", "vancouver", "montreal"] },
  { label: "United Kingdom", keys: ["united kingdom", "uk"], alts: ["united kingdom", "uk", "england", "london", "manchester", "edinburgh"] },
  { label: "Nigeria", keys: ["nigeria", "lagos"], alts: ["nigeria", "lagos", "abuja"] },
  { label: "Kenya", keys: ["kenya", "nairobi"], alts: ["kenya", "nairobi"] },
  { label: "Uganda", keys: ["uganda", "kampala"], alts: ["uganda", "kampala"] },
  { label: "Ghana", keys: ["ghana", "accra"], alts: ["ghana", "accra"] },
  { label: "Rwanda", keys: ["rwanda", "kigali"], alts: ["rwanda", "kigali"] },
  { label: "South Africa", keys: ["south africa", "cape town", "johannesburg"], alts: ["south africa", "cape town", "johannesburg"] },
  { label: "India", keys: ["india", "bangalore", "bengaluru"], alts: ["india", "bangalore", "bengaluru", "hyderabad", "pune", "mumbai", "delhi"] },
];
const US_KEYS = ["united states", "the united states", "usa", "the us", "the u.s.", "u.s.", "us only", "us-only", "anywhere in the us"];

/** A place the user named, as a matcher. Unknown places are matched as they are written. */
export function placeFor(text: string): Place {
  const lower = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (US_KEYS.includes(lower) || /^(?:us|usa)$/i.test(lower)) return { label: "United States", pattern: null, alts: ["united states", "usa", "us"] };
  const knownAs = (name: string) => PLACES.find((p) => p.keys.includes(name) || p.alts.includes(name) || p.label.toLowerCase() === name);
  const known = knownAs(lower);
  if (known) return { label: known.label, pattern: anyWord(known.alts), alts: [...known.alts] };
  // "Chicago, IL" or "Lagos, Nigeria": the place before the comma. Job boards write "Chicago" or "Chicago, Illinois".
  // What follows the comma still counts: "Vancouver, WA" is not Vancouver in Canada, "Portland, OR" not Portland, ME.
  const first = lower.split(",")[0]!.trim();
  if (first !== lower && first.length >= 3) {
    const country = countryOf(text)?.label;
    const state = stateIn(text);
    const within = { ...(country ? { country } : {}), ...(state ? { state } : {}) };
    const inside = knownAs(first);
    const insideCountry = inside ? countryOf(inside.label)?.label : undefined;
    if (inside && (!country || !insideCountry || insideCountry === country)) return { label: inside.label, pattern: anyWord(inside.alts), alts: [...inside.alts], ...within };
    return { label: text.trim(), pattern: anyWord([first]), alts: [first], ...within };
  }
  return { label: text.trim(), pattern: anyWord([lower]), alts: [lower] };
}

/** A location that says remote and names nowhere outside the US: "Remote", "Remote - US", "Anywhere". */
export function genericRemote(location: string): boolean {
  const rest = location
    .toLowerCase()
    .replace(/\b(?:remote|anywhere|worldwide|global|distributed|fully|work from home|wfh|united states|usa|u\.s\.a?\.?|us|north america|americas|or|and|in|only|first|friendly|-based)\b/g, " ")
    .replace(/[\s,;:()\-–/|.]+/g, "");
  return rest === "";
}

const STATE_CODES = US_STATES.split("|");
const STATE_NAMES = US_NAMES.split("|");
const STATE_CODE = new RegExp(`,\\s*(${US_STATES})(?![A-Za-z])`, "g");
const STATE_NAME = new RegExp(`(?<![a-z])(${US_NAMES})(?![a-z])`, "gi");
/** The US states a location names, as codes: "Portland, OR" is OR, "Austin, Texas" is TX. */
function statesIn(location: string): Set<string> {
  const states = new Set<string>();
  for (const m of location.matchAll(STATE_CODE)) states.add(m[1]!);
  for (const m of location.matchAll(STATE_NAME)) {
    const i = STATE_NAMES.indexOf(m[1]!.toLowerCase());
    if (i >= 0 && STATE_CODES[i]) states.add(STATE_CODES[i]!);
  }
  return states;
}
/** The one US state a place names, as its code. */
function stateIn(location: string): string | undefined {
  const states = statesIn(location);
  return states.size === 1 ? [...states][0] : undefined;
}

export function placeMatches(place: Place, location: string): boolean {
  if (place.pattern === null) return placesNamed(location).countries.has("United States") || (location.trim() !== "" && genericRemote(location));
  if (!place.pattern.test(location)) return false;
  // A job that names another country or state is not in the place asked for, though a word is the same. The place's
  // own words are set aside first, so "Vancouver" alone is not read as Canada.
  const named = placesNamed(location.replace(new RegExp(place.pattern.source, "gi"), " ")).countries;
  if (place.country && named.size > 0 && !named.has(place.country)) return false;
  const states = place.state ? statesIn(location) : null;
  return !(states && states.size > 0 && !states.has(place.state!));
}

// ------------------------------------------------------- plain-word filters

export interface QueryFilters {
  words: string;
  /** Where the work may be done: ["remote"], or ["hybrid", "on-site"] for "not remote". Absent when any place will do. */
  workPlaces?: WorkPlace[];
  postedWithinDays?: number;
  olderThanDays?: number;
  minPay?: number;
  /** The currency of minPay, when it is not US dollars ("£80k+" is GBP). */
  payCurrency?: string;
  sponsorsVisa?: true;
  /** The query names a US work status (OPT, CPT, F-1, H-1B, O-1). */
  usStatus?: true;
  excludeCitizenOnlyAndNoSponsorship?: true;
  location?: string;
  /** "Anywhere", "worldwide": remote jobs open to any country will do. */
  anywhere?: true;
  /** Words that were read but not used, in plain words, for the search's notes. */
  notes?: string[];
}

const NEWER: readonly (readonly [RegExp, (m: RegExpExecArray) => number])[] = [
  [/\b(?:posted\s+)?(?:in\s+|within\s+|over\s+)?(?:the\s+)?(?:last|past)\s+(\d{1,3})\s+days?\b/i, (m) => Number(m[1])],
  [/\b(?:posted\s+)?within\s+(?:the\s+)?(\d{1,3})\s+days?\b/i, (m) => Number(m[1])],
  [/\b(?:posted\s+)?(?:in\s+)?(?:the\s+)?(?:last|past)\s+(\d{1,2})\s+weeks?\b/i, (m) => 7 * Number(m[1])],
  [/\b(?:posted\s+)?(?:(?:in|within|over)\s+)?(?:the\s+)?(?:last|past)\s+(24|48|72|twenty[\s-]four)\s+hours\b|\b(?:posted\s+)?today\b/i, (m) => (m[1] === "48" ? 2 : m[1] === "72" ? 3 : 1)],
  [/\b(?:posted\s+)?(?:in\s+)?(?:the\s+)?(?:this|last|past)\s+(?:two|2)\s+weeks\b/i, () => 14],
  [/\b(?:posted\s+)?(?:in\s+)?(?:the\s+)?(?:this|last|past)\s+week\b/i, () => 7],
  [/\b(?:posted\s+)?(?:in\s+)?(?:the\s+)?(?:this|last|past)\s+month\b/i, () => 30],
  [/\b(?:posted\s+recently|recently\s+posted|fresh(?:ly posted)?)\b/i, () => 14],
];
const OLDER: readonly (readonly [RegExp, (m: RegExpExecArray) => number])[] = [
  [/\bolder\s+than\s+(\d{1,3})\s+days?\b/i, (m) => Number(m[1])],
  [/\bolder\s+than\s+(\d{1,2})\s+weeks?\b/i, (m) => 7 * Number(m[1])],
  [/\bolder\s+than\s+(\d{1,2})\s+months?\b/i, (m) => 30 * Number(m[1])],
  [/\bolder\s+than\s+(?:a|one)\s+week\b/i, () => 7],
  [/\bolder\s+than\s+(?:a|one)\s+month\b/i, () => 30],
  [/\b(?:posted\s+)?(?:more\s+than|over)\s+(\d{1,3})\s+days?\s+ago\b/i, (m) => Number(m[1])],
];
const FLOOR_WORDS = String.raw`(?:over|above|at\s+least|min(?:imum)?(?:\s+of)?|paying|pays|starting\s+at|more\s+than)`;
const OR_MORE = String.raw`(?:\+|or\s+more|and\s+up|plus)`;
/** A currency written after an amount: "80k GBP", "70.000 €". */
const MARK_AFTER = `(?:\\s?(?:${CURRENCY_MARK}))?`;
/**
 * A pay floor: "$180k+", "over £80k", "€70,000", "at least 90k EUR", "150k+", "at least 60000", "60,000+". The
 * currency is the one written beside the amount; with none, or only "$", it is US dollars.
 */
/**
 * A pay range in a query ("$80k-$110k", "$80k to $110k", "$80,000 to $110,000"): read whole, so the top is never left
 * as a word to search for. Only its bottom is used, as the floor.
 */
const PAY_RANGE_ASKED: readonly RegExp[] = [
  new RegExp(`(?:(?:${CURRENCY_MARK})\\s?){1,2}(\\d{2,3}(?:\\.\\d)?)\\s?k${MARK_AFTER}\\s*(?:-|–|—|to)\\s*(?:(?:${CURRENCY_MARK})\\s?){0,2}(\\d{2,3}(?:\\.\\d)?)\\s?k\\b${MARK_AFTER}`, "i"),
  new RegExp(`(?:(?:${CURRENCY_MARK})\\s?){1,2}(\\d{2,3})[,.]000${MARK_AFTER}\\s*(?:-|–|—|to)\\s*(?:(?:${CURRENCY_MARK})\\s?){0,2}(\\d{2,3})[,.]000\\b${MARK_AFTER}`, "i"),
];

const PAY_FLOOR: readonly RegExp[] = [
  new RegExp(`(?:\\b(?:${FLOOR_WORDS}|from)\\s*)?(?:(?:${CURRENCY_MARK})\\s?){1,2}(\\d{2,3}(?:\\.\\d)?)\\s?k\\b${MARK_AFTER}\\s*${OR_MORE}?`, "i"),
  new RegExp(`(?:\\b(?:${FLOOR_WORDS}|from)\\s*)?(?:(?:${CURRENCY_MARK})\\s?){1,2}(\\d{2,3})[,.]000\\b${MARK_AFTER}\\s*${OR_MORE}?`, "i"),
  new RegExp(`\\b${FLOOR_WORDS}\\s+(\\d{2,3})\\s?k\\b${MARK_AFTER}\\s*\\+?`, "i"),
  new RegExp(`\\b(\\d{2,3})\\s?k\\b${MARK_AFTER}\\s*${OR_MORE}`, "i"),
  // A whole amount with no currency mark counts with a floor word before it or a plus after it.
  new RegExp(`\\b${FLOOR_WORDS}\\s+(\\d{2,3})[,.]?000\\b${MARK_AFTER}\\s*\\+?`, "i"),
  new RegExp(`\\b(\\d{2,3})[,.]?000\\b${MARK_AFTER}\\s*${OR_MORE}`, "i"),
];
/** "Six figures": a hundred thousand a year. */
const SIX_FIGURES = /\b(?:six|6)[\s-]+figures?\b(?:\s+(?:salary|salaries|pay|income))?/i;
/** Pay by the hour ("$25/hr", "20 an hour"). Pay floors are yearly, so it is not used. */
const HOURLY = new RegExp(String.raw`(?:\b${FLOOR_WORDS}\s+)?(?:\$\s?)?\b\d{1,3}(?:\.\d{1,2})?\s*(?:\/\s*|an?\s+|per\s+)(?:hr|hour)s?\b(?:\s*${OR_MORE})?`, "i");
/** "Part time": most boards do not say a job's hours, so it is not used. */
const PART_TIME = /\bpart[\s-]?time\b/i;
const MARK_IN = new RegExp(CURRENCY_MARK, "gi");
/**
 * Words asking for jobs open to someone who needs a visa. "Visa" alone is not one of them: it is also a company
 * ("payments engineer at Visa"), so it counts only next to a word about sponsorship.
 */
const VISA_WORDS =
  /\b(?:visa\s+)?sponsor(?:s|ship|ing|ed)?\b(?:\s+(?:work\s+)?visas?)?|\bwork\s+visas?\b|\bvisas?[\s-]+(?:friendly|sponsorship|support|ok|holders?)\b|\bh-?1-?bs?\b|\bo-?1a?\b|\b(?:stem[\s-]?)?opt\b|\bcpt\b|\bf-?1\b/i;
/** "No citizenship required", "exclude citizen-only and no-sponsorship", "non-citizens": leave out the postings that say no. */
const NO_CITIZEN =
  /\b(?:no|not|without)\s+(?:us\s+|u\.s\.\s+)?citizen(?:ship)?(?:[\s-]+(?:only|required|requirements?))?\b|\bnon[\s-]?citizens?\b|\bexclud(?:e|ing)\s+(?:the\s+)?citizen(?:ship)?[\s-]only\b|\bno[\s-]+(?:visa[\s-]+)?sponsorship(?:[\s-]+(?:jobs|ones|roles|postings))?\b|\bno\s+clearance\b/i;
const US_STATUS = /\b(?:stem[\s-]?)?opt\b|\bcpt\b|\bh-?1-?bs?\b|\bf-?1\b|\bo-?1a?\b/i;
/** "Anywhere", "worldwide", "any country". "Anywhere in the US" is a place, read before this. */
const ANYWHERE = /\b(?:from\s+)?(?:anywhere(?:\s+in\s+the\s+world)?|world[\s-]?wide|globally|any\s+country|all\s+countries)\b/i;
const US_PLACE = /\b(?:in\s+)?(?:the\s+)?(?:united\s+states|usa|u\.s\.(?:a\.)?|us[\s-]only)(?![a-z])|\bin\s+the\s+us\b|\banywhere\s+in\s+the\s+us\b/i;
const all = (pattern: RegExp): RegExp => new RegExp(pattern.source, "gi");

/** The places of work, in the order they are listed. */
export const WORK_PLACES: readonly WorkPlace[] = ["remote", "hybrid", "on-site"];
/** Words for each place of work. "Hybrid cloud" and "hybrid apps" are kinds of work, and "in office administration" is a job. */
const WORK_PLACE_WORDS: Readonly<Record<WorkPlace, string>> = {
  remote: String.raw`(?:fully\s+)?remote(?:ly)?(?:[\s-]+(?:first|friendly|only|ok))?|work(?:ing)?\s+from\s+home|wfh`,
  hybrid: String.raw`hybrid(?![\s-]+(?:cloud|clouds|apps?|applications?|mobile|vehicles?|cars?|electric|systems?|models?|integration|infrastructure)\b)(?:[\s-]+(?:only|ok|friendly|schedule))?`,
  "on-site": String.raw`(?:on[\s-]?site|in[\s-]person|in[\s-]+(?:the[\s-]+)?office(?![\s-]+(?:manager|managers|admin|administrator|administrators|administration|assistant|assistants|clerk|clerks|coordinator|coordinators|support)\b)|office[\s-]based)(?:[\s-]+only)?`,
};
const ANY_WORK_PLACE = WORK_PLACES.map((p) => `(?:${WORK_PLACE_WORDS[p]})`).join("|");
const WORK_PLACE_RE = new Map(WORK_PLACES.map((p) => [p, new RegExp(String.raw`\b(?:${WORK_PLACE_WORDS[p]})\b`, "i")] as const));
/** The places of work some words name. */
const workPlacesIn = (text: string): WorkPlace[] => WORK_PLACES.filter((p) => WORK_PLACE_RE.get(p)!.test(text));
/** Words that turn what follows around: "not remote", "no sales", "non-remote", "anything but sales". */
const NEGATION = String.raw`(?:not|no|non|without|except|excluding|never|anything\s+(?:but|except)|other\s+than|but\s+not)`;
/** A negation, then places of work: "not remote", "no remote or hybrid", "non-remote". */
const NOT_WORK_PLACE = new RegExp(String.raw`\b${NEGATION}[\s-]+(?:(?:a|an|the|be|being)\s+)?(?:${ANY_WORK_PLACE})(?:\s+(?:or|nor)\s+(?:${ANY_WORK_PLACE}))*\b`, "gi");
/** A place of work said plainly. The "or" in "remote or hybrid" goes with it. */
const WORK_PLACE = new RegExp(String.raw`\b(?:${ANY_WORK_PLACE})\b(?:\s+or(?=\s+(?:${ANY_WORK_PLACE})\b))?`, "gi");
/** Some words end with a negation: what comes next is turned around. */
const NEGATED_BEFORE = new RegExp(String.raw`\b${NEGATION}[\s-]*$`, "i");
/** A note for words that were read but not used. */
const notUsed = (said: string, why = "Tukole has no way to leave that out"): string => `I did not use "${said.trim().replace(/\s+/g, " ")}": ${why}.`;

/**
 * Takes the plain-word filters out of a query. What is left is the words to search for. A filter with a negation
 * before it ("not remote", "not in Texas") never becomes the filter: it leaves something out, or is not used and
 * the notes say so.
 */
export function readQuery(text: string): QueryFilters {
  let rest = ` ${text} `;
  const out: QueryFilters = { words: "" };
  const notes: string[] = [];
  /** Takes the first match out of the words. One with a negation just before it goes too, with the negation, and is not used. */
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const m = pattern.exec(rest);
    if (!m) return null;
    const not = NEGATED_BEFORE.exec(rest.slice(0, m.index));
    rest = `${rest.slice(0, not ? not.index : m.index)} ${rest.slice(m.index + m[0].length)}`;
    if (!not) return m;
    notes.push(notUsed(`${not[0]}${m[0]}`));
    return null;
  };
  for (const [pattern, days] of OLDER) {
    const m = take(pattern);
    if (m) {
      out.olderThanDays = days(m);
      break;
    }
  }
  for (const [pattern, days] of NEWER) {
    const m = take(pattern);
    if (m) {
      out.postedWithinDays = days(m);
      break;
    }
  }
  for (const pattern of [...PAY_RANGE_ASKED, ...PAY_FLOOR]) {
    const m = take(pattern);
    if (m) {
      const value = Math.round(Number(m[1]) * 1000);
      // "CAD $120k" names Canadian dollars: a currency other than US dollars beside the amount is the one meant.
      const currency = [...m[0].matchAll(MARK_IN)].map((k) => currencyOf(k[0])).find((c) => c !== null && c !== "USD");
      if (value >= 30_000 && value <= 2_000_000) {
        out.minPay = value;
        if (currency) out.payCurrency = currency;
        // A range: the top is not a filter. Tukole keeps jobs by the least they pay, and says so.
        if (m[2] !== undefined) notes.push(`Read "${m[0].trim()}": I kept jobs whose posted pay reaches ${m[1]}k (some start lower), and did not use ${m[2]}k as a cap.`);
      }
      break;
    }
  }
  if (out.minPay === undefined && take(SIX_FIGURES)) out.minPay = 100_000;
  const hourly = take(HOURLY);
  if (hourly) notes.push(notUsed(hourly[0], "Tukole compares yearly pay only"));
  if (take(PART_TIME)) notes.push(notUsed("part time", 'most job boards do not say a job\'s hours. posting_has ["part-time"] keeps only postings that say it'));
  if (NO_CITIZEN.test(rest)) {
    out.excludeCitizenOnlyAndNoSponsorship = true;
    rest = rest.replace(all(NO_CITIZEN), " ");
  }
  if (US_STATUS.test(rest)) out.usStatus = true;
  if (VISA_WORDS.test(rest)) {
    out.sponsorsVisa = true;
    rest = rest.replace(all(VISA_WORDS), " ");
  }
  // Where the work is done. A negation leaves a place out ("not remote" keeps hybrid and on-site jobs).
  const said = new Set<WorkPlace>();
  const notSaid = new Set<WorkPlace>();
  const negated: string[] = [];
  rest = rest.replace(NOT_WORK_PLACE, (m) => {
    for (const p of workPlacesIn(m)) notSaid.add(p);
    negated.push(m);
    return " ";
  });
  rest = rest.replace(WORK_PLACE, (m) => {
    for (const p of workPlacesIn(m)) said.add(p);
    return " ";
  });
  if (said.size + notSaid.size > 0) {
    let places = WORK_PLACES.filter((p) => (said.size === 0 || said.has(p)) && !notSaid.has(p));
    if (places.length === 0) {
      // "Remote, not remote": the words cancel out, so the places said plainly stand.
      notes.push(notUsed(negated.join(", "), "it leaves out every place of work the search asks for"));
      places = WORK_PLACES.filter((p) => said.has(p));
    }
    if (places.length > 0 && places.length < WORK_PLACES.length) out.workPlaces = places;
  }
  // A place: "in the US", or a known city, state or country. The longest name wins ("new york city" over "new york").
  if (take(US_PLACE)) out.location = "United States";
  else {
    // A city of more than one word inside a place ("Palo Alto", "Mountain View") stands for that place, as placeFor reads it.
    const keys = PLACES.flatMap((p) => [...p.keys, ...p.alts.filter((alt) => alt.includes(" "))].map((key) => [key, p.label] as const)).sort((a, b) => b[0].length - a[0].length);
    for (const [key, label] of keys) {
      // A two-letter code ("sf", "dc", "uk") counts only after "in", so "sf" in a list of words is not taken for a place.
      if (take(new RegExp(`${key.length <= 2 ? "\\bin\\s+" : "(?:\\bin\\s+)?"}${phrase(key)}`, "i"))) {
        out.location = label;
        break;
      }
    }
  }
  if (ANYWHERE.test(rest)) {
    out.anywhere = true;
    rest = rest.replace(all(ANYWHERE), " ");
  }
  out.words = rest.replace(/[,;:!?()"]+/g, " ").replace(/\s+/g, " ").trim();
  if (notes.length > 0) out.notes = notes;
  return out;
}

// ------------------------------------------------------- names in a query

/** Says whether some words are the name of a company on the lists, and gives its name. */
export type CompanyName = (words: string) => { name: string; listed: boolean } | null;

/** A company's name of more than one word, found in a query. */
interface NameFound {
  start: number;
  end: number;
  /** As the query wrote it. */
  written: string;
  name: string;
  listed: boolean;
}

/** Small words that stand lower-case inside a company's name ("Code for America", "State of Nebraska"). */
const NAME_JOINERS = new Set(["for", "of", "the", "and", "&", "de", "del", "la", "y"]);
/** The longest name looked for, in words. */
const MAX_NAME_WORDS = 5;
/** Words that put a place after them: "in Palo Alto". */
const PLACE_BEFORE = /\b(?:in|near|around)\s*$/i;

let placeNames: ReadonlySet<string> | null = null;
/** Whether some words are the name of a place the search knows: a city, a state, a country. */
function isPlaceName(words: string): boolean {
  placeNames ??= new Set(
    [...PLACES.flatMap((p) => [p.label, ...p.keys, ...p.alts]), ...US_CITIES.split("|"), ...US_NAMES.split("|"), ...US_KEYS].map((n) => n.toLowerCase()),
  );
  return placeNames.has(words.toLowerCase().replace(/\s+/g, " ").trim());
}

/**
 * Whether a name only a board goes by is meant as a company where the query says it. A city's name, a name after
 * "in" or "near", one that is itself words for the job ("Machine Learning"), holds a role or a level ("Senior
 * Software"), a word that means nothing for a search, or a filter ("Remote Jobs") is the query's own words instead.
 */
function boardNameMeant(written: string, before: string): boolean {
  if (PLACE_BEFORE.test(before) || vocabulary().has(written.toLowerCase())) return false;
  const words = written.toLowerCase().split(/\s+/);
  if (words.some((w) => !NAME_JOINERS.has(w) && (STOP.has(w) || ["role", "level"].includes(vocabulary().get(w)?.kind ?? "")))) return false;
  return readQuery(written).words === written.replace(/\s+/g, " ").trim();
}

/**
 * Company names of two words or more in a query ("Palo Alto Networks", "Mercado Libre", "The New York Times"), the
 * longest first. A name on the list of candidate companies counts however it is written ("jobs at mercado libre"); a
 * name only a board goes by counts only with capitals, as a name is written. They are read before the plain-word
 * filters, so the place inside a name ("New York", "London") is not taken for where the job is. A place's own name
 * ("Palo Alto"), or a name after "in" or "near", is never one.
 */
function longNames(query: string, companyName: CompanyName): NameFound[] {
  const words = [...query.matchAll(/[\p{L}\p{N}][\p{L}\p{N}&.'’+-]*/gu)];
  const capital = (word: string): boolean => /^[\p{Lu}\p{N}]/u.test(word);
  const found: NameFound[] = [];
  for (let i = 0; i < words.length; i++) {
    for (let n = Math.min(MAX_NAME_WORDS, words.length - i); n >= 2; n--) {
      const run = words.slice(i, i + n);
      const last = run[n - 1]!;
      // One name: words side by side. Written as a name: the first and last with capitals, any between with
      // capitals or a joining word.
      const together = run.every((w, k) => k === 0 || /^[ \t]+$/.test(query.slice(run[k - 1]!.index + run[k - 1]![0].length, w.index)));
      if (!together) continue;
      const asName = capital(run[0]![0]) && capital(last[0]) && run.every((w) => capital(w[0]) || NAME_JOINERS.has(w[0].toLowerCase()));
      const start = run[0]!.index;
      const end = last.index + last[0].length;
      const written = query.slice(start, end);
      const before = query.slice(0, start);
      if (isPlaceName(written)) continue;
      const company = companyName(written);
      if (!company) continue;
      if (company.listed ? !asName && PLACE_BEFORE.test(before) : !asName || !boardNameMeant(written, before)) continue;
      found.push({ start, end, written, ...company });
      i += n - 1;
      break;
    }
  }
  return found;
}

// ---------------------------------------------------------------- the plan

export interface Term {
  label: string;
  /** For the title. */
  title: RegExp;
  /** For the posting's text, the company's name and its tags. */
  text: RegExp;
  tags: readonly string[];
  alts: readonly string[];
  /** The label as one phrase ("staff accountant"): a title that says it exactly ranks a little higher. */
  named: RegExp | null;
}

export interface Plan {
  roles: Term[];
  fields: Term[];
  domains: Term[];
  topics: Term[];
  /** "Swahili or African languages": any topic will do. Otherwise every topic must be there. */
  topicsAny: boolean;
  level: Level | null;
  levelTerm: RegExp | null;
  /** Leave out non-software titles: the query asks for an engineer and names none of them. */
  softwareOnly: boolean;
  /** Leave out managers', recruiters' and sellers' titles ("Engineering Manager", "Sourcer, Engineering"): the query asks for a maker and names none of them. */
  makersOnly: boolean;
  titleHas: RegExp | null;
  titleLacks: RegExp | null;
  /** Only these companies. */
  companies: string[];
  /** Names in the query that a board on the list goes by: their boards are read first, but other companies are not left out. */
  companyHints: string[];
  /** Phrases the posting must have one of, and must have none of (filters.ts: a star stands for a few words). */
  postingHas: string[];
  postingLacks: string[];
  place: Place | null;
  /** Where the work may be done. Empty when any place will do. */
  workPlaces: WorkPlace[];
  /** Remote jobs are asked for, alone or with another place of work. */
  remote: boolean;
  /**
   * A remote job must be open to people in this country: it names the country or a region it is part of, or names
   * nowhere. From the place asked for or, when none was, the place the user lives. Null when any will do.
   */
  openTo: Country | null;
  /** openTo is where the user lives (their facts file), not a place they asked for. */
  openToFromHome: boolean;
  /** "Remote, anywhere": remote jobs in any country will do, wherever the user lives. */
  anywhere: boolean;
  /** With no place asked for: jobs in this country, or remote and open to people there. Null when any place will do. */
  inCountry: Country | null;
  postedWithinDays: number | null;
  olderThanDays: number | null;
  /** The user asked for PhD or doctorate roles, so those titles are kept. */
  wantsDoctorate: boolean;
  minPay: number | null;
  /** The currency of minPay, as a code ("USD", "GBP"). Pay stated in any other currency is not compared with it. */
  payCurrency: string;
  sponsorsVisa: boolean;
  welcomesOptCpt: boolean;
  excludeBlocked: boolean;
  /** Words for the web search. */
  searchWords: string;
  /** The role and topic words alone, for the listing feeds' own search. */
  coreWords: string;
  /** The same without the names of companies asked for: what a board that is searched rather than read in full (Workday) is asked for. */
  boardWords: string;
  /** The query's own words, to look for in company names and board tokens. */
  nameWords: string[];
  /** Words the companies of an asked-for field or domain often have in their names ("pay", "ai"). Read before the wide reading. */
  nameHints: string[];
  /** The place was not asked for, but a US work status was (OPT, CPT, H-1B): jobs outside the US cannot help. */
  placeImplied: boolean;
  /** Domain tags to prefer when picking boards. */
  tags: string[];
  limit: number;
  deadlineMs: number;
  /** How words in the query were used, or that they were not, in plain words for the search's notes. */
  notes: string[];
}

export const ENTRY = { seniorish: SENIORISH_RE, title: ENTRY_TITLE_RE, strong: ENTRY_STRONG_RE, firstRung: FIRST_RUNG, text: ENTRY_TEXT_RE, intern: INTERN_RE };
export const NOT_SOFTWARE = NON_SOFTWARE_RE;
export const NOT_MAKER = NOT_MAKER_RE;

function term(label: string, alts: readonly string[], tags: readonly string[] = []): Term {
  const pattern = anyWord(alts) ?? anyWord([label])!;
  return { label, title: pattern, text: pattern, tags, alts, named: anyWord([label]) };
}

/**
 * The term for a vocabulary entry. An entry from data/titles.json may say its title with groups of words and rule
 * words out; a word it rules out comes back in when the request says it ("nurse recruiter"). A posting's text is
 * read for the words alone, never ruled out by them.
 */
function termFor(entry: Entry, said: string, tags: readonly string[] = [], ruleOut = true): Term {
  if ((entry.all ?? []).length === 0 && (entry.not ?? []).length === 0) return term(entry.label, entry.alts, tags);
  const not = ruleOut ? (entry.not ?? []).filter((w) => !anyWord([w])?.test(said)) : [];
  const text = titlePattern(entry.alts, entry.all) ?? anyWord([entry.label])!;
  return { label: entry.label, title: titlePattern(entry.alts, entry.all, not) ?? text, text, tags, alts: entry.alts, named: anyWord([entry.label]) };
}

/** A word on its own: whole word, with or without a plural "s". */
function wordTerm(word: string): Term {
  const stem = word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  const alts = stem === word ? [word, `${word}s`] : [stem, word];
  return term(word, /^[a-z]{3,}$/.test(stem) ? alts : [word]);
}

const clampInt = (value: number | undefined, min: number, max: number): number | null =>
  value === undefined || !Number.isFinite(value) ? null : Math.min(max, Math.max(min, Math.round(value)));

/** Negations, as words of a query: "not senior", "no sales", "anything but sales". */
const NEGATION_WORDS: readonly (readonly string[])[] = [
  ["anything", "but"], ["anything", "except"], ["other", "than"], ["but", "not"], ["not"], ["no"], ["non"], ["without"], ["except"], ["excluding"], ["never"],
];
/** How many words the negation at i has, or 0. */
function negationAt(tokens: readonly string[], i: number): number {
  for (const words of NEGATION_WORDS) if (words.every((w, k) => tokens[i + k]?.toLowerCase() === w)) return words.length;
  return 0;
}
/** Words that carry a negation on to the next word: "no nights or weekends". */
const JOINS = new Set(["or", "nor", "and"]);
/** Before a left-out word: a title that turns the word around itself ("Monday-Friday | No Nights") does not say it. */
const NOT_TURNED = String.raw`(?<!\b(?:no|not|non)[\s-]+)`;

/**
 * Turns a request into a plan. `companyName` says whether a capitalised word, or a run of them ("Palo Alto
 * Networks"), in the query is the name of a company on the lists, and returns its name; such words ask for that
 * company rather than a topic.
 */
export function makePlan(request: LiveRequest, companyName: CompanyName = () => null): { plan: Plan; understood: Understood } {
  const query = request.query ?? "";
  const names = longNames(query, companyName);
  // The names are taken out before the filters are read: "London" in "Transport for London" is not a place asked for.
  const filters = readQuery(names.reduceRight((rest, n) => `${rest.slice(0, n.start)} ${rest.slice(n.end)}`, query));
  const tokens = filters.words
    .split(/\s+/)
    .map((t) => t.replace(/^[^\w+#.]+|[^\w+#]+$/g, ""))
    .filter(Boolean)
    // "Non-sales" is a negation when the reader knows the word after it. "Non-profit" stays a word.
    .flatMap((t) => {
      const m = /^non-(.+)$/i.exec(t);
      return m && vocabulary().has(m[1]!.toLowerCase()) ? ["non", m[1]!] : [t];
    });

  const roleEntries = new Map<string, Entry>();
  const fieldEntries = new Map<string, Entry>();
  const domains = new Map<string, Term>();
  const topics = new Map<string, Term>();
  const companies: string[] = [...(request.companies ?? []).map((c) => c.trim()).filter(Boolean)];
  const companyHints: string[] = [];
  const tagHints: string[] = [];
  let level: Level | null = null;
  let levelLabel: string | null = null;
  let levelAlts: readonly string[] = [];
  const nameWords: string[] = [];
  const nameHints: string[] = [];
  const searchWords: string[] = [];
  const companyWords: string[] = [];
  const titleHas = (request.titleHas ?? []).map((w) => w.trim()).filter(Boolean);
  const notes: string[] = [...(filters.notes ?? [])];
  // Words a negation turns around ("not senior", "no sales", "no nights"): titles that say them are left out. They
  // are never asked for. leftOut holds them as written; lacking holds the words a title must not say.
  const leftOut: string[] = [];
  const lacking: string[] = [];
  const negated = new Set<number>();
  /** The vocabulary entry the words at i begin with, the longest first. */
  const entryAt = (i: number): { entry: Entry; n: number } | null => {
    for (let n = Math.min(4, tokens.length - i); n >= 1; n--) {
      const entry = vocabulary().get(tokens.slice(i, i + n).join(" ").toLowerCase());
      if (entry) return { entry, n };
    }
    return null;
  };
  /** Reads the words a negation of n words at i turns around. Returns where the words after them start. */
  const negate = (i: number, n: number): number => {
    const lead = tokens.slice(i, i + n).join(" ");
    let j = i + n;
    for (;;) {
      // Small words between: "not a manager", "not in sales".
      for (let k = 0; k < 3 && j < tokens.length && STOP.has(tokens[j]!.toLowerCase()) && !JOINS.has(tokens[j]!.toLowerCase()) && negationAt(tokens, j) === 0; k++) j++;
      if (j >= tokens.length || negationAt(tokens, j) > 0) break;
      const known = entryAt(j);
      if (known) {
        const written = tokens.slice(j, j + known.n).join(" ");
        // A word that says nothing a title can be checked for ("not contract", "non-technical") is not used.
        if (known.entry.kind === "generic") notes.push(notUsed(`${lead} ${written}`));
        else {
          leftOut.push(written);
          lacking.push(...(known.entry.alts.length > 0 ? known.entry.alts : [written.toLowerCase()]));
        }
        j += known.n;
      } else {
        // Words the reader does not know ("no nights", "not night shift"): up to three, left out of titles as written.
        const run: string[] = [];
        while (run.length < 3 && j < tokens.length && !STOP.has(tokens[j]!.toLowerCase()) && negationAt(tokens, j) === 0 && !entryAt(j) && !/^\d+$/.test(tokens[j]!)) {
          run.push(tokens[j]!);
          j++;
        }
        if (run.length === 0) break;
        const written = run.join(" ");
        const lower = written.toLowerCase();
        leftOut.push(written);
        lacking.push(...(run.length === 1 ? wordTerm(lower).alts : [lower, `${lower}s`]));
        notes.push(`Read "${lead} ${written}" as: leave out job titles that say "${written}". A posting may still say it.`);
      }
      // "No nights or weekends": the negation goes on to the next words.
      if (j + 1 < tokens.length && JOINS.has(tokens[j]!.toLowerCase()) && negationAt(tokens, j + 1) === 0) {
        j++;
        continue;
      }
      break;
    }
    for (let k = i; k < j; k++) negated.add(k);
    return j;
  };
  for (const found of names) {
    (found.listed ? companies : companyHints).push(found.name);
    searchWords.push(found.written);
    companyWords.push(found.written);
  }

  for (let i = 0; i < tokens.length; ) {
    const known = entryAt(i);
    if (known) {
      const { entry, n } = known;
      const key = tokens.slice(i, i + n).join(" ").toLowerCase();
      searchWords.push(tokens.slice(i, i + n).join(" "));
      nameHints.push(...(entry.names ?? []));
      if (entry.kind === "role") {
        // A role's tags, like a topic's, only say which companies to read first.
        roleEntries.set(entry.label, entry);
        tagHints.push(...(entry.tags ?? []));
      } else if (entry.kind === "field") fieldEntries.set(entry.label, entry);
      else if (entry.kind === "domain") {
        domains.set(entry.label, term(entry.label, entry.alts, entry.tags));
        nameWords.push(key);
      } else if (entry.kind === "topic") {
        // A topic's tags only say which companies to read first; the posting must still say the topic.
        topics.set(entry.label, term(entry.label, entry.alts));
        tagHints.push(...(entry.tags ?? []));
        if (!entry.names) nameWords.push(key);
      } else if (entry.kind === "level" && entry.level) {
        level = entry.level;
        levelLabel = entry.label;
        levelAlts = entry.alts;
      }
      i += n;
      continue;
    }
    // A negation: the words after it are left out, never asked for.
    const not = negationAt(tokens, i);
    if (not > 0) {
      i = negate(i, not);
      continue;
    }
    const raw = tokens[i]!;
    const word = raw.toLowerCase();
    i++;
    if (STOP.has(word) || word.length < 2 || /^\d+$/.test(word)) continue;
    // A capitalised word that names a company on the list of candidate companies asks for that company. One that
    // only a board's name says ("Python", "Rust") might be a skill: its boards are read first, and it stays a topic.
    const company = /^[A-Z0-9]/.test(raw) ? companyName(raw) : null;
    if (company?.listed) {
      companies.push(company.name);
      searchWords.push(raw);
      companyWords.push(raw);
      continue;
    }
    if (company) companyHints.push(company.name);
    searchWords.push(raw);
    nameWords.push(word);
    topics.set(word, wordTerm(word));
  }

  // What the request says in its own words: a word a title entry rules out comes back in when it is said here. Words
  // a negation turned around are not said ("engineer, not manager").
  const said = [...tokens.filter((_, k) => !negated.has(k)), ...titleHas].join(" ");
  const hasOr = tokens.some((t, k) => t.toLowerCase() === "or" && !negated.has(k));
  // A field's ruled-out words keep "finance jobs" to finance titles; when a role is named ("finance engineer"), the
  // role says what the job is and the field only narrows it.
  const roles = new Map([...roleEntries].map(([label, entry]) => [label, termFor(entry, said)]));
  const fields = new Map([...fieldEntries].map(([label, entry]) => [label, termFor(entry, said, entry.tags, roleEntries.size === 0)]));

  // OPT, CPT, F-1 and H-1B are US work statuses: a request that names one wants US jobs, or remote jobs open to the US.
  const placeImplied = !(request.location?.trim() || filters.location) && Boolean(filters.usStatus || (request.welcomesOptCpt && !request.location));
  const location = request.location?.trim() || filters.location || (placeImplied ? "United States" : null);
  // Where the work is done: work_place, then remote, then the query's words. remote: false is no remote filter.
  const workPlaces: WorkPlace[] = request.workPlace && WORK_PLACES.includes(request.workPlace)
    ? [request.workPlace]
    : request.remote === true
      ? ["remote"]
      : (filters.workPlaces ?? []).filter((p) => !(request.remote === false && p === "remote"));
  const remote = workPlaces.includes("remote");
  if (workPlaces.includes("hybrid") && !workPlaces.includes("on-site")) {
    notes.push("Hybrid jobs are kept only when their place, title or posting says hybrid. Many boards do not say it, so fewer jobs may come back.");
  }
  if (workPlaces.length === 1 && workPlaces[0] === "on-site") {
    notes.push("On-site: jobs marked remote, or whose place or title says remote or hybrid, are left out. Many boards do not say when a job is hybrid, so check the posting.");
  }
  const postedWithinDays = clampInt(request.postedWithinDays ?? filters.postedWithinDays, 1, 3650);
  const olderThanDays = clampInt(request.olderThanDays ?? filters.olderThanDays, 1, 3650);
  const minPay = clampInt(request.minPay ?? filters.minPay, 1, 10_000_000);
  // min_pay given as a number is in US dollars; a floor written in the query is in the currency written beside it.
  const payCurrency = request.minPay === undefined ? (filters.payCurrency ?? "USD") : "USD";
  const sponsorsVisa = request.sponsorsVisa ?? filters.sponsorsVisa ?? false;
  const welcomesOptCpt = request.welcomesOptCpt ?? false;
  const excludeBlocked = request.excludeCitizenOnlyAndNoSponsorship ?? filters.excludeCitizenOnlyAndNoSponsorship ?? false;
  const titleLacks = (request.titleLacks ?? []).map((w) => w.trim()).filter(Boolean);
  const lacks = [...words(titleLacks).map(phrase), ...words(lacking).map((w) => `${NOT_TURNED}${phrase(w)}`)];
  const limit = clampInt(request.limit, 1, MAX_LIMIT) ?? DEFAULT_LIMIT;
  const deadlineMs = clampInt(request.deadlineMs, MIN_DEADLINE_MS, MAX_DEADLINE_MS) ?? DEFAULT_DEADLINE_MS;
  const tags = [...new Set([...[...domains.values(), ...fields.values()].flatMap((t) => t.tags), ...tagHints])];
  const postingHas = cleanPhrases(request.postingHas ?? []);
  const postingLacks = cleanPhrases(request.postingLacks ?? []);
  const engineer = roles.has("engineer");
  const softwareOnly = engineer && !NON_SOFTWARE_RE.test(said);
  const makerRoles = ["engineer", "scientist", "researcher", "designer", "analyst", "architect"];
  const makersOnly = [...roles.keys()].some((r) => makerRoles.includes(r)) && !roles.has("manager") && !roles.has("product manager") &&
    !NOT_MAKER_RE.test(said);
  // A remote job must be open to people in the country of the place asked for or, when none was, of the place the
  // user lives. "Anywhere" lifts it.
  const anywhere = remote && Boolean(filters.anywhere);
  const askedCountry = location ? countryOf(location) : null;
  const homeCountry = !location && request.home?.trim() ? countryOf(request.home) : null;
  const openTo = remote && !anywhere ? (askedCountry ?? homeCountry) : null;
  // With no place asked for, jobs are kept to the country the user lives in, the United States when their facts file
  // names none: a job counts when its place names that country or a region it is in, names no place at all, or it is
  // remote and open to people there. A company based there with offices abroad still counts for its jobs there.
  // "Anywhere" in the words, or a place named, lifts it.
  const inCountry = !location && !filters.anywhere ? (homeCountry ?? countryOf("United States")) : null;
  const searchText = [
    ...searchWords,
    ...titleHas.filter((w) => !searchWords.some((s) => s.toLowerCase() === w.toLowerCase())),
    // The place of work, when one word says it: "remote" (or remote with hybrid), "hybrid".
    ...(remote && !workPlaces.includes("on-site") ? ["remote"] : workPlaces.length === 1 && workPlaces[0] === "hybrid" ? ["hybrid"] : []),
    ...(location ? [location] : []),
    ...(sponsorsVisa || welcomesOptCpt ? ["visa sponsorship"] : []),
  ].join(" ");

  const plan: Plan = {
    roles: [...roles.values()],
    fields: [...fields.values()],
    domains: [...domains.values()],
    topics: [...topics.values()],
    topicsAny: hasOr,
    level,
    levelTerm: levelAlts.length > 0 ? anyWord(levelAlts) : null,
    softwareOnly,
    makersOnly,
    titleHas: anyWord(titleHas),
    titleLacks: lacks.length > 0 ? new RegExp(lacks.join("|"), "i") : null,
    companies: [...new Set(companies)],
    companyHints: [...new Set(companyHints)],
    postingHas,
    postingLacks,
    place: location ? placeFor(location) : null,
    workPlaces,
    remote,
    openTo,
    openToFromHome: openTo !== null && askedCountry === null,
    anywhere,
    inCountry,
    postedWithinDays,
    olderThanDays,
    wantsDoctorate: /\b(?:ph\.?\s*d\.?|doctorate|doctoral)\b/i.test(`${request.query ?? ""} ${(request.titleHas ?? []).join(" ")}`),
    minPay,
    payCurrency,
    sponsorsVisa,
    welcomesOptCpt,
    excludeBlocked,
    searchWords: searchText,
    coreWords: [...searchWords, ...titleHas].join(" "),
    boardWords: [...searchWords.filter((w) => !companyWords.includes(w)), ...titleHas].join(" "),
    nameWords: [...new Set(nameWords)],
    nameHints: [...new Set(nameHints)].filter((w) => !nameWords.includes(w)),
    placeImplied,
    tags,
    limit,
    deadlineMs,
    notes,
  };
  const understood: Understood = {
    words: filters.words,
    roles: plan.roles.map((t) => t.label),
    fields: plan.fields.map((t) => t.label),
    domains: plan.domains.map((t) => t.label),
    topics: plan.topics.map((t) => t.label),
    topicsAny: plan.topicsAny,
    level: levelLabel,
    companies: plan.companies,
    companyHints: plan.companyHints,
    titleHas,
    titleLacks: [...new Set([...titleLacks, ...leftOut])],
    location: plan.place?.label ?? null,
    remote: workPlaces.length === 1 && remote,
    ...(workPlaces.length > 0 ? { workPlace: workPlaces.join(" or ") } : {}),
    remoteOpenTo: openTo?.label ?? null,
    keptTo: inCountry?.label ?? null,
    postedWithinDays,
    olderThanDays,
    minPay,
    payCurrency: minPay === null ? null : payCurrency,
    sponsorsVisa,
    welcomesOptCpt,
    excludeCitizenOnlyAndNoSponsorship: excludeBlocked,
    postingHas,
    postingLacks,
    limit,
    deadlineMs,
  };
  return { plan, understood };
}
