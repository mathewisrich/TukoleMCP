import { request } from "./feeds/http.ts";
import { htmlToText } from "./text.ts";

/**
 * Free public job-listing feeds. Each asks one thing in return for its data:
 * link back to the listing on their site and name them as the source. Tukole
 * does both: a job brought in from a feed keeps the feed's own link as its
 * address and says where it was listed. Each feed is read at most once a run.
 */

export interface Listing {
  /** The feed it came from, as shown to the user: "Remotive", "Remote OK". */
  source: string;
  title: string;
  company: string;
  /** The listing's address on the source's own site. */
  url: string;
  location: string;
  remote: boolean;
  postedAt: Date | null;
  /** The posting's text, as the feed gives it during the search. Empty when it gives none. */
  description: string;
  /** Text hidden on the page (CSS tricks aimed at a machine reader) was removed from the description. */
  hadHiddenText: boolean;
  pay: { min: number; max: number; currency: string } | null;
}

/** A feed's JSON answer, through the shared request that backs off when the feed is busy. */
async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const { status, text } = await request(url, signal);
  if (status !== 200) throw new Error(`answered ${status}`);
  return JSON.parse(text);
}

type Json = Record<string, unknown>;
const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const when = (value: unknown): Date | null => {
  const d = typeof value === "number" ? new Date(value < 1e11 ? value * 1000 : value) : typeof value === "string" && value ? new Date(/^\d+$/.test(value) ? Number(value) * 1000 : value) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const yearly = (min: unknown, max: unknown, currency = "USD"): Listing["pay"] => {
  const lo = Number(min);
  const hi = Number(max);
  return lo >= 20_000 && hi >= lo && hi <= 2_000_000 ? { min: Math.round(lo), max: Math.round(hi), currency } : null;
};
/** A feed's HTML description as text, and whether hidden text was taken out of it. */
const posting = (html: unknown): Pick<Listing, "description" | "hadHiddenText"> => {
  const { text, hadHiddenText } = htmlToText(str(html));
  return { description: text, hadHiddenText };
};

async function remotive(words: string, signal: AbortSignal): Promise<Listing[]> {
  const body = (await getJson(`https://remotive.com/api/remote-jobs?limit=60&search=${encodeURIComponent(words)}`, signal)) as Json;
  return (Array.isArray(body["jobs"]) ? (body["jobs"] as Json[]) : []).map((j) => ({
    source: "Remotive",
    title: str(j["title"]),
    company: str(j["company_name"]),
    url: str(j["url"]),
    location: str(j["candidate_required_location"]) || "Remote",
    remote: true,
    postedAt: when(j["publication_date"]),
    ...posting(j["description"]),
    pay: null,
  }));
}

async function remoteOk(_words: string, signal: AbortSignal): Promise<Listing[]> {
  const body = await getJson("https://remoteok.com/api", signal);
  // The first entry is the feed's own notice, not a job.
  return (Array.isArray(body) ? (body as Json[]) : []).filter((j) => str(j["position"]) !== "").map((j) => ({
    source: "Remote OK",
    title: str(j["position"]),
    company: str(j["company"]),
    url: str(j["url"]),
    location: str(j["location"]) || "Remote",
    remote: true,
    postedAt: when(j["date"]) ?? when(j["epoch"]),
    ...posting(j["description"]),
    pay: yearly(j["salary_min"], j["salary_max"]),
  }));
}

async function arbeitnow(_words: string, signal: AbortSignal): Promise<Listing[]> {
  const body = (await getJson("https://www.arbeitnow.com/api/job-board-api", signal)) as Json;
  return (Array.isArray(body["data"]) ? (body["data"] as Json[]) : []).map((j) => ({
    source: "Arbeitnow",
    title: str(j["title"]),
    company: str(j["company_name"]),
    url: str(j["url"]),
    location: str(j["location"]),
    remote: j["remote"] === true,
    postedAt: when(j["created_at"]),
    ...posting(j["description"]),
    pay: null,
  }));
}

async function himalayas(_words: string, signal: AbortSignal): Promise<Listing[]> {
  const body = (await getJson("https://himalayas.app/jobs/api?limit=100", signal)) as Json;
  return (Array.isArray(body["jobs"]) ? (body["jobs"] as Json[]) : []).map((j) => {
    const places = Array.isArray(j["locationRestrictions"]) ? (j["locationRestrictions"] as unknown[]).map(String) : [];
    const full = posting(j["description"]);
    return {
      source: "Himalayas",
      title: str(j["title"]),
      company: str(j["companyName"]),
      url: str(j["applicationLink"]) || str(j["guid"]),
      location: places.length > 0 ? `Remote · ${places.slice(0, 3).join(", ")}` : "Remote",
      remote: true,
      postedAt: when(j["pubDate"]),
      // The short excerpt stands in only when the feed gives no full text.
      ...(full.description ? full : { description: str(j["excerpt"]), hadHiddenText: false }),
      pay: /year|annual/i.test(str(j["salaryPeriod"]) || "year") ? yearly(j["minSalary"], j["maxSalary"], str(j["currency"]) || "USD") : null,
    };
  });
}

export const FEEDS: readonly (readonly [name: string, read: (words: string, signal: AbortSignal) => Promise<Listing[]>])[] = [
  ["Remotive", remotive],
  ["Remote OK", remoteOk],
  ["Himalayas", himalayas],
  ["Arbeitnow", arbeitnow],
];
