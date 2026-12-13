import { readFileSync } from "node:fs";
import path from "node:path";
import { DATA } from "../../data.ts";
import { escapeRegExp } from "../../strings.ts";

/**
 * Which countries and regions a job's location names, so a remote search keeps the jobs open to someone where
 * they live: "Remote (UK)" is not open to someone in Chicago, "Remote - EMEA" is open to someone in Lagos, and
 * "Remote" or "Worldwide" is open to anyone. The countries and regions are data (data/countries.json); the United
 * States is also found by its states and large cities. Fixed patterns only.
 */

export const US_STATES =
  "AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC";
export const US_NAMES =
  "alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming";
export const US_CITIES =
  "san francisco|bay area|los angeles|seattle|austin|boston|chicago|denver|atlanta|miami|dallas|houston|nyc|brooklyn|palo alto|mountain view|menlo park|san jose|san diego|philadelphia|pittsburgh|portland|salt lake city|raleigh|minneapolis|nashville|phoenix|detroit|columbus";
/** A place in the United States: the country, a state, a state's code after a comma, or a large city. */
export const IN_US = new RegExp(
  `(?<![a-z0-9])(?:united states|usa|u\\.s\\.a?\\.?|us|america|north america|${US_NAMES}|${US_CITIES})(?![a-z0-9])|,\\s*(?:${US_STATES})(?![a-z])|^(?:${US_STATES})$`,
  "i",
);

/** A country, with the regions it is part of. */
export interface Country {
  label: string;
  regions: readonly string[];
}

/** What a location names. */
export interface Named {
  countries: Set<string>;
  regions: Set<string>;
}

export const COUNTRIES_FILE = path.join(path.dirname(DATA.companiesFile), "countries.json");

interface Lexicon {
  countries: Map<string, Country>;
  /** Country names, region names and the US states and cities, longest first: "South Africa" before "Africa". */
  names: RegExp;
  /** What each name, written plainly, stands for. */
  byName: Map<string, { kind: "country" | "region"; label: string }>;
  /** Short codes after a comma ("Austin, TX", "Toronto, ON"), in capitals as places write them. */
  codes: RegExp;
  byCode: Map<string, string>;
  cities: RegExp;
  byCity: Map<string, string>;
}

/** Letters and digits in any script, so "Zürich" and "Québec" are whole words. */
const EDGE_BEFORE = "(?<![\\p{L}\\p{N}])";
const EDGE_AFTER = "(?![\\p{L}\\p{N}])";
/** A name as written in data, plainly: lower case, one space where it has spaces or hyphens. */
const plainly = (name: string): string => name.trim().toLowerCase().replace(/[\s\-–/]+/g, " ");
const alternation = (names: Iterable<string>): string =>
  [...new Set(names)]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.split(" ").map(escapeRegExp).join("[\\s\\-–/]+"))
    .join("|");
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "") : []);

let lexicon: Lexicon | null = null;

/** Reads a file shaped like data/countries.json. A country without a label or names, or with a region not listed, is a mistake worth hearing about. */
export function readCountries(file: string): Lexicon {
  const data = JSON.parse(readFileSync(file, "utf8")) as { regions?: unknown; countries?: unknown };
  const byName = new Map<string, { kind: "country" | "region"; label: string }>();
  const regionLabels = new Set<string>();
  for (const [i, raw] of (Array.isArray(data.regions) ? (data.regions as Record<string, unknown>[]) : []).entries()) {
    const label = typeof raw["label"] === "string" ? raw["label"].trim() : "";
    const names = strings(raw["names"]);
    if (!label || names.length === 0) throw new Error(`${file}: region ${i + 1} needs a label and names`);
    regionLabels.add(label);
    for (const name of names) byName.set(plainly(name), { kind: "region", label });
  }
  const countries = new Map<string, Country>();
  const byCode = new Map<string, string>();
  const byCity = new Map<string, string>();
  for (const [i, raw] of (Array.isArray(data.countries) ? (data.countries as Record<string, unknown>[]) : []).entries()) {
    const label = typeof raw["label"] === "string" ? raw["label"].trim() : "";
    const names = strings(raw["names"]);
    const regions = strings(raw["regions"]);
    if (!label || names.length === 0) throw new Error(`${file}: country ${i + 1} needs a label and names`);
    const unknown = regions.find((r) => !regionLabels.has(r));
    if (unknown) throw new Error(`${file}: ${label} is in "${unknown}", which is not one of the regions`);
    countries.set(label, { label, regions });
    for (const name of names) byName.set(plainly(name), { kind: "country", label });
    for (const code of strings(raw["codes"])) byCode.set(code.trim(), label);
    for (const city of strings(raw["cities"])) byCity.set(plainly(city), label);
  }
  // The United States by its states and large cities too. A state's name is a name, so "New Mexico" is not Mexico.
  const us = countries.get("United States");
  if (us) {
    for (const name of [...US_NAMES.split("|"), ...US_CITIES.split("|")]) if (!byName.has(name)) byName.set(name, { kind: "country", label: us.label });
    for (const code of US_STATES.split("|")) byCode.set(code, us.label);
  }
  return {
    countries,
    names: new RegExp(`${EDGE_BEFORE}(?:${alternation(byName.keys())})${EDGE_AFTER}`, "giu"),
    byName,
    codes: new RegExp(`,\\s*(${[...byCode.keys()].map(escapeRegExp).join("|")})(?![\\p{L}])`, "gu"),
    byCode,
    cities: new RegExp(`${EDGE_BEFORE}(?:${alternation(byCity.keys())})${EDGE_AFTER}`, "giu"),
    byCity,
  };
}

function known(): Lexicon {
  lexicon ??= readCountries(COUNTRIES_FILE);
  return lexicon;
}

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });
/** The country an ISO 3166 code stands for ("DE" is Germany, "CA" is Canada), when the data knows it. */
function isoCountry(code: string, lex: Lexicon): string | null {
  if (!/^[A-Z]{2}$/.test(code)) return null;
  let name: string | undefined;
  try {
    name = REGION_NAMES.of(code);
  } catch {
    return null;
  }
  if (!name || name === code) return null;
  const what = lex.byName.get(plainly(name));
  return what?.kind === "country" && lex.countries.has(what.label) ? what.label : null;
}

/**
 * A country written as its ISO code where a job board puts one: last, after a short region code ("Toronto, ON, CA",
 * "Bangalore, KA, IN", "Sydney, NSW, AU"), or after a city of that same country ("Berlin, DE", "Medellín, Antioquia,
 * CO"). Read so, "CA" there is not California and "IN" not Indiana. A word or a county before a state code leaves it a
 * state: "Fort Wayne, Allen County, IN" and "Office, Wilmington, DE" are in the US. Each part of a list of places
 * ("New York, NY; Toronto, ON, CA") is read on its own.
 */
function isoCodes(location: string, lex: Lexicon, countries: Set<string>): string {
  return location
    .split(/([;|])/)
    .map((part) => {
      const pieces = part.split(",");
      const last = pieces.at(-1)!.trim();
      if (pieces.length < 2 || !/^[A-Z]{2}$/.test(last)) return part;
      const country = isoCountry(last, lex);
      if (!country) return part;
      const city = lex.byCity.get(plainly(pieces[0]!));
      const afterCode = pieces.length >= 3 && /^[A-Z]{2,3}$/.test(pieces.at(-2)!.trim());
      if (afterCode || city === country) {
        countries.add(country);
        return pieces.slice(0, -1).join(",");
      }
      return part;
    })
    .join("");
}

/**
 * The countries and regions a location names. A name counts once, the longest first ("South Africa", then
 * "Africa"); a code counts after a comma ("Austin, TX"); a city counts only when the location names no country, so
 * "London, ON, Canada" is Canada and "London" alone is the United Kingdom.
 */
export function placesNamed(location: string, lex: Lexicon = known()): Named {
  const named: Named = { countries: new Set(), regions: new Set() };
  location = isoCodes(location, lex, named.countries);
  const rest = location.replace(lex.names, (match) => {
    const what = lex.byName.get(plainly(match));
    if (what) (what.kind === "country" ? named.countries : named.regions).add(what.label);
    return " ";
  });
  // A code after a comma ("Austin, TX"), or alone ("CA"); not at the start of more ("IN - Bangalore").
  for (const code of [...[...rest.matchAll(lex.codes)].map((m) => m[1]!), rest.trim()]) {
    const label = lex.byCode.get(code);
    if (label) named.countries.add(label);
  }
  if (named.countries.size === 0) {
    for (const m of rest.matchAll(lex.cities)) {
      const label = lex.byCity.get(plainly(m[0]));
      if (label) named.countries.add(label);
    }
  }
  return named;
}

/** The one country a place is in, when it names exactly one: "Chicago, IL" is the United States, "Lagos" is Nigeria. */
export function countryOf(place: string, lex: Lexicon = known()): Country | null {
  const { countries } = placesNamed(place, lex);
  if (countries.size !== 1) return null;
  return lex.countries.get([...countries][0]!) ?? null;
}

/** Words that open a remote job to anyone: "Worldwide", "Global", "Anywhere" (but not "anywhere in the US"). */
const ANYONE = /(?<![a-z])(?:world[\s-]?wide|global(?:ly)?|anywhere(?!\s+in\b)|any\s+country|all\s+countries)(?![a-z])/i;

/**
 * Whether a remote job, by its location, is open to someone in a country: it says worldwide, names no country or
 * region at all, or names that country or a region it is part of.
 */
export function opensTo(country: Country, location: string, lex: Lexicon = known()): boolean {
  if (ANYONE.test(location)) return true;
  const named = placesNamed(location, lex);
  if (named.countries.size === 0 && named.regions.size === 0) return true;
  return named.countries.has(country.label) || country.regions.some((r) => named.regions.has(r));
}

/** Whether a location names no country and no region: "Remote", "Distributed". */
export function namesNowhere(location: string, lex: Lexicon = known()): boolean {
  if (ANYONE.test(location)) return true;
  const named = placesNamed(location, lex);
  return named.countries.size === 0 && named.regions.size === 0;
}
