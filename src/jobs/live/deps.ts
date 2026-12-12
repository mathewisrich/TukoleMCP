import { WebSearch, type SearchKeys, type WebSearchFn } from "../../web/search.ts";
import type { AtsKind } from "../ats.ts";
import { jobText, readBoard } from "../feeds.ts";
import { readAvature } from "../feeds/avature.ts";
import { readEightfold } from "../feeds/eightfold.ts";
import { date, getJson, mentionsRemote, str, type Json } from "../feeds/http.ts";
import type { Board, FeedJob } from "../feeds/types.ts";
import { readWorkday } from "../feeds/workday.ts";
import { FEEDS } from "../listings.ts";
import { htmlToText } from "../text.ts";
import type { ListingFeed, LiveDeps } from "./types.ts";

/**
 * The real world for live search: the companies' own board feeds, the listing
 * feeds, and a web search when a key is given.
 */

export interface LiveDepsOptions {
  /** The list of company boards to read from (data/boards) and the companies Tukole knows (data/companies.json). */
  boardsDir: string;
  companiesFile: string;
  /** A folder for the cache on this machine. Default none. */
  cacheDir?: string | null;
  /**
   * Search keys. Left out: read from EXA_API_KEY and TAVILY_API_KEY in `env`. Null: no web search. Keys are passed
   * to the search services only, and never logged or returned.
   */
  keys?: Partial<SearchKeys> | null;
  env?: Readonly<Record<string, string | undefined>>;
  listings?: readonly ListingFeed[];
  now?: () => Date;
  maxBoards?: number;
  onSearch?: LiveDeps["onSearch"];
}

const clean = (value: string | null | undefined): string | null => (value ?? "").trim() || null;

/** A web search over the services a key is given for, or null when there is none. */
export function webSearchFrom(keys: Partial<SearchKeys> | null | undefined, env: Readonly<Record<string, string | undefined>> = process.env): WebSearchFn | null {
  if (keys === null) return null;
  const given: SearchKeys = keys
    ? { tavily: clean(keys.tavily), exa: clean(keys.exa) }
    : { tavily: clean(env["TAVILY_API_KEY"]), exa: clean(env["EXA_API_KEY"]) };
  const search = new WebSearch(given);
  if (search.names.length === 0) return null;
  return (query, signal, domains) => search.search(query, signal, domains);
}

/**
 * A Greenhouse board with every posting's text, in one request (the job board API's content=true). The plain
 * reader (feeds.ts) lists jobs without their text, which then takes one request per job.
 */
export async function greenhouseWithText(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=true`, signal);
  const list = (body as Json | null)?.["jobs"];
  if (status !== 200 || !Array.isArray(list)) return null;
  const jobs = (list as Json[]).map((j): FeedJob => {
    const location = str((j["location"] as Json | undefined)?.["name"]);
    const title = str(j["title"]);
    // Greenhouse escapes its HTML once; htmlToText decodes entities after stripping tags, so decode first.
    const html = str(j["content"]).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    const { text, hadHiddenText } = htmlToText(html);
    const departments = Array.isArray(j["departments"]) ? (j["departments"] as Json[]) : [];
    return {
      externalId: String(j["id"]),
      title,
      url: str(j["absolute_url"]),
      location,
      remote: mentionsRemote(location, title),
      department: str(departments[0]?.["name"]) || null,
      postedAt: date(j["first_published"]) ?? date(j["updated_at"]),
      description: text,
      hadHiddenText,
      pay: null,
    };
  });
  return { companyName: str((list[0] as Json | undefined)?.["company_name"]) || null, jobs };
}

/**
 * An Ashby board, with remote read from the job's workplace type. Ashby sets isRemote on hybrid jobs too
 * ("New York City", workplaceType Hybrid, isRemote true), so isRemote counts only when no workplace type is given.
 */
export async function ashbyWithPlace(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}?includeCompensation=true`, signal);
  const list = (body as Json | null)?.["jobs"];
  if (status !== 200 || !Array.isArray(list)) return null;
  const jobs = (list as Json[])
    .filter((j) => j["isListed"] !== false)
    .map((j): FeedJob => {
      const location = str(j["location"]);
      const workplace = str(j["workplaceType"]).toLowerCase();
      const components = (j["compensation"] as Json | undefined)?.["summaryComponents"];
      const salary = (Array.isArray(components) ? (components as Json[]) : []).find((c) => c["compensationType"] === "Salary" && /year/i.test(str(c["interval"])));
      const min = Number(salary?.["minValue"]);
      const max = Number(salary?.["maxValue"]);
      return {
        externalId: str(j["id"]),
        title: str(j["title"]),
        url: str(j["jobUrl"]),
        location,
        remote: workplace === "remote" || (workplace === "" && j["isRemote"] === true) || mentionsRemote(location),
        department: str(j["department"]) || str(j["team"]) || null,
        postedAt: date(j["publishedAt"]),
        description: str(j["descriptionPlain"]).trim(),
        hadHiddenText: false,
        pay:
          salary && Number.isFinite(min) && Number.isFinite(max) && min > 0
            ? { min: Math.round(min), max: Math.round(max), currency: str(salary["currencyCode"]) || "USD" }
            : null,
      };
    });
  return { companyName: null, jobs };
}

/** The readers of the job systems a search asks for its words, a few pages deep (SEARCHED in boards.ts). */
const SEARCH_READERS: Readonly<Partial<Record<AtsKind, (token: string, signal: AbortSignal, search: { words: string }) => Promise<Board | null>>>> = {
  workday: readWorkday,
  eightfold: readEightfold,
  avature: readAvature,
};

/** Live search's way to the world, through the board readers in feeds.ts. */
export function liveDeps(options: LiveDepsOptions): LiveDeps {
  return {
    readBoard: (ats, token, signal, read) => {
      const searched = SEARCH_READERS[ats];
      if (searched) return searched(token, signal, { words: read?.words ?? "" });
      if (ats === "greenhouse" && read?.withText) return greenhouseWithText(token, signal);
      return ats === "ashby" ? ashbyWithPlace(token, signal) : readBoard(ats, token, signal);
    },
    jobText: (ats, token, job, signal) => jobText(ats, token, job, signal),
    webSearch: webSearchFrom(options.keys, options.env),
    listings: options.listings ?? FEEDS,
    boardsDir: options.boardsDir,
    companiesFile: options.companiesFile,
    cacheDir: options.cacheDir ?? null,
    now: options.now ?? (() => new Date()),
    ...(options.maxBoards !== undefined ? { maxBoards: options.maxBoards } : {}),
    ...(options.onSearch ? { onSearch: options.onSearch } : {}),
  };
}
