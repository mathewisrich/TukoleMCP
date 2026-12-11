import { htmlToText } from "../text.ts";
import { date, getJson, jsonAfter, list, mentionsRemote, obj, PartialBoardError, plain, request, str, type Json } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/**
 * Phenom career sites. Most live on a company's own address
 * (careers.acme.com/us/en/…); Phenom hosts some at {name}.phenompeople.com,
 * which send their visitors on to the company's address. Every site's page
 * asks the same read-only search for its jobs, POST {site}/widgets, a
 * hundred at a time; each job's page carries its text as data for its script.
 *
 * A board's token is the site's host with its country and language
 * ("workwithus.circlek.com/global/en"), or just a host or Phenom name, whose
 * home page then says where the site settles.
 */

const PAGE = 100;
const MAX_JOBS = 20_000;
const POLITE = { gapMs: 500 };

export interface PhenomSite {
  origin: string;
  country: string;
  lang: string;
}

/** The site's origin, country and language, from an address such as https://careers.acme.com/us/en/home. */
export function phenomSiteOf(url: string): PhenomSite | null {
  const u = new URL(url);
  const m = /^\/([a-z]{2,8})\/([a-z]{2})(?:\/|$)/i.exec(u.pathname);
  return m ? { origin: u.origin, country: m[1]!.toLowerCase(), lang: m[2]!.toLowerCase() } : null;
}

/** Where a token's site lives: its own words, or where its home page lands. */
async function resolve(token: string, signal: AbortSignal): Promise<PhenomSite | null> {
  const t = token.trim().toLowerCase();
  const direct = /^((?:[a-z0-9-]+\.)+[a-z]{2,})\/([a-z]{2,8})\/([a-z]{2})$/.exec(t);
  if (direct) return { origin: `https://${direct[1]}`, country: direct[2]!, lang: direct[3]! };
  const host = /^[a-z0-9-]+$/.test(t) ? `${t}.phenompeople.com` : /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(t) ? t : null;
  if (!host) return null;
  const home = await request(`https://${host}/`, signal, { ...POLITE, accept: "text/html" });
  return home.status === 200 && /phenompeople|phApp/i.test(home.text) ? phenomSiteOf(home.url) : null;
}

/** The search the site's own page sends: every job, a page at a time. */
export function phenomSearch(site: PhenomSite, from: number, size = PAGE): Record<string, unknown> {
  return {
    lang: `${site.lang}_${site.country}`,
    deviceType: "desktop",
    country: site.country,
    pageName: "search-results",
    ddoKey: "refineSearch",
    sortBy: "",
    subsearch: "",
    from,
    jobs: true,
    counts: true,
    all_fields: ["category", "country", "state", "city", "type"],
    size,
    clearAll: false,
    jdsource: "facets",
    isSliderEnable: false,
    pageId: "page20",
    siteType: "external",
    keywords: "",
    global: true,
    selected_fields: {},
    locationData: {},
  };
}

export function phenomJob(row: Json, site: PhenomSite): FeedJob | null {
  const id = str(row["jobId"]) || str(row["reqId"]);
  const title = plain(str(row["title"]));
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(id) || title === "") return null;
  const places = list(row["multi_location"]).length ? (row["multi_location"] as unknown[]).map((l) => plain(str(l))) : [plain(str(row["location"]) || str(row["cityStateCountry"]))];
  const unique = places.filter((p, i, all) => p !== "" && all.indexOf(p) === i);
  const location = unique.slice(0, 3).join("; ") + (unique.length > 3 ? ` (+${unique.length - 3} more)` : "");
  return {
    externalId: id,
    title,
    url: `${site.origin}/${site.country}/${site.lang}/job/${encodeURIComponent(id)}`,
    location,
    remote: mentionsRemote(location, title, str(row["type"])),
    department: plain(str(row["category"])) || null,
    postedAt: date(row["postedDate"]),
    description: null,
    hadHiddenText: false,
    pay: null,
  };
}

/** The search's answer: its total and this page's jobs. Null when it is not Phenom's answer. */
export function parsePhenomSearch(body: unknown): { total: number; rows: Json[] } | null {
  const search = obj(obj(body)["refineSearch"]);
  const total = search["totalHits"];
  const rows = obj(search["data"])["jobs"];
  return typeof total === "number" && Array.isArray(rows) ? { total, rows: list(rows) } : null;
}

export async function readPhenom(token: string, signal: AbortSignal): Promise<Board | null> {
  const site = await resolve(token, signal);
  if (!site) return null;
  const jobs = new Map<string, FeedJob>();
  for (let from = 0; from < MAX_JOBS; from += PAGE) {
    const { status, body } = await getJson(`${site.origin}/widgets`, signal, { ...POLITE, body: phenomSearch(site, from) });
    const page = status === 200 ? parsePhenomSearch(body) : null;
    if (!page) {
      if (from === 0) return null;
      throw new PartialBoardError(`phenom ${token}: page at ${from} answered ${status}`);
    }
    const before = jobs.size;
    for (const row of page.rows) {
      const job = phenomJob(row, site);
      if (job) jobs.set(job.externalId, job);
    }
    if (page.rows.length < PAGE || jobs.size === before || from + PAGE >= page.total) return { companyName: null, jobs: [...jobs.values()] };
  }
  throw new PartialBoardError(`phenom ${token}: more than ${MAX_JOBS} jobs, so it is not read; part of a board would close the jobs it left out`);
}

/** A job's page hands its script the job, text included, under "jobDetail". */
export function phenomJobText(html: string): JobText | null {
  const job = obj(obj(obj(jsonAfter(html, '"jobDetail":'))["data"])["job"]);
  const description = str(job["description"]);
  if (description.trim() === "") return null;
  const { text, hadHiddenText } = htmlToText(description);
  return { description: text, hadHiddenText, department: plain(str(job["category"])) || null, postedAt: date(job["postedDate"]) };
}

export async function phenomText(url: string, signal: AbortSignal): Promise<JobText | null> {
  if (!/^https:\/\/[a-z0-9.-]+\/[a-z]{2,8}\/[a-z]{2}\/job\/[^/?#]+/i.test(url)) return null;
  const page = await request(url, signal, { ...POLITE, accept: "text/html" });
  return page.status === 200 ? phenomJobText(page.text) : null;
}
