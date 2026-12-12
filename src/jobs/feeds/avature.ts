import { htmlToText } from "../text.ts";
import { attr, elementAt, mentionsRemote, ownerFromTitle, PartialBoardError, plain, request } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/**
 * Avature career portals: {company}.avature.net/{portal}/SearchJobs. Avature
 * has no public feed of every job (its RSS stops at the newest twenty), so the
 * portal's own job search is read, a page at a time, as a visitor sees it;
 * each portal sets its own page size. Each job's page carries its text.
 * A live search asks the portal's search for the request's words and reads
 * its first pages only, since a large portal takes too long to read in full.
 *
 * A board's token is "{company}/{portal}" ("bloomberg/careers").
 */

const MAX_PAGES = 150;
/** Pages read from one portal for one search. */
const SEARCH_PAGES = 4;
const POLITE = { gapMs: 500 };

export interface AvaturePortal {
  /** https://{company}.avature.net/{portal} */
  base: string;
  host: string;
}

export function avaturePortal(token: string): AvaturePortal | null {
  const m = /^([a-z0-9][a-z0-9-]{0,62})\/([A-Za-z0-9_-]{1,60})$/i.exec(token.trim());
  if (!m) return null;
  const host = `${m[1]!.toLowerCase()}.avature.net`;
  return { base: `https://${host}/${m[2]}`, host };
}

/** The total a search page states ("1-12 of 301 results"), when it states one. */
export function avatureTotal(html: string): number | null {
  const m = /aria-label="([\d.,]+)\s+results?"/i.exec(html) ?? /\bof\s+([\d.,]+)\s+results?\b/i.exec(html);
  return m ? Number(m[1]!.replace(/[,.\s]/g, "")) : null;
}

/** The jobs on one search page: each result is an article with a link to the job's page, its title and place. */
export function parseAvaturePage(html: string): FeedJob[] {
  const jobs = new Map<string, FeedJob>();
  for (const piece of html.split(/<article\b/i).slice(1)) {
    // The title is the link in the result's heading; its buttons (Apply, Save) link to the same job.
    const heading = /<h\d[^>]*>\s*(<a\b[^>]*>)([\s\S]*?)<\/a>/i.exec(piece);
    const tag = heading?.[1] ?? "";
    const href = attr(tag, "href");
    const id = /\/JobDetail\/(?:[^/"?#]*\/)?(\d+)(?:[/?#]|$)/i.exec(href)?.[1];
    const title = plain(heading?.[2] ?? "");
    if (!id || title === "" || jobs.has(id)) continue;
    const location = plain(
      /class="list-item-location"[^>]*>([\s\S]*?)<\/span>/i.exec(piece)?.[1] ??
        /Location:?\s*<\/[a-z0-9]+>\s*<[a-z0-9]+[^>]*>([\s\S]*?)<\/[a-z0-9]+>/i.exec(piece)?.[1] ??
        "",
    );
    jobs.set(id, {
      externalId: id,
      title,
      url: href,
      location,
      remote: mentionsRemote(location, title),
      department: null,
      postedAt: null,
      description: null,
      hadHiddenText: false,
      pay: null,
    });
  }
  return [...jobs.values()];
}

/**
 * An Avature portal: every job on it, or, given a search, the first SEARCH_PAGES pages of jobs that match its words
 * (the portal's own order when there are no words). Null when there is no such portal.
 */
export async function readAvature(token: string, signal: AbortSignal, search?: { words?: string }): Promise<Board | null> {
  const portal = avaturePortal(token);
  if (!portal) return null;
  const words = search?.words?.trim() ?? "";
  const asked = words ? `search=${encodeURIComponent(words)}&` : "";
  const jobs = new Map<string, FeedJob>();
  let step = 0;
  let total: number | null = null;
  let companyName: string | null = null;
  for (let page = 0; page < (search ? SEARCH_PAGES : MAX_PAGES); page++) {
    const answer = await request(`${portal.base}/SearchJobs/?${asked}jobOffset=${page * step}`, signal, { ...POLITE, accept: "text/html" });
    // A portal that sends its visitors elsewhere (the company's own site) is not an Avature board to read.
    const stayed = new URL(answer.url).hostname.toLowerCase() === portal.host;
    const found = answer.status === 200 && stayed ? parseAvaturePage(answer.text) : [];
    if (answer.status !== 200 || !stayed || (page === 0 && found.length === 0 && avatureTotal(answer.text) === null)) {
      if (page === 0) return answer.status === 200 && stayed && /SearchJobs/i.test(answer.text) ? { companyName: null, jobs: [] } : null;
      throw new PartialBoardError(`avature ${token}: page ${page} answered ${answer.status}`);
    }
    if (page === 0) {
      step = found.length;
      total = avatureTotal(answer.text);
      const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(answer.text)?.[1] ?? "";
      companyName = ownerFromTitle(title.split(/\s[|–-]\s|&#124;|\|/).map((p) => p.trim()).filter((p) => p && !/^job search$/i.test(p)).pop() ?? "");
    }
    const before = jobs.size;
    for (const job of found) jobs.set(job.externalId, job);
    const more = /paginationNextLink/.test(answer.text);
    if (step === 0 || jobs.size === before || !more || (total !== null && jobs.size >= total)) return { companyName, jobs: [...jobs.values()] };
  }
  if (search) return { companyName, jobs: [...jobs.values()] };
  throw new PartialBoardError(`avature ${token}: more than ${MAX_PAGES} pages of jobs, so it is not read; part of a board would close the jobs it left out`);
}

/** A job's page shows its fields (title, place, text) in a few blocks; together they are the job's text. */
export function avatureJobText(html: string): JobText | null {
  const blocks: string[] = [];
  const marker = /class="article__content__view"/g;
  for (let m = marker.exec(html); m; m = marker.exec(html)) {
    const start = html.lastIndexOf("<", m.index);
    const block = start >= 0 ? elementAt(html.slice(start), /class="article__content__view"/) : null;
    if (block) blocks.push(block);
  }
  if (blocks.length === 0) return null;
  const { text, hadHiddenText } = htmlToText(blocks.join("\n"));
  return text.trim() ? { description: text, hadHiddenText, department: null } : null;
}

export async function avatureText(url: string, signal: AbortSignal): Promise<JobText | null> {
  if (!/^https:\/\/[a-z0-9-]+\.avature\.net\/[^?#]*\/JobDetail\//i.test(url)) return null;
  const page = await request(url, signal, { ...POLITE, accept: "text/html" });
  return page.status === 200 ? avatureJobText(page.text) : null;
}
