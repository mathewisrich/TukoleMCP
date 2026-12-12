import { readFile } from "node:fs/promises";
import path from "node:path";
import { DATA } from "../data.ts";
import { checkAddress, NotReadable } from "../safety/addresses.ts";
import type { Home } from "../store/home.ts";
import type { NewJob, StoredJob } from "../store/store.ts";
import { applyUrl } from "./apply-url.ts";
import type { AtsKind } from "./ats.ts";
import { boardsIn } from "./board-urls.ts";
import { jobText, NEEDS_TEXT_REQUEST, readBoard } from "./feeds.ts";
import { jobPostingData, MAX_PAGE_BYTES, plain, postingOwner, postingText, request, str } from "./feeds/http.ts";
import { hitIds, nameFromToken } from "./live/boards.ts";
import { liveDeps } from "./live/deps.ts";
import { findJobs } from "./live/search.ts";
import type { LiveDeps, LiveJob, LiveRequest, LiveResult } from "./live/types.ts";
import { passes } from "./filters.ts";
import { extractFacts, htmlToText } from "./text.ts";
import { escapeRegExp } from "../strings.ts";

/**
 * Finding jobs live, from the companies' own boards. There is no central store of jobs: the boards are read when
 * the user asks, and what is found is kept only in the user's own folder.
 */

// ------------------------------------------------------------------ live search

/** What find_jobs calls: the live search with the real world behind it, or a recorded answer in tests. */
export type FindLive = (request: LiveRequest, signal: AbortSignal) => Promise<LiveResult>;

/** What the live search reads: the boards Tukole knows, the free listing feeds, and web search when a key is set. */
export function searchDeps(home: Home, env: NodeJS.ProcessEnv): LiveDeps {
  return liveDeps({
    boardsDir: DATA.boardsDir,
    companiesFile: DATA.companiesFile,
    // The cache lives only in the user's folder, and deleting it is always safe.
    cacheDir: path.join(home.cacheDir, "live"),
    env: { TAVILY_API_KEY: env["TAVILY_API_KEY"], EXA_API_KEY: env["EXA_API_KEY"] },
  });
}

export function realFinder(home: Home, env: NodeJS.ProcessEnv): FindLive {
  const deps = searchDeps(home, env);
  // findJobs keeps to its own deadline (25 seconds by default) and takes no signal.
  return async (request) => findJobs(request, deps);
}

/** A recorded set of jobs and posting texts, for tests and for trying Tukole without the network. */
export interface OfflineJobs {
  jobs: LiveJob[];
  /** Posting text by job address. */
  postings?: Record<string, string>;
}

/** Answers from a recorded file: the same filters a person would expect, applied plainly. */
export function offlineFinder(data: OfflineJobs, now: () => Date): FindLive {
  return async (request) => {
    const words = (request.query ?? "").toLowerCase().split(/\s+/).filter((w) => w.length >= 2 && !/^(jobs?|roles?|remote|this|week|the|and|for|in|at)$/.test(w));
    const has = (text: string, list: readonly string[] | undefined): boolean => !list?.length || list.some((w) => new RegExp(`(?<![a-z0-9])${escapeRegExp(w.toLowerCase())}(?![a-z0-9])`, "i").test(text));
    // The posting's own phrases, read from the recorded posting text.
    const says = (url: string, phrases: readonly string[] | undefined): boolean => passes(data.postings?.[url] ?? "", { phrases: phrases ?? [], notPhrases: [] });
    const jobs = data.jobs.filter((j) => {
      const posted = j.postedAt ? new Date(j.postedAt).getTime() : null;
      const ageDays = posted === null ? null : (now().getTime() - posted) / 86_400_000;
      return (
        (words.length === 0 || words.some((w) => `${j.title} ${j.company}`.toLowerCase().includes(w))) &&
        has(j.title, request.titleHas) &&
        !(request.titleLacks?.length && has(j.title, request.titleLacks)) &&
        (!request.companies?.length || request.companies.some((c) => j.company.toLowerCase().includes(c.toLowerCase()))) &&
        (!request.remote || j.remote) &&
        (!request.location || j.location.toLowerCase().includes(request.location.toLowerCase())) &&
        (request.postedWithinDays === undefined || (ageDays !== null && ageDays <= request.postedWithinDays)) &&
        (request.olderThanDays === undefined || (ageDays !== null && ageDays > request.olderThanDays)) &&
        (!request.minPay || (j.pay?.currency === "USD" && j.pay.max >= request.minPay)) &&
        (!request.sponsorsVisa || j.flags.includes("sponsors_visa") || (j.flags.includes("welcomes_opt_cpt") && !j.flags.includes("no_sponsorship"))) &&
        (!request.welcomesOptCpt || j.flags.includes("welcomes_opt_cpt")) &&
        (!request.excludeCitizenOnlyAndNoSponsorship || !j.flags.some((f) => ["citizenship", "clearance", "citizen_or_pr", "no_sponsorship"].includes(f))) &&
        (!request.postingHas?.length || says(j.url, request.postingHas)) &&
        !(request.postingLacks?.length && says(j.url, request.postingLacks))
      );
    });
    const limited = jobs.slice(0, Math.min(request.limit ?? 20, 50));
    return {
      jobs: limited,
      understood: {
        words: request.query ?? "", roles: [], fields: [], domains: [], topics: [], topicsAny: false, level: null, companies: request.companies ?? [], companyHints: [],
        titleHas: request.titleHas ?? [], titleLacks: request.titleLacks ?? [], location: request.location ?? null, remote: request.remote ?? false, remoteOpenTo: null,
        postedWithinDays: request.postedWithinDays ?? null, olderThanDays: request.olderThanDays ?? null, minPay: request.minPay ?? null,
        payCurrency: request.minPay ? "USD" : null,
        sponsorsVisa: request.sponsorsVisa ?? false, welcomesOptCpt: request.welcomesOptCpt ?? false,
        excludeCitizenOnlyAndNoSponsorship: request.excludeCitizenOnlyAndNoSponsorship ?? false, postingHas: request.postingHas ?? [],
        postingLacks: request.postingLacks ?? [], limit: request.limit ?? 20, deadlineMs: 0,
      },
      stats: {
        ms: 0, deadlineMs: 0, boards: { planned: 0, read: 0, empty: 0, failed: 0, timedOut: 0, notReached: 0, skipped: 0 }, listings: { read: 0, failed: 0, timedOut: 0 },
        jobsSeen: data.jobs.length, postings: { read: 0, failed: 0, timedOut: 0 }, matched: jobs.length, searches: [], cacheHits: 0,
      },
      notes: ["Answered from a saved file of jobs (TUKOLE_OFFLINE_JOBS), not from the web."],
    };
  };
}

export async function loadOffline(file: string): Promise<OfflineJobs> {
  const data = JSON.parse(await readFile(file, "utf8")) as OfflineJobs;
  if (!Array.isArray(data.jobs)) throw new Error(`${file} has no "jobs" list`);
  return data;
}

/**
 * The longest a job's own words may be, as a page or a feed gives them. A page chooses its company and place, and
 * they reach every later reply about the job, so they are cut like the title.
 */
export const JOB_FIELD_MAX = { title: 200, company: 120, location: 200, postedAt: 40 } as const;
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** A job's title, company, place and posting date within JOB_FIELD_MAX. */
export function withinLimits<T extends { title: string; company: string; location: string; postedAt: string | null }>(job: T): T {
  return {
    ...job,
    title: cut(job.title, JOB_FIELD_MAX.title),
    company: cut(job.company, JOB_FIELD_MAX.company),
    location: cut(job.location, JOB_FIELD_MAX.location),
    postedAt: job.postedAt === null ? null : job.postedAt.slice(0, JOB_FIELD_MAX.postedAt),
  };
}

/** A job found live, as the store keeps it, with the posting's text when the search read it. */
export function fromLive(j: LiveJob): NewJob {
  const ats = j.source.kind === "board" ? j.source.ats : "manual";
  return withinLimits({
    title: j.title,
    company: j.company,
    location: j.location,
    remote: j.remote,
    url: j.url,
    applyUrl: j.source.kind === "listing" && j.source.applyUrl ? j.source.applyUrl : applyUrl(ats, j.url),
    postedAt: j.postedAt,
    payMin: j.pay?.min ?? null,
    payMax: j.pay?.max ?? null,
    payCurrency: j.pay?.currency ?? null,
    yearsRequired: j.yearsRequired,
    flags: [...j.flags],
    source: j.source.kind === "board" ? { kind: "board", ats: j.source.ats, token: j.source.token, externalId: j.source.externalId } : { kind: "listing", feed: j.source.feed },
    score: j.score,
    why: j.why,
    description: j.description ?? null,
  });
}

// ------------------------------------------------------------------ reading one posting

export interface Posting {
  text: string;
  hadHiddenText: boolean;
}

/** Reads a job's posting text, now. */
export type ReadPosting = (job: StoredJob, signal: AbortSignal) => Promise<Posting | null>;
/** Reads the job a link points to, now. */
export type ReadLink = (url: string, signal: AbortSignal) => Promise<NewJob & { description: string }>;

async function page(url: string, signal: AbortSignal, allowLocal: boolean): Promise<string> {
  // The address and every redirect from it are checked before they are asked for.
  // A page larger than MAX_PAGE_BYTES, once unpacked, is refused.
  const fetched = await request(url, signal, { accept: "text/html,application/xhtml+xml", checkAddresses: { allowLocal }, maxBytes: MAX_PAGE_BYTES });
  if (fetched.challenged) throw new NotReadable("the site asked for a browser check, which Tukole does not try to pass");
  if (fetched.status >= 400) throw new NotReadable(`the page answered ${fetched.status}`);
  return fetched.text;
}

/** A page from its <body> to its last </body>, or the whole page when it has no body or the body is never closed. */
function bodyOf(html: string): string {
  const start = html.search(/<body\b/i);
  if (start < 0) return html;
  let end = -1;
  for (const close of html.matchAll(/<\/body\s*>/gi)) if (close.index > start) end = close.index + close[0].length;
  return end < 0 ? html : html.slice(start, end);
}

/** The text of the first <name> element on a page, or "" when it has none or it is never closed. */
function firstText(html: string, name: string): string {
  const open = new RegExp(`<${name}(?=[\\s/>])`, "i").exec(html);
  const inside = open ? html.indexOf(">", open.index) + 1 : 0;
  if (inside <= 0) return "";
  const close = new RegExp(`</${name}\\s*>`, "gi");
  close.lastIndex = inside;
  const end = close.exec(html);
  return end ? plain(html.slice(inside, end.index)) : "";
}

function textOfPage(html: string): Posting {
  const posting = postingText(html);
  if (posting) return { text: posting.description, hadHiddenText: posting.hadHiddenText };
  // Scripts and styles are dropped by htmlToText; the site's menus, header and footer are left out too.
  const { text, hadHiddenText } = htmlToText(bodyOf(html), { drop: ["nav", "header", "footer"] });
  return { text, hadHiddenText };
}

export function realPostingReader(allowLocal: boolean): ReadPosting {
  return async (job, signal) => {
    if (job.source.kind === "board") {
      const { ats, token, externalId } = job.source;
      if (NEEDS_TEXT_REQUEST.has(ats as AtsKind)) {
        const got = await jobText(ats as AtsKind, token, { externalId, url: job.url }, signal);
        return got ? { text: got.description, hadHiddenText: got.hadHiddenText } : null;
      }
      const board = await readBoard(ats as AtsKind, token, signal);
      const found = board?.jobs.find((j) => j.externalId === externalId || j.url === job.url);
      if (found?.description) return { text: found.description, hadHiddenText: found.hadHiddenText };
    }
    return textOfPage(await page(job.url, signal, allowLocal));
  };
}

export function offlinePostingReader(data: OfflineJobs): ReadPosting {
  return async (job) => {
    const text = data.postings?.[job.url];
    return text === undefined ? null : { text, hadHiddenText: false };
  };
}

/** A job from a link the user gave: read from its board when the link is on one, or from the page itself. */
export function realLinkReader(allowLocal: boolean): ReadLink {
  return async (url, signal) => {
    checkAddress(url, allowLocal);
    const [found] = boardsIn([url]);
    if (found) {
      const [ats, token] = found;
      const board = await readBoard(ats, token, signal).catch(() => null);
      const ids = new Set(hitIds(url));
      const job = board?.jobs.find((j) => ids.has(j.externalId) || j.url.replace(/[?#].*$/, "") === url.replace(/[?#].*$/, ""));
      if (board && job) {
        const description = job.description ?? (await jobText(ats, token, { externalId: job.externalId, url: job.url }, signal).catch(() => null))?.description ?? "";
        const facts = extractFacts(description, job.hadHiddenText);
        const pay = job.pay ?? facts.pay;
        return {
          title: job.title,
          company: board.companyName ?? nameFromToken(ats, token),
          location: job.location,
          remote: job.remote,
          url: job.url,
          applyUrl: applyUrl(ats, job.url),
          postedAt: job.postedAt?.toISOString() ?? null,
          payMin: pay?.min ?? null,
          payMax: pay?.max ?? null,
          payCurrency: pay?.currency ?? null,
          yearsRequired: facts.yearsRequired,
          flags: facts.flags,
          source: { kind: "board", ats, token, externalId: job.externalId },
          score: null,
          why: [],
          description,
        };
      }
    }
    const html = await page(url, signal, allowLocal);
    const data = jobPostingData(html);
    const { text, hadHiddenText } = textOfPage(html);
    const title = str(data?.["title"]) || firstText(html, "h1") || firstText(html, "title");
    if (!data && text.length < 200) throw new NotReadable("that page does not read as a job posting");
    const host = new URL(url).hostname.replace(/^www\./, "");
    const place = data?.["jobLocation"];
    const address = (Array.isArray(place) ? place[0] : place) as Record<string, unknown> | undefined;
    const where = address ? [str((address["address"] as Record<string, unknown> | undefined)?.["addressLocality"]), str((address["address"] as Record<string, unknown> | undefined)?.["addressRegion"])].filter(Boolean).join(", ") : "";
    const facts = extractFacts(text, hadHiddenText);
    return withinLimits<NewJob & { description: string }>({
      title: title || "(untitled posting)",
      company: postingOwner(data).name ?? host,
      location: where,
      remote: str(data?.["jobLocationType"]).toUpperCase() === "TELECOMMUTE" || /\bremote\b/i.test(`${where} ${title}`),
      url,
      applyUrl: applyUrl("manual", url),
      postedAt: str(data?.["datePosted"]) || null,
      payMin: facts.pay?.min ?? null,
      payMax: facts.pay?.max ?? null,
      payCurrency: facts.pay?.currency ?? null,
      yearsRequired: facts.yearsRequired,
      flags: facts.flags,
      source: { kind: "link" },
      score: null,
      why: [],
      description: text,
    });
  };
}

/** Reads links from the recorded file only: a link not in it is refused, so tests never reach the network. */
export function offlineLinkReader(data: OfflineJobs, allowLocal: boolean): ReadLink {
  return async (url) => {
    checkAddress(url, allowLocal);
    const job = data.jobs.find((j) => j.url === url);
    const text = data.postings?.[url];
    if (!job && text === undefined) throw new NotReadable("that link is not in the saved file of jobs");
    const facts = extractFacts(text ?? "");
    const base: NewJob = job
      ? fromLive(job)
      : { title: "(posting)", company: new URL(url).hostname, location: "", remote: false, url, applyUrl: url, postedAt: null, payMin: null, payMax: null, payCurrency: null, yearsRequired: null, flags: facts.flags, source: { kind: "link" }, score: null, why: [] };
    return { ...base, description: text ?? "" };
  };
}
