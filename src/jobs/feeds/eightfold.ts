import { htmlToText } from "../text.ts";
import { date, getJson, list, mentionsRemote, obj, PartialBoardError, plain, str, type Json } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/**
 * Eightfold career sites ({company}.eightfold.ai/careers?domain={their domain}).
 * The page's own search answers without a key, ten jobs at a time:
 * /api/pcsx/search, or, for a company still on the older service,
 * /api/apply/v2/jobs. Each job's text is one more request.
 *
 * Large boards (NVIDIA's has thousands of jobs) take minutes to read in full,
 * so a live search asks the same search for the request's words and reads
 * its first pages only: the best matches, not the whole board.
 *
 * A board's token is "{subdomain}/{domain}" ("paypal/paypal.com"); a company
 * served from app.eightfold.ai is "app/{domain}".
 */

/** Eightfold answers ten jobs a page, whatever is asked. */
const PAGE = 10;
const MAX_JOBS = 10_000;
/** Pages read from one board for one search. */
const SEARCH_PAGES = 5;
const POLITE = { gapMs: 300 };

export interface EightfoldSite {
  /** https://{sub}.eightfold.ai */
  host: string;
  domain: string;
}

export function eightfoldSite(token: string): EightfoldSite | null {
  const m = /^([a-z0-9][a-z0-9-]{0,62})\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(token.trim());
  return m ? { host: `https://${m[1]!.toLowerCase()}.eightfold.ai`, domain: m[2]!.toLowerCase() } : null;
}

const searchUrl = (s: EightfoldSite, start: number, older: boolean, words: string): string =>
  (older
    ? `${s.host}/api/apply/v2/jobs?domain=${encodeURIComponent(s.domain)}&start=${start}&num=${PAGE}`
    : `${s.host}/api/pcsx/search?domain=${encodeURIComponent(s.domain)}&start=${start}`) + (words ? `&query=${encodeURIComponent(words)}` : "");

/** Seconds since 1970, as Eightfold gives its dates. */
const seconds = (value: unknown): Date | null => (typeof value === "number" && value > 0 ? new Date(value * 1000) : date(value));

/** One position, from either service: the newer names its fields in camelCase, the older in snake_case. */
export function eightfoldJob(p: Json, s: EightfoldSite): FeedJob | null {
  const id = str(p["id"]);
  const title = plain(str(p["name"]) || str(p["posting_name"]));
  if (!/^\d+$/.test(id) || title === "") return null;
  const places = (Array.isArray(p["locations"]) ? (p["locations"] as unknown[]) : [p["location"]]).map((l) => plain(str(l))).filter(Boolean);
  const location = places.slice(0, 3).join("; ") + (places.length > 3 ? ` (+${places.length - 3} more)` : "");
  const where = str(p["workLocationOption"]) || str(p["work_location_option"]);
  const text = str(p["job_description"]);
  const { text: description, hadHiddenText } = text ? htmlToText(text) : { text: "", hadHiddenText: false };
  return {
    externalId: id,
    title,
    url: `${s.host}/careers/job/${id}?domain=${encodeURIComponent(s.domain)}`,
    location,
    remote: /remote/i.test(where) || mentionsRemote(location, title),
    department: plain(str(p["department"])) || null,
    postedAt: seconds(p["postedTs"] ?? p["t_create"]),
    description: description || null,
    hadHiddenText,
    pay: null,
  };
}

/** The answer of either service: its positions and its total. Null when it is neither. */
export function parseEightfoldSearch(body: unknown): { total: number; positions: Json[] } | null {
  const top = obj(body);
  const data = Object.keys(obj(top["data"])).length > 0 ? obj(top["data"]) : top;
  const total = data["count"];
  return typeof total === "number" && Array.isArray(data["positions"]) ? { total, positions: list(data["positions"]) } : null;
}

/** Whether a reply says the company is on the older service. */
const olderService = (status: number, body: unknown): boolean => status === 403 && /PCSX is not enabled/i.test(str(obj(body)["message"]));

/**
 * An Eightfold board: every job on it, or, given a search, the first SEARCH_PAGES pages of jobs that match its words
 * (the newest jobs when there are no words). Null when there is no such board.
 */
export async function readEightfold(token: string, signal: AbortSignal, search?: { words?: string }): Promise<Board | null> {
  const s = eightfoldSite(token);
  if (!s) return null;
  const words = search?.words?.trim() ?? "";
  const last = search ? SEARCH_PAGES * PAGE : MAX_JOBS;
  let older = false;
  const jobs = new Map<string, FeedJob>();
  for (let start = 0; start < last; start += PAGE) {
    let { status, body } = await getJson(searchUrl(s, start, older, words), signal, POLITE);
    if (start === 0 && olderService(status, body)) {
      older = true;
      ({ status, body } = await getJson(searchUrl(s, start, older, words), signal, POLITE));
    }
    const page = status === 200 ? parseEightfoldSearch(body) : null;
    if (!page) {
      if (start === 0) return null;
      throw new PartialBoardError(`eightfold ${token}: page at ${start} answered ${status}`);
    }
    const before = jobs.size;
    for (const p of page.positions) {
      const job = eightfoldJob(p, s);
      if (job) jobs.set(job.externalId, job);
    }
    if (page.positions.length === 0 || jobs.size === before || start + PAGE >= page.total) return { companyName: null, jobs: [...jobs.values()] };
  }
  if (search) return { companyName: null, jobs: [...jobs.values()] };
  throw new PartialBoardError(`eightfold ${token}: more than ${MAX_JOBS} jobs, so it is not read; part of a board would close the jobs it left out`);
}

/** A job's text, from whichever service the company is on. */
export async function eightfoldText(token: string, externalId: string, signal: AbortSignal): Promise<JobText | null> {
  const s = eightfoldSite(token);
  if (!s || !/^\d+$/.test(externalId)) return null;
  const domain = encodeURIComponent(s.domain);
  let { status, body } = await getJson(`${s.host}/api/pcsx/position_details?position_id=${externalId}&domain=${domain}&hl=en`, signal, POLITE);
  let p = obj(obj(body)["data"]);
  let html = str(p["jobDescription"]);
  if (olderService(status, body) || (status === 200 && html === "")) {
    ({ status, body } = await getJson(`${s.host}/api/apply/v2/jobs/${externalId}?domain=${domain}`, signal, POLITE));
    p = obj(body);
    html = str(p["job_description"]);
  }
  if (status !== 200 || html.trim() === "") return null;
  const { text, hadHiddenText } = htmlToText(html);
  return { description: text, hadHiddenText, department: plain(str(p["department"])) || null, postedAt: seconds(p["postedTs"] ?? p["t_create"]) };
}
