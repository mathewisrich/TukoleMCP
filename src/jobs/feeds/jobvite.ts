import { htmlToText } from "../text.ts";
import { mentionsRemote, ownerFromTitle, PartialBoardError, plain, postingText, request } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";
import { escapeRegExp } from "../../strings.ts";

/**
 * Jobvite's hosted career pages (jobs.jobvite.com/{slug}/jobs). Jobvite has no
 * public feed, so the page itself is read: it lists open jobs grouped by
 * department, but cuts a large department short behind a "Show More" link;
 * then the full search ({slug}/search/?p=N) is read as well. Each job's own
 * page carries its text as schema.org data.
 */


/** "Bangalore ,\n Karnataka," → "Bangalore, Karnataka". */
const tidyPlace = (text: string): string =>
  plain(text)
    .replace(/\s+,/g, ",")
    .replace(/,(\s*,)+/g, ",")
    .replace(/^[,\s]+|[,\s]+$/g, "");

export function parseJobvite(html: string, token: string): Board {
  const anchor = new RegExp(`<a\\b[^>]*href="(?:https://jobs\\.jobvite\\.com)?/(?:careers/)?${escapeRegExp(token)}/job/([A-Za-z0-9]+)"[^>]*>([\\s\\S]*?)</a>`, "gi");
  const found = [...html.matchAll(anchor)];
  const headings = [...html.matchAll(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi)].map((m) => ({ at: m.index, text: plain(m[1] ?? "") }));
  const jobs = new Map<string, FeedJob>();
  found.forEach((m, i) => {
    const id = m[1]!;
    const before = html.slice(Math.max(0, m.index - 200), m.index);
    // The "hot jobs" box repeats jobs from the list below it.
    if (/jv-featured-job/.test(before) || jobs.has(id)) return;
    const inner = m[2] ?? "";
    const after = html.slice(m.index + m[0].length, found[i + 1]?.index ?? m.index + m[0].length + 2000);
    const nameCell = /class="[^"]*jv-job-list-name[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span|p)>/i.exec(inner)?.[1];
    const placeCell = /class="[^"]*jv-job-list-location[^"]*"[^>]*>([\s\S]*?)<\/(?:td|div|span|p)>/i.exec(inner + after)?.[1] ?? "";
    const title = plain(nameCell ?? inner).replace(/\s*\|\s*Req\s*#?\s*[\w-]+\s*$/i, "");
    const location = tidyPlace(placeCell);
    const department = headings.filter((h) => h.at < m.index).pop()?.text ?? null;
    jobs.set(id, {
      externalId: id,
      title,
      url: `https://jobs.jobvite.com/${token}/job/${id}`,
      location,
      remote: mentionsRemote(location, title),
      department: department || null,
      postedAt: null,
      description: null,
      hadHiddenText: false,
      pay: null,
    });
  });
  const pageTitle = /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  return { companyName: ownerFromTitle(pageTitle), jobs: [...jobs.values()].filter((j) => j.title !== "") };
}

/** The search's "1-50 of 165": the last job on this page and how many there are. */
export function jobviteRange(html: string): { to: number; of: number } | null {
  const m = /jv-pagination-text[^>]*>\s*\d+\s*-\s*(\d+)\s+of\s+(\d+)/i.exec(html);
  return m ? { to: Number(m[1]), of: Number(m[2]) } : null;
}

/**
 * Whether the list page leaves jobs out: a large group shows its first few
 * jobs and a "Show More" link to the search (?c=Engineering&p=0), and a long
 * list may page. A complete list page links to no search at all.
 */
export function jobviteCutShort(html: string, token: string): boolean {
  const more = new RegExp(`href="(?:https://jobs\\.jobvite\\.com)?/(?:careers/)?${escapeRegExp(token)}/search/?\\?`, "i");
  const range = jobviteRange(html);
  return more.test(html) || (range !== null && range.to < range.of);
}

/** Jobvite's search gives 50 jobs a page; enough pages for 5,000 jobs. */
const SEARCH_PAGES = 100;

export async function readJobvite(token: string, signal: AbortSignal): Promise<Board | null> {
  const slug = encodeURIComponent(token);
  const page = await request(`https://jobs.jobvite.com/${slug}/jobs`, signal, { accept: "text/html" });
  // A board that does not exist sends the visitor to Jobvite's help pages.
  if (page.status !== 200 || !page.url.toLowerCase().includes(`jobs.jobvite.com/${token.toLowerCase()}`)) return null;
  const board = parseJobvite(page.text, token);
  if (!jobviteCutShort(page.text, token)) return board;
  // The list page left jobs out, so the full search is read too, page by page, to its stated end.
  // The list page's jobs keep their department; the search does not state one.
  const jobs = new Map(board.jobs.map((job) => [job.externalId, job]));
  for (let p = 0; p < SEARCH_PAGES; p++) {
    const answer = await request(`https://jobs.jobvite.com/${slug}/search/?p=${p}`, signal, { gapMs: 250, accept: "text/html" });
    const range = answer.status === 200 ? jobviteRange(answer.text) : null;
    if (!range) throw new PartialBoardError(`jobvite ${token}: search page ${p} answered ${answer.status} without its place in the list`);
    for (const job of parseJobvite(answer.text, token).jobs) {
      if (!jobs.has(job.externalId)) jobs.set(job.externalId, { ...job, department: null });
    }
    if (range.to >= range.of) return { companyName: board.companyName, jobs: [...jobs.values()] };
  }
  throw new PartialBoardError(`jobvite ${token}: more than ${SEARCH_PAGES} search pages`);
}

/**
 * A job's text: from its schema.org data, or, on pages without it, from the
 * page's description block, which ends where the page's buttons begin.
 */
export function jobvitePageText(html: string): JobText | null {
  const structured = postingText(html);
  if (structured) return structured;
  const start = html.search(/class="[^"]*jv-job-detail-description/);
  if (start < 0) return null;
  const rest = html.slice(html.indexOf(">", start) + 1);
  const end = rest.search(/class="[^"]*jv-job-detail-bottom|<\/article>/);
  const { text, hadHiddenText } = htmlToText(end < 0 ? rest.slice(0, 40_000) : rest.slice(0, end));
  const description = text.replace(/\s*<\s*div\s*$/i, "").trim();
  return description === "" ? null : { description, hadHiddenText, department: null };
}

export async function jobviteText(url: string, signal: AbortSignal): Promise<JobText | null> {
  if (!/^https:\/\/jobs\.jobvite\.com\//.test(url)) return null;
  const page = await request(url, signal, { gapMs: 250, accept: "text/html" });
  return page.status === 200 ? jobvitePageText(page.text) : null;
}
