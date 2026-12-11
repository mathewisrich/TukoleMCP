import { cleanPhrases } from "../filters.ts";
import type { LiveRequest, Understood } from "./types.ts";
import { escapeRegExp } from "../../strings.ts";

/**
 * Reads a live search request: the plain-word filters in its query ("remote",
 * "posted this week", "$180k+", "sponsors OPT", "in New York"), and the words
 * left over, sorted into roles (title must say it), fields (title should say
 * it), domains (the company or posting is about it), levels and topics.
 *
 * Everything here is fixed patterns over the user's own words; nothing is
 * sent to a model. Every word becomes an escaped pattern, so no input can turn
 * into a slow or harmful one.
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

// ------------------------------------------------------------ vocabulary

export type Level = "entry" | "senior" | "staff" | "principal" | "lead" | "intern";
type Kind = "role" | "level" | "field" | "domain" | "topic" | "generic";

interface Entry {
  kind: Kind;
  label: string;
  alts: readonly string[];
  /** Company tags (data/companies.json) that count as this domain, or whose companies are worth reading first for it. */
  tags?: readonly string[];
  /** Words to look for in the names of boards, to find companies about this. */
  names?: readonly string[];
  level?: Level;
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
const AFRICAN_LANGUAGES = [
  "african languages", "african language", "luganda", "swahili", "kiswahili", "yoruba", "igbo", "hausa", "amharic", "zulu", "isizulu", "xhosa",
  "kinyarwanda", "wolof", "twi", "akan", "somali", "oromo", "tigrinya", "shona", "lingala", "low-resource languages", "low-resource language",
  "low resource languages", "masakhane",
];

/** Words and phrases, each with what it means for a search. Data: a new word is one line. */
const VOCAB: ReadonlyMap<string, Entry> = (() => {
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
    "entry level", "entry-level", "entry", "junior", "jr", "early career", "early-career", "university grad", "campus", "fresh graduate"],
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
  // Domains: what the company does; its tags, its name or its posting say it.
  add(["fintech", "fin tech", "financial technology", "finance", "financial", "financial services", "banking", "bank", "neobank", "lending"],
    { kind: "domain", label: "fintech", tags: ["fintech", "payments"], names: ["fintech", "pay", "payments", "bank", "money", "finance", "financial", "credit", "lending", "wealth"], alts: ["fintech", "financial technology", "financial services", "payments", "banking", "bank", "lending", "neobank", "credit card", "money movement", "brokerage", "wealth management", "financial infrastructure", "insurtech", "trading", "treasury", "remittance", "remittances", "stablecoin", "stablecoins"] });
  add(["payments", "payment", "billing"], { kind: "domain", label: "payments", tags: ["payments"], names: ["pay", "payments", "payment"], alts: ["payments", "payment", "payment processing", "money movement", "card issuing", "checkout", "merchant", "merchants", "payouts", "acquiring", "remittance", "remittances", "billing", "ledger"] });
  add(["crypto", "cryptocurrency", "web3", "blockchain", "defi"], { kind: "domain", label: "crypto", names: ["crypto", "chain", "coin", "protocol", "labs"], alts: ["crypto", "cryptocurrency", "blockchain", "web3", "defi", "stablecoin", "stablecoins", "bitcoin", "ethereum", "onchain", "on-chain"] });
  add(["health", "healthcare", "healthtech", "medical", "clinical", "biotech"], { kind: "domain", label: "health", names: ["health", "medical", "bio", "therapeutics", "clinic"], alts: ["healthcare", "health", "healthtech", "clinical", "medical", "patients", "biotech", "life sciences"] });
  add(["climate", "cleantech", "energy", "sustainability"], { kind: "domain", label: "climate", names: ["climate", "energy", "solar", "carbon"], alts: ["climate", "carbon", "cleantech", "renewable", "renewables", "energy", "sustainability", "decarbonization"] });
  add(["edtech", "education"], { kind: "domain", label: "education", names: ["learn", "learning", "education", "school"], alts: ["education", "edtech", "students", "teachers", "learning platform"] });
  add(["africa", "african", "pan-african"], { kind: "domain", label: "Africa", tags: ["africa"], names: ["africa", "african"], alts: ["africa", "african", "pan-african", "nigeria", "kenya", "uganda", "ghana", "rwanda", "tanzania", "south africa", "ethiopia", "senegal", "egypt", "lagos", "nairobi", "kampala", "accra", "kigali", ...AFRICAN_LANGUAGES] });
  add(["devtools", "developer tools", "developer platform"], { kind: "domain", label: "developer tools", tags: ["devtools"], names: ["dev", "code", "cloud", "data"], alts: ["developer tools", "devtools", "developer platform", "developer experience", "sdk", "sdks", "open source", "open-source"] });
  // Topics with known neighbours. Any other word is a topic of its own.
  add(["african languages", "african language", "low-resource languages", "low resource languages"],
    { kind: "topic", label: "African languages", tags: ["africa"], names: ["africa", "african", "lelapa", "instadeep", "masakhane", "lanfrica"], alts: AFRICAN_LANGUAGES });
  add(["swahili", "kiswahili"], { kind: "topic", label: "Swahili", tags: ["africa"], names: ["swahili", "kenya", "tanzania"], alts: ["swahili", "kiswahili"] });
  add(["go", "golang"], { kind: "topic", label: "Go", alts: ["golang", "go"] });
  add(["c++", "cpp"], { kind: "topic", label: "C++", alts: ["c++"] });
  add(["typescript", "ts"], { kind: "topic", label: "TypeScript", alts: ["typescript"] });
  // Words that say nothing a posting can be checked for. They still go to the web search.
  add(["software", "tech", "technology", "technical", "startup", "startups", "early stage", "early-stage", "team", "teams", "hybrid", "onsite", "on-site",
    "in-person", "full time", "full-time", "fulltime", "permanent", "contract", "us-based", "u.s.-based"], { kind: "generic", label: "", alts: [] });
  return map;
})();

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
}

const US_STATES =
  "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC";
const US_NAMES =
  "alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming";
const US_CITIES =
  "san francisco|bay area|los angeles|seattle|austin|boston|chicago|denver|atlanta|miami|dallas|houston|nyc|brooklyn|palo alto|mountain view|menlo park|san jose|san diego|philadelphia|pittsburgh|portland|salt lake city|raleigh|minneapolis|nashville|phoenix|detroit|columbus";
/** A place in the United States: the country, a state, a state's code after a comma, or a large city. */
export const IN_US = new RegExp(
  `(?<![a-z0-9])(?:united states|usa|u\\.s\\.a?\\.?|us|america|north america|${US_NAMES}|${US_CITIES})(?![a-z0-9])|,\\s*(?:${US_STATES})(?![a-z])|^(?:${US_STATES})$`,
  "i",
);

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
  const known = PLACES.find((p) => p.keys.includes(lower) || p.alts.includes(lower) || p.label.toLowerCase() === lower);
  if (known) return { label: known.label, pattern: anyWord(known.alts), alts: [...known.alts] };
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

export function placeMatches(place: Place, location: string): boolean {
  if (place.pattern === null) return IN_US.test(location) || genericRemote(location);
  return place.pattern.test(location);
}

// ------------------------------------------------------- plain-word filters

export interface QueryFilters {
  words: string;
  remote?: true;
  postedWithinDays?: number;
  olderThanDays?: number;
  minPay?: number;
  sponsorsVisa?: true;
  /** The query names a US work status (OPT, CPT, F-1, H-1B, O-1). */
  usStatus?: true;
  excludeCitizenOnlyAndNoSponsorship?: true;
  location?: string;
}

const NEWER: readonly (readonly [RegExp, (m: RegExpExecArray) => number])[] = [
  [/\b(?:posted\s+)?(?:in\s+|within\s+|over\s+)?(?:the\s+)?(?:last|past)\s+(\d{1,3})\s+days?\b/i, (m) => Number(m[1])],
  [/\b(?:posted\s+)?within\s+(?:the\s+)?(\d{1,3})\s+days?\b/i, (m) => Number(m[1])],
  [/\b(?:posted\s+)?(?:in\s+)?(?:the\s+)?(?:last|past)\s+(\d{1,2})\s+weeks?\b/i, (m) => 7 * Number(m[1])],
  [/\b(?:posted\s+)?(?:in\s+)?(?:the\s+)?(?:last|past)\s+(?:24|twenty[\s-]four)\s+hours\b|\b(?:posted\s+)?today\b/i, () => 1],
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
const PAY_FLOOR: readonly RegExp[] = [
  /(?:\b(?:over|above|at\s+least|min(?:imum)?(?:\s+of)?|from|paying|pays|starting\s+at|more\s+than)\s*)?\$\s?(\d{2,3}(?:\.\d)?)\s?k\b\s*(?:\+|or\s+more|and\s+up|plus)?/i,
  /(?:\b(?:over|above|at\s+least|min(?:imum)?(?:\s+of)?|from|paying|pays|starting\s+at|more\s+than)\s*)?\$\s?(\d{2,3}),000\b\s*(?:\+|or\s+more|and\s+up|plus)?/i,
  /\b(?:over|above|at\s+least|min(?:imum)?(?:\s+of)?|paying|pays|starting\s+at|more\s+than)\s+(\d{2,3})\s?k\b\s*\+?/i,
  /\b(\d{2,3})\s?k\s*(?:\+|or\s+more|and\s+up|plus)/i,
];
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
const REMOTE = /\b(?:fully\s+)?remote(?:ly)?(?:[\s-]+(?:first|friendly|only|ok))?\b|\bwork\s+from\s+home\b|\bwfh\b/i;
const all = (pattern: RegExp): RegExp => new RegExp(pattern.source, "gi");

/** Takes the plain-word filters out of a query. What is left is the words to search for. */
export function readQuery(text: string): QueryFilters {
  let rest = ` ${text} `;
  const out: QueryFilters = { words: "" };
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const m = pattern.exec(rest);
    if (m) rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`;
    return m;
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
  for (const pattern of PAY_FLOOR) {
    const m = take(pattern);
    if (m) {
      const value = Math.round(Number(m[1]) * 1000);
      if (value >= 30_000 && value <= 2_000_000) out.minPay = value;
      break;
    }
  }
  if (NO_CITIZEN.test(rest)) {
    out.excludeCitizenOnlyAndNoSponsorship = true;
    rest = rest.replace(all(NO_CITIZEN), " ");
  }
  if (US_STATUS.test(rest)) out.usStatus = true;
  if (VISA_WORDS.test(rest)) {
    out.sponsorsVisa = true;
    rest = rest.replace(all(VISA_WORDS), " ");
  }
  if (REMOTE.test(rest)) {
    out.remote = true;
    rest = rest.replace(all(REMOTE), " ");
  }
  // A place: "in the US", or a known city, state or country. The longest name wins ("new york city" over "new york").
  const us = /\b(?:in\s+)?(?:the\s+)?(?:united\s+states|usa|u\.s\.(?:a\.)?|us[\s-]only)(?![a-z])|\bin\s+the\s+us\b|\banywhere\s+in\s+the\s+us\b/i.exec(rest);
  if (us) {
    out.location = "United States";
    rest = `${rest.slice(0, us.index)} ${rest.slice(us.index + us[0].length)}`;
  } else {
    const keys = PLACES.flatMap((p) => p.keys.map((key) => [key, p.label] as const)).sort((a, b) => b[0].length - a[0].length);
    for (const [key, label] of keys) {
      // A two-letter code ("sf", "dc", "uk") counts only after "in", so "sf" in a list of words is not taken for a place.
      const m = new RegExp(`${key.length <= 2 ? "\\bin\\s+" : "(?:\\bin\\s+)?"}${phrase(key)}`, "i").exec(rest);
      if (m) {
        out.location = label;
        rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`;
        break;
      }
    }
  }
  out.words = rest.replace(/[,;:!?()"]+/g, " ").replace(/\s+/g, " ").trim();
  return out;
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
  remote: boolean;
  postedWithinDays: number | null;
  olderThanDays: number | null;
  minPay: number | null;
  sponsorsVisa: boolean;
  welcomesOptCpt: boolean;
  excludeBlocked: boolean;
  /** Words for the web search. */
  searchWords: string;
  /** The role and topic words alone, for the listing feeds' own search. */
  coreWords: string;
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
}

export const ENTRY = { seniorish: SENIORISH_RE, title: ENTRY_TITLE_RE, strong: ENTRY_STRONG_RE, firstRung: FIRST_RUNG, text: ENTRY_TEXT_RE, intern: INTERN_RE };
export const NOT_SOFTWARE = NON_SOFTWARE_RE;
export const NOT_MAKER = NOT_MAKER_RE;

function term(label: string, alts: readonly string[], tags: readonly string[] = []): Term {
  const pattern = anyWord(alts) ?? anyWord([label])!;
  return { label, title: pattern, text: pattern, tags, alts };
}

/** A word on its own: whole word, with or without a plural "s". */
function wordTerm(word: string): Term {
  const stem = word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
  const alts = stem === word ? [word, `${word}s`] : [stem, word];
  return term(word, /^[a-z]{3,}$/.test(stem) ? alts : [word]);
}

const clampInt = (value: number | undefined, min: number, max: number): number | null =>
  value === undefined || !Number.isFinite(value) ? null : Math.min(max, Math.max(min, Math.round(value)));

/**
 * Turns a request into a plan. `companyName` says whether a capitalised word
 * in the query is the name of a company on the list of boards, and returns
 * its name; such a word asks for that company rather than a topic.
 */
export function makePlan(
  request: LiveRequest,
  companyName: (word: string) => { name: string; listed: boolean } | null = () => null,
): { plan: Plan; understood: Understood } {
  const filters = readQuery(request.query ?? "");
  const hasOr = /\bor\b/i.test(filters.words);
  const tokens = filters.words
    .split(/\s+/)
    .map((t) => t.replace(/^[^\w+#.]+|[^\w+#]+$/g, ""))
    .filter(Boolean);

  const roles = new Map<string, Term>();
  const fields = new Map<string, Term>();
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

  for (let i = 0; i < tokens.length; ) {
    let taken = 0;
    for (let n = Math.min(4, tokens.length - i); n >= 1; n--) {
      const key = tokens.slice(i, i + n).join(" ").toLowerCase();
      const entry = VOCAB.get(key);
      if (!entry) continue;
      taken = n;
      searchWords.push(tokens.slice(i, i + n).join(" "));
      nameHints.push(...(entry.names ?? []));
      if (entry.kind === "role") roles.set(entry.label, term(entry.label, entry.alts));
      else if (entry.kind === "field") fields.set(entry.label, term(entry.label, entry.alts, entry.tags));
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
      break;
    }
    if (taken > 0) {
      i += taken;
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
      continue;
    }
    if (company) companyHints.push(company.name);
    searchWords.push(raw);
    nameWords.push(word);
    topics.set(word, wordTerm(word));
  }

  // OPT, CPT, F-1 and H-1B are US work statuses: a request that names one wants US jobs, or remote jobs open to the US.
  const placeImplied = !(request.location?.trim() || filters.location) && Boolean(filters.usStatus || (request.welcomesOptCpt && !request.location));
  const location = request.location?.trim() || filters.location || (placeImplied ? "United States" : null);
  const remote = request.remote ?? filters.remote ?? false;
  const postedWithinDays = clampInt(request.postedWithinDays ?? filters.postedWithinDays, 1, 3650);
  const olderThanDays = clampInt(request.olderThanDays ?? filters.olderThanDays, 1, 3650);
  const minPay = clampInt(request.minPay ?? filters.minPay, 1, 10_000_000);
  const sponsorsVisa = request.sponsorsVisa ?? filters.sponsorsVisa ?? false;
  const welcomesOptCpt = request.welcomesOptCpt ?? false;
  const excludeBlocked = request.excludeCitizenOnlyAndNoSponsorship ?? filters.excludeCitizenOnlyAndNoSponsorship ?? false;
  const titleHas = (request.titleHas ?? []).map((w) => w.trim()).filter(Boolean);
  const titleLacks = (request.titleLacks ?? []).map((w) => w.trim()).filter(Boolean);
  const limit = clampInt(request.limit, 1, MAX_LIMIT) ?? DEFAULT_LIMIT;
  const deadlineMs = clampInt(request.deadlineMs, MIN_DEADLINE_MS, MAX_DEADLINE_MS) ?? DEFAULT_DEADLINE_MS;
  const tags = [...new Set([...[...domains.values(), ...fields.values()].flatMap((t) => t.tags), ...tagHints])];
  const postingHas = cleanPhrases(request.postingHas ?? []);
  const postingLacks = cleanPhrases(request.postingLacks ?? []);
  const engineer = roles.has("engineer");
  const softwareOnly = engineer && !NON_SOFTWARE_RE.test(`${filters.words} ${titleHas.join(" ")}`);
  const makerRoles = ["engineer", "scientist", "researcher", "designer", "analyst", "architect"];
  const makersOnly = [...roles.keys()].some((r) => makerRoles.includes(r)) && !roles.has("manager") && !roles.has("product manager") &&
    !NOT_MAKER_RE.test(`${filters.words} ${titleHas.join(" ")}`);
  const searchText = [
    ...searchWords,
    ...titleHas.filter((w) => !searchWords.some((s) => s.toLowerCase() === w.toLowerCase())),
    ...(remote ? ["remote"] : []),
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
    titleLacks: anyWord(titleLacks),
    companies: [...new Set(companies)],
    companyHints: [...new Set(companyHints)],
    postingHas,
    postingLacks,
    place: location ? placeFor(location) : null,
    remote,
    postedWithinDays,
    olderThanDays,
    minPay,
    sponsorsVisa,
    welcomesOptCpt,
    excludeBlocked,
    searchWords: searchText,
    coreWords: [...searchWords, ...titleHas].join(" "),
    nameWords: [...new Set(nameWords)],
    nameHints: [...new Set(nameHints)].filter((w) => !nameWords.includes(w)),
    placeImplied,
    tags,
    limit,
    deadlineMs,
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
    titleLacks,
    location: plan.place?.label ?? null,
    remote,
    postedWithinDays,
    olderThanDays,
    minPay,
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
