import { mentionsRemote, PartialBoardError, plain, postingText, request } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";
import { escapeRegExp } from "../../strings.ts";

/**
 * iCIMS career sites ({token}.icims.com, the token is usually "careers-{company}").
 * iCIMS has no public feed, so its own job search is read, in the plain form
 * it serves to embed in a company's site (in_iframe=1), page by page. Each
 * job's page carries its text as schema.org data.
 */

const MAX_PAGES = 100;
/** Each search page is a full web page; one every half second per site. */
const POLITE = { gapMs: 500 };

/** "US-VA-Reston | US-TX-Houston" → "US, VA, Reston; US, TX, Houston". */
export function icimsPlaces(text: string): string {
  return plain(text)
    .split("|")
    .map((part) => {
      const m = /^([A-Z]{2,3})-([A-Z]{2})-(.+)$/.exec(part.trim());
      return m ? `${m[1]}, ${m[2]}, ${m[3]!.trim()}` : part.trim();
    })
    .filter(Boolean)
    .join("; ");
}

/** iCIMS shows a posting's date as "11/3/2026 2:50 PM"; the day is kept. */
function icimsDate(text: string): Date | null {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[3]!, +m[1]! - 1, +m[2]!));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function parseIcims(html: string, token: string): { jobs: FeedJob[]; pages: number } {
  const link = new RegExp(`href="(https://${escapeRegExp(token)}\\.icims\\.com/jobs/(\\d+)/[^"?]*/job)[^"]*"([^>]*)>([\\s\\S]*?)</a>`, "gi");
  // Most iCIMS sites show each job as a card holding its place, date and fields; without cards only the links are read.
  const cards = html.split(/<li\b[^>]*class="[^"]*iCIMS_JobCardItem[^"]*"[^>]*>/i);
  const hasCards = cards.length > 1;
  const pieces = hasCards ? cards.slice(1) : [html];
  const jobs = new Map<string, FeedJob>();
  for (const piece of pieces) {
    const links = [...piece.matchAll(link)];
    for (const m of hasCards ? links.slice(0, 1) : links) {
      const id = m[2]!;
      if (jobs.has(id)) continue;
      const heading = /<h\d[^>]*>([\s\S]*?)<\/h\d>/i.exec(m[4] ?? "")?.[1];
      const titleAttr = /title="(?:\d+\s*-\s*)?([^"]*)"/i.exec(m[3] ?? "")?.[1] ?? "";
      const title = plain(heading ?? titleAttr);
      const card = hasCards ? piece : "";
      const location = icimsPlaces(/Job Locations?\s*<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/i.exec(card)?.[1] ?? "");
      const posted = /Posted Date\s*<\/span>\s*<span[^>]*title="([^"]+)"/i.exec(card)?.[1] ?? "";
      let department: string | null = null;
      for (const field of card.matchAll(/<dt[^>]*>([\s\S]*?)<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/gi)) {
        if (/categor|department|function/i.test(plain(field[1] ?? ""))) department = plain(field[2] ?? "") || null;
      }
      jobs.set(id, {
        externalId: id,
        title,
        url: m[1]!,
        location,
        remote: mentionsRemote(location, title),
        department,
        postedAt: icimsDate(posted),
        description: null,
        hadHiddenText: false,
        pay: null,
      });
    }
  }
  const pages = Number(/Page\s+\d+\s+of\s+(\d+)/i.exec(html)?.[1]) || 1;
  return { jobs: [...jobs.values()].filter((j) => j.title !== ""), pages };
}

const searchUrl = (token: string, page: number): string =>
  `https://${token}.icims.com/jobs/search?ss=1&in_iframe=1${page > 0 ? `&pr=${page}` : ""}`;

export async function readIcims(token: string, signal: AbortSignal): Promise<Board | null> {
  if (!/^[a-z0-9-]+$/i.test(token)) return null;
  const jobs = new Map<string, FeedJob>();
  let pages = 1;
  for (let page = 0; page < Math.min(pages, MAX_PAGES); page++) {
    const answer = await request(searchUrl(token, page), signal, { ...POLITE, accept: "text/html" });
    // Some sites send their iCIMS address on to the company's own site: that is not an iCIMS board to read.
    const stayed = new URL(answer.url).hostname.toLowerCase() === `${token.toLowerCase()}.icims.com`;
    if (answer.status !== 200 || !stayed) {
      if (page === 0) return null;
      throw new PartialBoardError(`icims ${token}: page ${page} answered ${answer.status}`);
    }
    const read = parseIcims(answer.text, token);
    if (page === 0) pages = read.pages;
    const before = jobs.size;
    for (const job of read.jobs) jobs.set(job.externalId, job);
    if (jobs.size === before) break;
  }
  return { companyName: null, jobs: [...jobs.values()] };
}

const pageOf = (url: string): string => `${url}${url.includes("?") ? "&" : "?"}in_iframe=1`;

export async function icimsText(url: string, signal: AbortSignal): Promise<JobText | null> {
  if (!/^https:\/\/[a-z0-9-]+\.icims\.com\/jobs\/\d+\//i.test(url)) return null;
  const page = await request(pageOf(url), signal, { ...POLITE, accept: "text/html" });
  return page.status === 200 ? postingText(page.text) : null;
}
