import type { AtsKind } from "../ats.ts";
import type { WebSearchFn } from "../../web/search.ts";
import type { Board, JobText } from "../feeds/types.ts";
import type { Listing } from "../listings.ts";
import type { JobFlag } from "../text.ts";

/**
 * Live job search: jobs read now from the companies' own boards, ranked and
 * returned. These are the shapes the find_jobs tool and the tests share.
 */

/** Where a job was found. */
export type Origin = "web" | "boards" | "listings";

/** Where the work is done. */
export type WorkPlace = "remote" | "hybrid" | "on-site";

/** What the user asked for. Every field is optional; `query` may carry the rest in plain words. */
export interface LiveRequest {
  /** Role and topic words, such as "AI engineer" or "speech recognition". Plain-word filters in it ("remote", "posted this week", "$180k+") are read too. */
  query?: string;
  /** Only titles with at least one of these words. */
  titleHas?: string[];
  /** Leave out titles with any of these words. */
  titleLacks?: string[];
  /** Only these companies (names, board tokens or domains). */
  companies?: string[];
  /** A city, state or country. */
  location?: string;
  /** true: only remote jobs, as workPlace "remote". false: no remote filter, even when the query says remote. */
  remote?: boolean;
  /** Where the work is done. Wins over remote and over the query's words. */
  workPlace?: WorkPlace;
  /**
   * Where the user lives, from their facts file ("Chicago, IL"). With remote and no location, remote jobs are kept
   * when open to people in its country, or anywhere; "anywhere" in the query lifts that. Never sent to a web search.
   */
  home?: string;
  postedWithinDays?: number;
  olderThanDays?: number;
  /** Yearly pay in US dollars that the top of the stated range must reach. Jobs that state no pay are left out. */
  minPay?: number;
  /** The posting says it sponsors work visas, or welcomes OPT or CPT without saying no to sponsorship. */
  sponsorsVisa?: boolean;
  /** The posting says students on OPT, STEM OPT or CPT are welcome. */
  welcomesOptCpt?: boolean;
  /** Leave out postings that say no sponsorship, or ask for US citizenship, a green card or a clearance. */
  excludeCitizenOnlyAndNoSponsorship?: boolean;
  /** Only postings that say one of these phrases ("four-day week", "interview * with AI"; see filters.ts). */
  postingHas?: string[];
  /** Leave out postings that say any of these phrases. */
  postingLacks?: string[];
  /** How many jobs to return. Default 20, at most 50. */
  limit?: number;
  /** How long to look, in milliseconds. Default 25 000, at most 60 000. */
  deadlineMs?: number;
  /** Skip the cache on this machine and read everything again. */
  fresh?: boolean;
  /** Which sources to use. Default all three. */
  sources?: Origin[];
}

export type Pay = { min: number; max: number; currency: string };

/** One job found live. Only facts the board or the posting states; nothing is guessed. */
export interface LiveJob {
  title: string;
  company: string;
  location: string;
  remote: boolean;
  /** The job's own page on the company's board (or on the listing site, which asks for the link). */
  url: string;
  postedAt: string | null;
  pay: Pay | null;
  yearsRequired: number | null;
  /** What the posting says, as text.ts reads it. Empty when the posting text was not read. */
  flags: JobFlag[];
  /** False when only the board's list was read, so the posting's own words were not checked. */
  postingRead: boolean;
  /**
   * The posting's text when the search read it (from a board's list, a listing feed, or one request per job), kept
   * with the job so it is not fetched again: some sites turn a direct visit away. Hidden text taken out of it shows
   * as the "hidden_text" flag.
   */
  description?: string;
  /** For a listing, applyUrl is the feed's own link to apply by, when it asks that one be used unchanged. */
  source: { kind: "board"; ats: AtsKind; token: string; externalId: string } | { kind: "listing"; feed: string; applyUrl?: string };
  foundBy: Origin[];
  score: number;
  /** Why it ranks where it does, in plain words. */
  why: string[];
  /** The asked-for words found in its title or posting. */
  matched: string[];
}

/** What the request was read as, after the plain-word filters in the query were taken out. */
export interface Understood {
  words: string;
  roles: string[];
  fields: string[];
  domains: string[];
  topics: string[];
  topicsAny: boolean;
  level: string | null;
  companies: string[];
  /** Names in the query that are also a board's name: read first, not required. */
  companyHints: string[];
  titleHas: string[];
  titleLacks: string[];
  location: string | null;
  /** Only remote jobs. */
  remote: boolean;
  /** Where the work may be done ("remote", "hybrid or on-site"). Left out when any place will do. */
  workPlace?: string;
  /** Remote jobs were kept when open to people in this country, or anywhere. Null when any remote job would do. */
  remoteOpenTo: string | null;
  /** With no place asked for, jobs were kept to this country (in it, or remote and open to people there). */
  keptTo?: string | null;
  postedWithinDays: number | null;
  olderThanDays: number | null;
  minPay: number | null;
  /** The currency minPay is in ("USD", "GBP"); null when no pay was asked for. */
  payCurrency: string | null;
  sponsorsVisa: boolean;
  welcomesOptCpt: boolean;
  excludeCitizenOnlyAndNoSponsorship: boolean;
  postingHas: string[];
  postingLacks: string[];
  limit: number;
  deadlineMs: number;
}

export interface LiveStats {
  ms: number;
  deadlineMs: number;
  /**
   * planned: boards picked for this request. read: answered with a list (empty ones too). failed: no answer or no
   * such board. timedOut: still being read at the deadline. notReached: still waiting their turn at the deadline,
   * or not needed once enough jobs were found. skipped: left alone (a job system that stopped answering, or one
   * that asked Tukole to slow down).
   */
  boards: { planned: number; read: number; empty: number; failed: number; timedOut: number; notReached: number; skipped: number };
  listings: { read: number; failed: number; timedOut: number };
  jobsSeen: number;
  postings: { read: number; failed: number; timedOut: number };
  matched: number;
  searches: { provider: string | null; query: string; results: number; boards: number; cached: boolean }[];
  cacheHits: number;
}

export interface LiveResult {
  jobs: LiveJob[];
  understood: Understood;
  stats: LiveStats;
  notes: string[];
  /**
   * True when companies were asked for by name and none of their job boards could be read. No jobs then says nothing
   * about what they have open; the notes say why each could not be read.
   */
  askedUnread?: true;
}

export type ListingFeed = readonly [name: string, read: (words: string, signal: AbortSignal) => Promise<Listing[]>];

/** What live search uses to reach the world: the real readers, or recorded answers in tests. */
export interface LiveDeps {
  /**
   * Reads a board. `withText` asks for the postings' text in the same answer when the job system can give it
   * (Greenhouse can, with one larger request), so fewer requests are needed per board. `words` asks a job system
   * that is searched rather than read in full (Workday, Eightfold, Avature) for the jobs that match them.
   */
  readBoard(ats: AtsKind, token: string, signal: AbortSignal, options?: { withText?: boolean; words?: string }): Promise<Board | null>;
  jobText(ats: AtsKind, token: string, job: { externalId: string; url: string }, signal: AbortSignal): Promise<JobText | null>;
  /** Null when no search key is saved. */
  webSearch: WebSearchFn | null;
  listings: readonly ListingFeed[];
  /** The list of company boards Tukole ships (data/boards) and the companies it knows (data/companies.json). */
  boardsDir: string;
  companiesFile: string;
  /** A folder for the cache on this machine, or null for none. */
  cacheDir: string | null;
  now(): Date;
  /** The most boards one search reads. Default 450. */
  maxBoards?: number;
  /** Told of every web search made. */
  onSearch?(query: string, provider: string | null, results: number): void;
}
