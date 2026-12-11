import { date, jsonAfter, list, mentionsRemote, obj, place, plain, postingText, request, str, type Json } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/**
 * Paylocity job boards: recruiting.paylocity.com/recruiting/jobs/All/{board guid}.
 * The board's page carries every open job as data for its own script
 * (pageData), with the company's name and website. Each job's page carries
 * its text as schema.org data. The token is the board's GUID.
 */

const HOST = "https://recruiting.paylocity.com";
const POLITE = { gapMs: 500 };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function paylocityJob(row: Json): FeedJob | null {
  const id = str(row["JobId"]);
  const title = plain(str(row["JobTitle"]));
  if (!/^\d+$/.test(id) || title === "" || row["IsInternal"] === true) return null;
  const at = obj(row["JobLocation"]);
  const location = place(str(at["City"]), str(at["State"]), str(at["Country"])) || plain(str(row["LocationName"]));
  return {
    externalId: id,
    title,
    url: `${HOST}/Recruiting/Jobs/Details/${id}`,
    location,
    remote: row["IsRemote"] === true || mentionsRemote(location, title),
    department: plain(str(row["HiringDepartment"])) || null,
    postedAt: date(row["PublishedDate"]),
    description: null,
    hadHiddenText: false,
    pay: null,
  };
}

/** What a board's page states: its jobs, the company's name and the website it links its logo to. */
export function parsePaylocity(html: string): (Board & { website: string | null }) | null {
  const data = obj(jsonAfter(html, /\bpageData\s*=/));
  if (!Array.isArray(data["Jobs"])) return null;
  const jobs = list(data["Jobs"]).map(paylocityJob).filter((j): j is FeedJob => j !== null);
  const link = str(data["LogoHref"]);
  const website = /^https?:\/\/[^/\s]+\.[a-z]{2,}/i.test(link) && !/paylocity\.com/i.test(link) ? link : null;
  return { companyName: plain(str(data["ModuleTitle"])) || null, jobs, website };
}

async function boardPage(token: string, signal: AbortSignal): Promise<(Board & { website: string | null }) | null> {
  if (!GUID.test(token.trim())) return null;
  const page = await request(`${HOST}/recruiting/jobs/All/${token.trim().toLowerCase()}`, signal, { ...POLITE, accept: "text/html" });
  return page.status === 200 ? parsePaylocity(page.text) : null;
}

export async function readPaylocity(token: string, signal: AbortSignal): Promise<Board | null> {
  const board = await boardPage(token, signal);
  return board ? { companyName: board.companyName, jobs: board.jobs } : null;
}

export async function paylocityText(url: string, signal: AbortSignal): Promise<JobText | null> {
  if (!/^https:\/\/recruiting\.paylocity\.com\/Recruiting\/Jobs\/Details\/\d+$/i.test(url)) return null;
  const page = await request(url, signal, { ...POLITE, accept: "text/html" });
  return page.status === 200 ? postingText(page.text) : null;
}
