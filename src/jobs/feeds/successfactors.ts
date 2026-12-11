import { htmlToText } from "../text.ts";
import { attr, date, elementAt, mentionsRemote, ownerFromTitle, PartialBoardError, plain, request, xmlAll, xmlText } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/**
 * SAP SuccessFactors. Two kinds of board:
 *
 * - A classic career page, career{N}.successfactors.com|eu or career{N}.sapsf.com|eu
 *   with ?company={id}. It publishes every open job, with its text, as one
 *   XML list (career_ns=job_listing_summary&resultType=XML). Token:
 *   "{host}/{company id}"; the id keeps its case.
 * - A career site SAP hosts (Recruiting Marketing), "{name}.jobs2web.com" or a
 *   company's own address in front of one. Its job search is a plain page,
 *   25 jobs at a time, read in turn. Token: the site's host.
 */

const POLITE = { gapMs: 500 };
const PAGE = 25;
const MAX_PAGES = 200;
const CLASSIC = /^(career\d*\.(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu)))\/([A-Za-z0-9_-]{2,40})$/i;
const HOSTED = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;

// ------------------------------------------------------------- classic

export function parseSuccessFactorsXml(xml: string, host: string, company: string): Board | null {
  if (!/<Job-Listing[\s>]/.test(xml)) return null;
  const jobs: FeedJob[] = [];
  for (const job of xmlAll(xml, "Job")) {
    const id = plain(xmlText(job, "ReqId"));
    const title = plain(xmlText(job, "JobTitle"));
    if (!/^\d+$/.test(id) || title === "") continue;
    const { text, hadHiddenText } = htmlToText(xmlText(job, "Job-Description"));
    jobs.push({
      externalId: id,
      title,
      url: `https://${host}/career?company=${encodeURIComponent(company)}&career_ns=job_listing&career_job_req_id=${id}`,
      location: "",
      remote: mentionsRemote(title),
      department: null,
      postedAt: null,
      description: text,
      hadHiddenText,
      pay: null,
    });
  }
  return { companyName: null, jobs };
}

// -------------------------------------------------------------- hosted

/** The total a search page states: "Results 1 – 25 of 182", or "Showing 1 to 25 of 274 Jobs". */
export function successFactorsTotal(html: string): number | null {
  const m =
    /paginationLabel[\s\S]{0,300}?of\s*<b>\s*([\d.,\s]+?)\s*<\/b>/i.exec(html) ??
    /Results\s+\d+\s+to\s+\d+\s+of\s+([\d.,]+)/i.exec(html) ??
    /tile-search-results-label[^>]*>\s*Showing\s+\d+\s+to\s+\d+\s+of\s+([\d.,]+)/i.exec(html);
  return m ? Number(m[1]!.replace(/[,.\s]/g, "")) : null;
}

const firstOf = (piece: string, patterns: RegExp[]): string => {
  for (const p of patterns) {
    const m = p.exec(piece);
    if (m) return plain(m[1] ?? "");
  }
  return "";
};

/** "Dec 11, 2026" or "11 Dec 2026", as the site shows a job's date. */
function shownDate(text: string): Date | null {
  const d = text.trim() ? new Date(`${text.trim()} UTC`) : null;
  return d && !Number.isNaN(d.getTime()) && d.getUTCFullYear() > 2000 ? d : null;
}

/** The jobs on one search page, in either layout the sites use: table rows or tiles. */
export function parseSuccessFactorsPage(html: string, host: string): FeedJob[] {
  const jobs = new Map<string, FeedJob>();
  const pieces = html.split(/<tr\b[^>]*class="data-row[^"]*"|<li\b[^>]*class="job-tile\b/i).slice(1);
  for (const piece of pieces) {
    const tag = /<a\b[^>]*\bjobTitle-link\b[^>]*>/i.exec(piece);
    if (!tag) continue;
    const href = attr(tag[0], "href");
    const id = /\/job\/[^"?#]*?\/(\d+)\/?$/.exec(href)?.[1];
    const title = plain(piece.slice(tag.index + tag[0].length).split(/<\/a>/i)[0] ?? "");
    if (!id || title === "" || jobs.has(id)) continue;
    const location = firstOf(piece, [/class="jobLocation"[^>]*>([\s\S]*?)<\/span>/i, /id="[^"]*-section-location-value"[^>]*>([\s\S]*?)<\/div>/i]);
    const posted = firstOf(piece, [/class="jobDate[^"]*"[^>]*>([\s\S]*?)<\/span>/i, /id="[^"]*-section-date-value"[^>]*>([\s\S]*?)<\/div>/i]);
    const department = firstOf(piece, [/class="jobDepartment"[^>]*>([\s\S]*?)<\/span>/i, /id="[^"]*-section-dept-value"[^>]*>([\s\S]*?)<\/div>/i]);
    jobs.set(id, {
      externalId: id,
      title,
      url: new URL(href, `https://${host}/`).toString(),
      location,
      remote: mentionsRemote(location, title),
      department: department || null,
      postedAt: shownDate(posted),
      description: null,
      hadHiddenText: false,
      pay: null,
    });
  }
  return [...jobs.values()];
}

const searchUrl = (host: string, start: number): string =>
  `https://${host}/search/?q=&sortColumn=referencedate&sortDirection=desc&startrow=${start}`;

export async function readSuccessFactors(token: string, signal: AbortSignal): Promise<Board | null> {
  const classic = CLASSIC.exec(token.trim());
  if (classic) {
    const [, host, company] = classic;
    const page = await request(
      `https://${host!.toLowerCase()}/career?company=${encodeURIComponent(company!)}&career_ns=job_listing_summary&resultType=XML`,
      signal,
      { ...POLITE, accept: "application/xml" },
    );
    return page.status === 200 ? parseSuccessFactorsXml(page.text, host!.toLowerCase(), company!) : null;
  }
  const host = token.trim().toLowerCase();
  if (!HOSTED.test(host)) return null;
  const jobs = new Map<string, FeedJob>();
  let total = 0;
  let companyName: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = await request(searchUrl(host, page * PAGE), signal, { ...POLITE, accept: "text/html" });
    const stated = answer.status === 200 ? successFactorsTotal(answer.text) : null;
    const found = answer.status === 200 ? parseSuccessFactorsPage(answer.text, host) : [];
    if (stated === null && found.length === 0) {
      if (page === 0) return null;
      // A site that states no total ends with an empty page; one that does should not run out early.
      if (answer.status === 200 && total === Number.POSITIVE_INFINITY) return { companyName, jobs: [...jobs.values()] };
      throw new PartialBoardError(`successfactors ${host}: page ${page} answered ${answer.status}`);
    }
    if (page === 0) {
      total = stated ?? (found.length >= PAGE ? Number.POSITIVE_INFINITY : found.length);
      companyName = ownerFromTitle(/<title[^>]*>([^<]*)<\/title>/i.exec(answer.text)?.[1] ?? "");
    }
    const before = jobs.size;
    for (const job of found) jobs.set(job.externalId, job);
    if (jobs.size === before || jobs.size >= total) return { companyName, jobs: [...jobs.values()] };
  }
  throw new PartialBoardError(`successfactors ${host}: more than ${MAX_PAGES * PAGE} jobs, so it is not read; part of a board would close the jobs it left out`);
}

/** A hosted job page marks its text with schema.org's description property. */
export function successFactorsJobText(html: string): JobText | null {
  const element = elementAt(html, /itemprop="description"/i);
  if (!element) return null;
  const { text, hadHiddenText } = htmlToText(element);
  if (text.trim() === "") return null;
  const posted = /itemprop="datePosted"[^>]*content="([^"]+)"/i.exec(html)?.[1];
  const industry = /itemprop="industry"[^>]*>([\s\S]*?)</i.exec(html)?.[1];
  return { description: text, hadHiddenText, department: plain(industry ?? "") || null, postedAt: date(posted) };
}

export async function successFactorsText(url: string, signal: AbortSignal): Promise<JobText | null> {
  if (!/^https:\/\/[a-z0-9.-]+\/job\/[^?#]+\/\d+\/?$/i.test(url)) return null;
  const page = await request(url, signal, { ...POLITE, accept: "text/html" });
  return page.status === 200 ? successFactorsJobText(page.text) : null;
}
