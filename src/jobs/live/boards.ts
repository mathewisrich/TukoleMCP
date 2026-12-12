import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { ATS_KINDS, type AtsKind } from "../ats.ts";
import { boardsIn } from "../board-urls.ts";
import type { SearchResult } from "../../web/search.ts";
import type { Plan } from "./query.ts";
import type { Origin } from "./types.ts";

/**
 * Which company boards to read for a request. They come from the list of
 * boards Tukole ships (data/boards/*.jsonl, one board per line with its
 * last known state), the companies it knows (data/companies.json, with
 * tags), and the job pages a web search found.
 */

/** Job systems not read live: "manual" is a job brought in by a link, with no board behind it. Data: add one to leave it alone. */
export const SKIP_LIVE: ReadonlySet<AtsKind> = new Set<AtsKind>(["manual"]);

/**
 * Job systems searched for a request's words, a few pages deep, rather than read in full: Workday turns quick
 * readers away (feeds/workday.ts), and Eightfold and Avature boards can hold thousands of jobs, ten or twelve a page.
 * Reading them politely is slow, so a search does not wait for them unless the request points at their boards.
 */
export const SEARCHED: ReadonlySet<AtsKind> = new Set<AtsKind>(["workday", "eightfold", "avature"]);

/**
 * Where job pages live, for a web search limited to job boards. Two groups, so
 * the large systems most tech companies use do not crowd out the rest. No
 * LinkedIn, Indeed, Glassdoor or ZipRecruiter.
 */
export const SEARCH_DOMAINS: readonly (readonly string[])[] = [
  ["job-boards.greenhouse.io", "boards.greenhouse.io", "jobs.ashbyhq.com", "jobs.lever.co"],
  [
    "apply.workable.com", "jobs.smartrecruiters.com", "ats.rippling.com", "jobs.gem.com", "jobs.jobvite.com", "bamboohr.com", "breezy.hr",
    "pinpointhq.com", "recruitee.com", "teamtailor.com", "jobs.personio.com", "jobs.personio.de", "careers.kula.ai", "myworkdayjobs.com",
  ],
];

export interface SeedBoard {
  ats: AtsKind;
  token: string;
  name: string | null;
  jobs: number | null;
  /** ok, empty, missing, error or unchecked, as the last check found it. */
  status: string;
}

export interface SeedCompany {
  name: string;
  domain: string | null;
  tags: string[];
  boards: [AtsKind, string][];
}

export interface SeedIndex {
  boards: Map<string, SeedBoard>;
  /** Boards by their stated company name, squashed ("acmepay"). */
  byName: Map<string, SeedBoard[]>;
  /**
   * Boards with jobs, by each word of their name and their token ("one acre fund - kenya" under "kenya";
   * "moove-africa" under "africa"). Built once, so a query's words are looked up rather than searched for.
   */
  byWord: Map<string, SeedBoard[]>;
  companies: SeedCompany[];
  /** The candidate company a board was listed for. */
  companyByBoard: Map<string, SeedCompany>;
}

/** One board to read, and why. */
export interface BoardRef {
  ats: AtsKind;
  token: string;
  /** The company's name, from the list of boards or the candidate companies, when known. */
  name: string | null;
  tags: string[];
  jobs: number | null;
  priority: number;
  origins: Set<Origin>;
  /** Job ids a web search found on this board. */
  hitIds: Set<string>;
  why: string;
}

export const boardKey = (ats: AtsKind, token: string): string => `${ats}:${token.toLowerCase()}`;
export const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "");

const isAts = (value: string): value is AtsKind => (ATS_KINDS as readonly string[]).includes(value);

let memo: { stamp: string; index: SeedIndex } | null = null;

/** Reads the shipped lists. Kept in memory until one of the files changes. */
export async function loadSeed(boardsDir: string, companiesFile: string): Promise<SeedIndex> {
  const files = (await readdir(boardsDir).catch(() => [] as string[])).filter((f) => f.endsWith(".jsonl")).sort();
  const stamps = await Promise.all(
    [...files.map((f) => path.join(boardsDir, f)), companiesFile].map((file) => stat(file).then((s) => `${file}:${s.mtimeMs}:${s.size}`, () => `${file}:none`)),
  );
  const stamp = stamps.join("|");
  if (memo && memo.stamp === stamp) return memo.index;

  const boards = new Map<string, SeedBoard>();
  const byName = new Map<string, SeedBoard[]>();
  const byWord = new Map<string, SeedBoard[]>();
  for (const file of files) {
    const ats = file.replace(/\.jsonl$/, "");
    // lever-eu and the like: a system the live readers do not read.
    if (!isAts(ats)) continue;
    const text = await readFile(path.join(boardsDir, file), "utf8").catch(() => "");
    for (const line of text.split("\n")) {
      if (!line.startsWith("{")) continue;
      let row: { slug?: unknown; name?: unknown; jobs?: unknown; status?: unknown };
      try {
        row = JSON.parse(line) as typeof row;
      } catch {
        continue;
      }
      if (typeof row.slug !== "string" || row.slug === "") continue;
      const board: SeedBoard = {
        ats,
        token: row.slug,
        name: typeof row.name === "string" && row.name.trim() !== "" ? row.name.trim() : null,
        jobs: typeof row.jobs === "number" ? row.jobs : null,
        status: typeof row.status === "string" ? row.status : "unchecked",
      };
      boards.set(boardKey(ats, board.token), board);
      if (board.name) {
        const key = squash(board.name);
        const named = byName.get(key);
        if (named) named.push(board);
        else byName.set(key, [board]);
      }
      if (hasJobs(board)) {
        const words = new Set([...wordsOf(board.name ?? ""), ...wordsOf(board.token), squash(board.name ?? board.token)]);
        for (const word of words) {
          // Two letters count: "ai" and "ml" in a token ("mistral.ai", "lelapa-ai") say what a company does.
          if (word.length < 2) continue;
          const list = byWord.get(word);
          if (list) list.push(board);
          else byWord.set(word, [board]);
        }
      }
    }
  }

  const companies: SeedCompany[] = [];
  const companyByBoard = new Map<string, SeedCompany>();
  try {
    const parsed = JSON.parse(await readFile(companiesFile, "utf8")) as { candidates?: unknown };
    for (const raw of Array.isArray(parsed.candidates) ? (parsed.candidates as Record<string, unknown>[]) : []) {
      if (typeof raw["name"] !== "string") continue;
      const company: SeedCompany = {
        name: raw["name"],
        domain: typeof raw["domain"] === "string" ? raw["domain"] : null,
        tags: Array.isArray(raw["tags"]) ? (raw["tags"] as unknown[]).filter((t): t is string => typeof t === "string") : [],
        boards: (Array.isArray(raw["boards"]) ? (raw["boards"] as unknown[]) : [])
          .filter((b): b is [string, string] => Array.isArray(b) && typeof b[0] === "string" && typeof b[1] === "string")
          .filter((b): b is [AtsKind, string] => isAts(b[0])),
      };
      companies.push(company);
      for (const [ats, token] of company.boards) companyByBoard.set(boardKey(ats, token), company);
    }
  } catch {
    // No candidate companies: the board list and the web search still work.
  }
  const index = { boards, byName, byWord, companies, companyByBoard };
  memo = { stamp, index };
  return index;
}

/** A name without a leading "The", squashed: "The New York Times" and "New York Times" are one name. */
const bareName = (name: string): string => squash(name.replace(/^the\s+/i, ""));

/**
 * The name of a company on the lists, when a word or a run of words ("Palo Alto Networks") is one. `listed` is true
 * for a candidate company (data/companies.json), which someone chose; a name only a board states may be a skill or a word.
 */
export function companyNamed(index: SeedIndex, words: string): { name: string; listed: boolean } | null {
  const key = squash(words);
  const bare = bareName(words);
  if (bare.length < 3) return null;
  const company = index.companies.find((c) => squash(c.name) === key || bareName(c.name) === bare || (c.domain !== null && squash(c.domain.split(".")[0] ?? "") === key));
  if (company) return { name: company.name, listed: true };
  const named = [key, bare, `the${bare}`].flatMap((k) => index.byName.get(k) ?? []).find((b) => hasJobs(b));
  return named?.name ? { name: named.name, listed: false } : null;
}

/** A candidate company's boards that the list of boards knows to have jobs. */
function knownBoards(index: SeedIndex, company: SeedCompany): SeedBoard[] {
  return company.boards.map(([ats, token]) => index.boards.get(boardKey(ats, token))).filter((b): b is SeedBoard => hasJobs(b) && !SKIP_LIVE.has(b!.ats));
}

/** Lower-case words of a name or a token. */
const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** A board's last known state says it is worth reading: it had jobs, or it has not been checked. */
const worthReading = (board: SeedBoard | undefined): boolean => !board || board.status === "ok" || board.status === "unchecked";
const hasJobs = (board: SeedBoard | undefined): boolean => board?.status === "ok" && (board.jobs ?? 0) > 0;

/**
 * Whether a board on the list of candidate companies is that company's. The list guesses a board for each job
 * system ("greenhouse:wave", "lever:wave"); when the board states another company's name, it is someone else's.
 */
function sameCompany(board: SeedBoard | undefined, company: SeedCompany): boolean {
  if (!board?.name) return true;
  const a = squash(board.name);
  const b = squash(company.name);
  return a === b || a.includes(b) || b.includes(a);
}

/** Boards picked for a request with at least this priority are waited for; below it they are read as time allows. */
export const TARGETED = 30;
const HINT_PRIORITY = 25;
/** The list to watch, when it is not waited for. */
const WATCH_PRIORITY = 20;
/** At most this many of the list's boards are waited for, the ones with the most jobs. */
const WATCH_WAITED = 80;
const HINT_BOARDS_PER_WORD = 30;
const HINT_BOARDS = 90;

/**
 * Boards from the lists for a plan, best first, at most `max` plus up to HINT_BOARDS more:
 * the companies asked for by name; candidate companies with a matching tag;
 * boards whose company name is one of the query's words; the candidate
 * companies as a whole, the user's own list of companies to watch; then,
 * below TARGETED, boards whose names say the asked-for field ("pay", "ai").
 */
export function pickSeedBoards(index: SeedIndex, plan: Plan, max: number): BoardRef[] {
  const picked = new Map<string, BoardRef>();
  const add = (ats: AtsKind, token: string, priority: number, why: string, company?: SeedCompany): void => {
    if (SKIP_LIVE.has(ats) || picked.size >= max) return;
    const key = boardKey(ats, token);
    const seed = index.boards.get(key);
    if (!worthReading(seed)) return;
    // The list of candidate companies guesses a board on each system. Once one of them is known to have jobs, the
    // guesses nobody has checked are left alone: most of them do not exist, and each would cost a request.
    if (!seed && company && knownBoards(index, company).length > 0) return;
    const claimed = company ?? index.companyByBoard.get(key);
    const listed = claimed && sameCompany(seed, claimed) ? claimed : undefined;
    const existing = picked.get(key);
    if (existing) {
      existing.priority = Math.max(existing.priority, priority);
      return;
    }
    // A board known to have jobs goes before one not checked yet; more jobs, a little earlier. The bonus never lifts
    // a board read as time allows into the ones waited for.
    const bonus = hasJobs(seed) ? 5 + Math.min(5, Math.floor((seed!.jobs ?? 0) / 40)) : 0;
    const ranked = priority < TARGETED ? Math.min(priority + bonus, TARGETED - 1) : priority + bonus;
    picked.set(key, {
      ats,
      token: seed?.token ?? token,
      name: listed?.name ?? seed?.name ?? null,
      tags: listed?.tags ?? [],
      jobs: seed?.jobs ?? null,
      priority: ranked,
      origins: new Set<Origin>(["boards"]),
      hitIds: new Set(),
      why,
    });
  };

  // 1. Companies asked for by name or by domain ("stripe.com"), then names in the query a board goes by.
  const asked = (want: string, priority: number): void => {
    const key = squash(want);
    const label = want.includes(".") ? (want.toLowerCase().split(".")[0] ?? key) : key;
    const tokens = [...new Set([key, squash(label), label.replace(/[^a-z0-9-]+/g, "-")])].filter((t) => t.length >= 2);
    for (const c of index.companies) {
      if (squash(c.name) === key || (c.domain !== null && squash(c.domain) === key) || (c.domain !== null && squash(c.domain.split(".")[0] ?? "") === squash(label))) {
        for (const [ats, token] of c.boards) add(ats, token, priority, `asked for ${c.name}`, c);
      }
    }
    for (const b of [...(index.byName.get(key) ?? []), ...(index.byName.get(squash(label)) ?? [])]) add(b.ats, b.token, priority, `asked for ${want}`);
    for (const ats of ATS_KINDS) {
      for (const token of tokens) {
        const b = index.boards.get(boardKey(ats, token));
        if (b) add(ats, b.token, priority - 5, `asked for ${want}`);
      }
    }
  };
  for (const want of plan.companies) asked(want, 100);
  // Companies asked for by name: other companies' boards cannot have their jobs.
  if (plan.companies.length > 0) return [...picked.values()].sort((a, b) => b.priority - a.priority);
  for (const hint of plan.companyHints) asked(hint, 85);

  // 2. Candidate companies with a matching tag, those with the most matching tags first.
  if (plan.tags.length > 0) {
    const tagged = index.companies
      .map((c) => ({ c, n: c.tags.filter((t) => plan.tags.includes(t)).length }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n);
    for (const { c, n } of tagged) for (const [ats, token] of c.boards) add(ats, token, 55 + 5 * n, `a ${c.tags.filter((t) => plan.tags.includes(t)).join(", ")} company`, c);
  }

  // 3. Boards whose name or token holds one of the query's words ("One Acre Fund - Kenya", "moove-africa"),
  // those with the most jobs first, a few per word.
  for (const word of plan.nameWords) {
    const key = word.includes(" ") ? squash(word) : word.toLowerCase();
    if (key.length < 4) continue;
    const found = (index.byWord.get(key) ?? []).filter((b) => !SKIP_LIVE.has(b.ats)).sort((a, b) => (b.jobs ?? 0) - (a.jobs ?? 0));
    for (const board of found.slice(0, 8)) add(board.ats, board.token, 50, `its name says "${board.name ?? board.token}"`);
  }

  // A job most often found outside tech companies (a nurse, a teacher, a store manager) names the kinds of employer
  // that have it, and no company tags: the boards with those names (5.) are waited for in place of the list to watch,
  // which is mostly tech companies.
  const employersFirst = plan.tags.length === 0 && plan.nameHints.length > 0;

  // 4. The candidate companies, as the user's list to watch: known boards with jobs first. The biggest are waited
  // for when the request names no field; when it does, its companies (2.) are, and the rest of the list is read as
  // time allows. So is a board that is searched rather than read, which is slow to read politely.
  {
    const rest = index.companies
      .flatMap((c) => c.boards.map(([ats, token]) => ({ c, ats, token, seed: index.boards.get(boardKey(ats, token)) })))
      .filter((x) => hasJobs(x.seed))
      .sort((a, b) => (b.seed?.jobs ?? 0) - (a.seed?.jobs ?? 0));
    let waited = plan.tags.length === 0 && !employersFirst ? WATCH_WAITED : 0;
    for (const x of rest) {
      const wait = waited > 0 && !SEARCHED.has(x.ats);
      if (wait) waited--;
      add(x.ats, x.token, wait ? TARGETED : WATCH_PRIORITY, "on the list of companies to watch", x.c);
    }
  }

  // 5. Boards whose name or token has a word companies in the asked-for field often have: mid-sized boards with jobs.
  const before = picked.size;
  max = Math.min(max, picked.size) + HINT_BOARDS;
  for (const hint of plan.nameHints) {
    const found = (index.byWord.get(hint.toLowerCase()) ?? [])
      .filter((b) => !SKIP_LIVE.has(b.ats) && (b.jobs ?? 0) >= 3 && (b.jobs ?? 0) <= 800)
      .sort((a, b) => (b.jobs ?? 0) - (a.jobs ?? 0));
    for (const board of found.slice(0, HINT_BOARDS_PER_WORD)) {
      if (picked.size - before >= HINT_BOARDS) break;
      add(board.ats, board.token, employersFirst && !SEARCHED.has(board.ats) ? TARGETED : HINT_PRIORITY, `its name says "${hint}"`);
    }
  }
  return [...picked.values()].sort((a, b) => b.priority - a.priority);
}

/** The id of the job a job page's address names, as the boards' own ids: path parts and Greenhouse's gh_jid. */
export function hitIds(url: string): string[] {
  try {
    const u = new URL(url);
    const ids = u.pathname.split("/").filter((part) => part.length >= 4 && !/^(?:jobs?|apply|application|careers?|embed|job_app|positions?|openings?|o|j)$/i.test(part));
    const gh = u.searchParams.get("gh_jid") ?? u.searchParams.get("token");
    // SmartRecruiters: "744000012345678-senior-engineer" names job 744000012345678.
    const lead = ids.map((part) => /^(\d{6,})-/.exec(part)?.[1]).filter((id): id is string => Boolean(id));
    return [...new Set([...ids, ...lead, ...(gh ? [gh] : [])])];
  } catch {
    return [];
  }
}

/** The boards a web search's results point to, each with the job ids it found there. Those on systems not read live are counted. */
export function boardsFromHits(results: readonly SearchResult[]): { boards: { ats: AtsKind; token: string; ids: string[] }[]; skipped: number } {
  const boards = new Map<string, { ats: AtsKind; token: string; ids: string[] }>();
  let skipped = 0;
  for (const result of results) {
    const [found] = boardsIn([result.url]);
    if (!found) continue;
    const [ats, token] = found;
    if (SKIP_LIVE.has(ats)) {
      skipped++;
      continue;
    }
    const key = boardKey(ats, token);
    const entry = boards.get(key) ?? { ats, token, ids: [] };
    entry.ids.push(...hitIds(result.url));
    boards.set(key, entry);
  }
  return { boards: [...boards.values()], skipped };
}

/** A readable company name from a board token: "acme-pay" → "Acme Pay", "careers-acme" → "Acme", Workday's "acme/wd5/careers" → "Acme". */
export function nameFromToken(ats: AtsKind, token: string): string {
  let base = token;
  if (ats === "workday") base = base.split(/[./]/)[0] ?? base;
  if (ats === "teamtailor") base = base.replace(/\.na$/i, "");
  if (ats === "icims") base = base.replace(/^(?:careers|jobs|uscareers|external|internal)-/i, "");
  if (/[A-Z]/.test(base) && !/[-_]/.test(base)) return base;
  return base
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((w) => (/^(?:ai|io|hq|us|uk|ml)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

/**
 * Job systems read widely when a search needs more than the boards picked for it: their list carries the postings'
 * text (Greenhouse's can, in one request), and most of their boards are software companies'. Data: one entry each.
 */
export const BROAD_SYSTEMS: readonly AtsKind[] = ["ashby", "greenhouse", "lever", "gem", "workable"];
/**
 * The size of board read widely. The largest boards on these systems are staffing firms, clinics and shops with
 * thousands of openings; the small ones rarely have the job asked for.
 */
const BROAD_MIN_JOBS = 8;
const BROAD_MAX_JOBS = 400;

let broadMemo: { index: SeedIndex; order: SeedBoard[] } | null = null;

/** Every board fit to be read widely, in the order to read them: by size within each system, systems in turn. */
function broadOrder(index: SeedIndex): SeedBoard[] {
  if (broadMemo?.index === index) return broadMemo.order;
  const lists = BROAD_SYSTEMS.map((ats) =>
    [...index.boards.values()]
      .filter((b) => b.ats === ats && hasJobs(b) && (b.jobs ?? 0) >= BROAD_MIN_JOBS && (b.jobs ?? 0) <= BROAD_MAX_JOBS)
      .sort((a, b) => (b.jobs ?? 0) - (a.jobs ?? 0)),
  );
  const order: SeedBoard[] = [];
  for (let i = 0; lists.some((list) => i < list.length); i++) for (const list of lists) if (list[i]) order.push(list[i]!);
  broadMemo = { index, order };
  return order;
}

/** Up to `max` boards to read widely, leaving out those already picked. Read last, and only while time remains. */
export function broadBoards(index: SeedIndex, max: number, picked: ReadonlySet<string>): BoardRef[] {
  const out: BoardRef[] = [];
  for (const board of broadOrder(index)) {
    if (out.length >= max) break;
    const key = boardKey(board.ats, board.token);
    if (picked.has(key) || SKIP_LIVE.has(board.ats)) continue;
    const listed = index.companyByBoard.get(key);
    const company = listed && sameCompany(board, listed) ? listed : undefined;
    out.push({
      ats: board.ats,
      token: board.token,
      name: company?.name ?? board.name,
      tags: company?.tags ?? [],
      jobs: board.jobs,
      priority: 10,
      origins: new Set<Origin>(["boards"]),
      hitIds: new Set(),
      why: "read widely, as time allowed",
    });
  }
  return out;
}
