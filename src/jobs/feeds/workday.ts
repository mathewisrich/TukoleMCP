import { Limiter } from "../live/limiter.ts";
import { htmlToText } from "../text.ts";
import { BusyError, ChallengedError, date, getJson, list, mentionsRemote, obj, PartialBoardError, str, type Json, type RequestOptions } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/**
 * Workday. Every Workday career site answers the read-only search its own page sends:
 * POST https://{tenant}.wd{N}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs, twenty jobs at a time, with the
 * total. The list has no text; one more request to the same service gives a job's text.
 *
 * Workday's sites sit behind a firewall that turns quick automated reads away (ten quick pages were enough on one
 * site), so they are read gently. At most two requests at once to one site, two seconds apart. A busy answer (429)
 * or a browser check stops that site for a while (http.ts), and a browser check is never worked around. A board is
 * searched for the request's own words and read a few pages deep, never in full.
 *
 * A board's token is "{tenant}/wd{N}/{site}", the parts of its address https://{tenant}.wd{N}.myworkdayjobs.com/{site}.
 */

/** Workday refuses more than 20 jobs a page. */
const PAGE = 20;
/** Pages read from one board for one search: its best matches, not the whole board. */
const MAX_PAGES = 3;
const POLITE: RequestOptions = { gapMs: 2_000, firstWaitMs: 10_000, stopWhenBusy: true };
/** At most this many requests at once to one Workday site, whoever asks. */
const PER_SITE = 2;
const sites = new Limiter(PER_SITE, Number.POSITIVE_INFINITY);

export interface WorkdaySite {
  tenant: string;
  /** https://{tenant}.wd{N}.myworkdayjobs.com */
  host: string;
  site: string;
}

export function workdaySite(token: string): WorkdaySite | null {
  const m = /^([a-z0-9-]+)[./](wd\d+)\/([A-Za-z0-9_-]+)$/i.exec(token.trim());
  if (!m) return null;
  const tenant = m[1]!.toLowerCase();
  return { tenant, host: `https://${tenant}.${m[2]!.toLowerCase()}.myworkdayjobs.com`, site: m[3]! };
}

/** One request to a site's search service, in its turn. A busy answer or a browser check ends the read. */
async function ask(site: WorkdaySite, path: string, signal: AbortSignal, body?: Json): Promise<{ status: number; body: Json }> {
  const url = `${site.host}/wday/cxs/${site.tenant}/${site.site}/${path}`;
  const answer = await sites.run(site.host, 0, () => getJson(url, signal, { ...POLITE, ...(body ? { body } : {}) }), signal);
  if (answer.challenged) throw new ChallengedError(`workday ${site.tenant}: the site asked for a browser check, which Tukole does not try to pass`);
  if (answer.status === 429) throw new BusyError(`workday ${site.tenant}: the site said it was busy, so it is left alone for now`);
  return { status: answer.status, body: obj(answer.body) };
}

/** "Posted Today", "Posted Yesterday", "Posted 3 Days Ago". "30+ Days Ago" is not a date, so it stays unknown. */
export function workdayPosted(text: string, now: Date): Date | null {
  const day = 86_400_000;
  if (/\btoday\b/i.test(text)) return new Date(now.getTime());
  if (/\byesterday\b/i.test(text)) return new Date(now.getTime() - day);
  const m = /(\d+)\s+days?\s+ago/i.exec(text);
  return m ? new Date(now.getTime() - Number(m[1]) * day) : null;
}

/** "/job/US-CA-Santa-Clara/Title_JR1" names the first place: "US, CA, Santa Clara". */
function placeFromPath(path: string): string {
  const parts = decodeURIComponent(path.split("/")[2] ?? "").split("-").filter(Boolean);
  if (parts.length >= 3 && /^[A-Z]{2,3}$/.test(parts[0]!) && /^[A-Z]{2}$/.test(parts[1]!)) return `${parts[0]}, ${parts[1]}, ${parts.slice(2).join(" ")}`;
  return parts.join(" ");
}

export function workdayJob(posting: Json, site: WorkdaySite, now: Date): FeedJob | null {
  const path = str(posting["externalPath"]);
  const externalId = path.split("/").filter(Boolean).pop() ?? "";
  if (!path.startsWith("/") || externalId === "") return null;
  const stated = str(posting["locationsText"]);
  const many = /^(\d+)\s+locations?$/i.exec(stated.trim());
  const location = many ? `${placeFromPath(path)} (+${Number(many[1]) - 1} more)` : stated || placeFromPath(path);
  const title = str(posting["title"]);
  return {
    externalId,
    title,
    url: `${site.host}/${site.site}${path}`,
    location,
    remote: mentionsRemote(location, title, str(posting["remoteType"])),
    department: null,
    postedAt: workdayPosted(str(posting["postedOn"]), now),
    description: null,
    hadHiddenText: false,
    pay: null,
  };
}

/**
 * A Workday board, searched for `words` (all of its jobs when there are none), up to MAX_PAGES pages: the board's
 * best matches, not all of it. Null when there is no such board.
 */
export async function readWorkday(token: string, signal: AbortSignal, search: { words?: string; now?: Date } = {}): Promise<Board | null> {
  const site = workdaySite(token);
  if (!site) return null;
  const now = search.now ?? new Date();
  const jobs = new Map<string, FeedJob>();
  let total = Number.POSITIVE_INFINITY;
  for (let offset = 0; offset < Math.min(total, MAX_PAGES * PAGE); offset += PAGE) {
    const page = await ask(site, "jobs", signal, { appliedFacets: {}, limit: PAGE, offset, searchText: search.words?.trim() ?? "" });
    const postings = page.body["jobPostings"];
    if (page.status !== 200 || !Array.isArray(postings)) {
      if (offset === 0) return null;
      throw new PartialBoardError(`workday ${site.tenant}: page at ${offset} answered ${page.status}`);
    }
    // Workday states the total on the first page only.
    if (offset === 0) total = Number(page.body["total"]) || 0;
    for (const posting of list(postings)) {
      const job = workdayJob(posting, site, now);
      if (job) jobs.set(job.externalId, job);
    }
    if (postings.length < PAGE) break;
  }
  return { companyName: null, jobs: [...jobs.values()] };
}

/** The text of one Workday job, from the same read-only service, at the job's own path. */
export async function workdayText(token: string, url: string, signal: AbortSignal): Promise<JobText | null> {
  const site = workdaySite(token);
  if (!site) return null;
  let path: string;
  try {
    path = new URL(url).pathname.replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, "");
  } catch {
    return null;
  }
  const prefix = `/${site.site.toLowerCase()}/`;
  if (!path.toLowerCase().startsWith(prefix)) return null;
  const { status, body } = await ask(site, path.slice(prefix.length), signal);
  const info = obj(body["jobPostingInfo"]);
  if (status !== 200 || !info["jobDescription"]) return null;
  const { text, hadHiddenText } = htmlToText(str(info["jobDescription"]));
  return { description: text, hadHiddenText, department: null, postedAt: date(info["startDate"]) };
}
