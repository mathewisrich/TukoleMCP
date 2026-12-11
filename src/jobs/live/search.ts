import type { AtsKind } from "../ats.ts";
import { guessTokens } from "../board-urls.ts";
import { BusyError, ChallengedError } from "../feeds/http.ts";
import type { SearchResult } from "../../web/search.ts";
import type { Board, FeedJob, JobText } from "../feeds/types.ts";
import type { Listing } from "../listings.ts";
import type { ScoreProfile } from "../score.ts";
import {
  boardKey,
  boardsFromHits,
  broadBoards,
  companyNamed,
  loadSeed,
  nameFromToken,
  pickSeedBoards,
  SEARCH_DOMAINS,
  SEARCHED,
  SKIP_LIVE,
  squash,
  TARGETED,
  type BoardRef,
  type SeedIndex,
} from "./boards.ts";
import { LiveCache } from "./cache.ts";
import { Limiter } from "./limiter.ts";
import { factsOf, judge, profileFor, rank, type Candidate, type Facts, type Verdict } from "./match.ts";
import { makePlan, type Plan } from "./query.ts";
import type { LiveDeps, LiveJob, LiveRequest, LiveResult, LiveStats, Origin } from "./types.ts";

/**
 * Live job search, "Exa for jobs": jobs read now from the companies' own
 * boards, filtered on what their postings say, ranked, and returned within a
 * deadline. Nothing is stored but an optional cache on this machine.
 *
 * Boards come from three places: a web search limited to job-board sites
 * (when a key is given), Tukole's list of company boards (data/boards) and
 * known companies, and the free listing feeds. While time remains, more
 * boards from the list are read widely. Reads run at once, at most four at a
 * time against one job system; when the deadline comes, what is done is
 * returned with a note naming what was not. Workday, quick to turn readers
 * away, gets two at a time and is searched for the request's words.
 */

/** At most this many requests at once against one job system, listing feed or search service. */
export const PER_HOST = 4;
/** At most this many at once against Workday, whose firewall is shared by all its sites. */
export const WORKDAY_AT_ONCE = 2;
const TOTAL = 24;
/** Time kept back from the deadline to rank and return. */
const MARGIN_MS = 300;
const DEFAULT_MAX_BOARDS = 450;
/** Boards picked from the list for a request (and up to 90 named for its field), before the wide reading. */
const SEED_BOARDS = 200;
/** Boards from web results. */
const HIT_BOARDS = 20;
/** Postings fetched one at a time (systems whose list has no text), per search and per board. */
const MAX_TEXTS = 160;
const MAX_TEXTS_PER_BOARD = 25;
/** A Greenhouse board up to this size is read with its postings' text in one request. */
const TEXT_IN_LIST_UP_TO = 1000;
/** Boards in a row that were on the list with jobs but did not answer, before a job system is left alone. */
const BREAKER = 4;
/** At most this many jobs from one company, unless companies were asked for. */
const PER_COMPANY = 4;

const PRIORITY = { asked: 100, hit: 90, listing: 70 } as const;

type BoardState = "queued" | "reading" | "read" | "empty" | "failed" | "skipped";

interface PlannedBoard {
  ref: BoardRef;
  state: BoardState;
  targeted: boolean;
  /** Seed's last count; a board that had jobs and now fails says the job system may be refusing. */
  hadJobs: boolean;
}

interface Task {
  kind: "board" | "text" | "listing" | "search";
  targeted: boolean;
  state: "queued" | "running" | "done";
  /** The board a board read is for: a wide read becomes targeted when a web result or a name points at its board. */
  board?: PlannedBoard;
}

interface Item {
  c: Candidate;
  url: string;
  source: LiveJob["source"];
  origins: Set<Origin>;
  verdict: Verdict;
  /** factsOf(c), worked out once. Undefined until needed. */
  facts: Facts | null | undefined;
  boardKey: string | null;
}

const hostOf = (ats: AtsKind): string => `ats:${ats}`;
const withDates = <T extends { postedAt?: Date | string | null }>(row: T): T =>
  row.postedAt && typeof row.postedAt === "string" ? { ...row, postedAt: new Date(row.postedAt) } : row;

class Run {
  readonly plan: Plan;
  readonly deps: LiveDeps;
  readonly index: SeedIndex;
  readonly now: Date;
  readonly started: number;
  readonly stop = new AbortController();
  readonly limiter = new Limiter(PER_HOST, TOTAL, { [hostOf("workday")]: WORKDAY_AT_ONCE });
  readonly cache: LiveCache | null;
  readonly profile: ScoreProfile;
  readonly sources: ReadonlySet<Origin>;
  readonly boards = new Map<string, PlannedBoard>();
  readonly items = new Map<string, Item>();
  readonly tasks = new Set<Task>();
  readonly failuresInARow = new Map<AtsKind, number>();
  readonly paused = new Set<AtsKind>();
  readonly notes: string[] = [];
  readonly textsPerBoard = new Map<string, number>();
  readonly stats: LiveStats;
  textsAsked = 0;
  textsOverBudget = 0;
  /** Web results on job systems not read live (SKIP_LIVE). */
  leftAloneHits = 0;
  /** Boards that asked Tukole to slow down or to pass a browser check, and were left alone. */
  readonly turnedAway = new Set<string>();
  stopReason: "deadline" | "enough" | "done" | null = null;
  /** What was still going when the search stopped. */
  stillReading: string[] = [];
  private wake: () => void = () => undefined;

  constructor(plan: Plan, deps: LiveDeps, index: SeedIndex, request: LiveRequest, started: number) {
    this.plan = plan;
    this.deps = deps;
    this.index = index;
    this.now = deps.now();
    this.started = started;
    this.cache = deps.cacheDir ? new LiveCache(deps.cacheDir, { reads: !request.fresh }) : null;
    this.profile = profileFor(plan);
    this.sources = new Set(request.sources && request.sources.length > 0 ? request.sources : (["web", "boards", "listings"] as const));
    this.stats = {
      ms: 0,
      deadlineMs: plan.deadlineMs,
      boards: { planned: 0, read: 0, empty: 0, failed: 0, timedOut: 0, notReached: 0, skipped: 0 },
      listings: { read: 0, failed: 0, timedOut: 0 },
      jobsSeen: 0,
      postings: { read: 0, failed: 0, timedOut: 0 },
      matched: 0,
      searches: [],
      cacheHits: 0,
    };
  }

  get stopped(): boolean {
    return this.stopReason !== null;
  }

  async go(): Promise<void> {
    const finished = new Promise<void>((resolve) => {
      this.wake = resolve;
    });
    const left = this.plan.deadlineMs - MARGIN_MS - (performance.now() - this.started);
    const timer = setTimeout(() => this.halt("deadline"), Math.max(0, left));
    try {
      if (this.sources.has("web")) {
        if (this.deps.webSearch) for (const domains of SEARCH_DOMAINS) this.search(domains);
        else this.notes.push("Web search is off: no Exa or Tavily key was given. Boards came from Tukole's list of company boards and the listing feeds.");
      }
      if (this.sources.has("boards")) {
        for (const ref of pickSeedBoards(this.index, this.plan, SEED_BOARDS)) this.planBoard(ref, ref.priority >= TARGETED);
        this.guessAskedBoards();
      }
      if (this.sources.has("listings")) for (const feed of this.deps.listings) this.listing(feed[0], feed[1]);
      if (this.plan.placeImplied) this.notes.push("OPT, CPT and H-1B are US work statuses, so only jobs in the US, or remote jobs open to the US, were kept.");
      // Companies asked for by name: other companies' boards cannot have their jobs, so there is no wide reading.
      if (this.sources.has("boards") && this.plan.companies.length === 0) {
        const room = Math.max(0, (this.deps.maxBoards ?? DEFAULT_MAX_BOARDS) - this.boards.size);
        for (const ref of broadBoards(this.index, room, new Set(this.boards.keys()))) this.planBoard(ref, false);
      }
      this.check();
      await finished;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stops every read, and takes stock of what was still going. */
  halt(reason: "deadline" | "enough" | "done"): void {
    if (this.stopped) return;
    this.stopReason = reason;
    for (const board of this.boards.values()) {
      if (board.state === "reading") {
        if (reason === "deadline") {
          this.stats.boards.timedOut++;
          this.stillReading.push(`${board.ref.name ?? nameFromToken(board.ref.ats, board.ref.token)} (${board.ref.ats})`);
        } else this.stats.boards.notReached++;
      } else if (board.state === "queued") this.stats.boards.notReached++;
    }
    for (const task of this.tasks) {
      if (task.state !== "running" || reason !== "deadline") continue;
      if (task.kind === "text") this.stats.postings.timedOut++;
      if (task.kind === "listing") this.stats.listings.timedOut++;
    }
    this.stop.abort(new Error(`live search stopped: ${reason}`));
    this.wake();
  }

  /** Stops when everything is done, or when the boards picked for this request are read and enough jobs matched. */
  private check(): void {
    if (this.stopped) return;
    let open = false;
    let targetedOpen = false;
    for (const task of this.tasks) {
      if (task.state === "done") continue;
      open = true;
      if (task.targeted || task.board?.targeted) targetedOpen = true;
    }
    if (!open) this.halt("done");
    else if (!targetedOpen && this.enough()) this.halt("enough");
  }

  /** Enough jobs have matched to fill the answer, counting at most PER_COMPANY from one company. */
  private enough(): boolean {
    const perCompany = new Map<string, number>();
    let count = 0;
    for (const item of this.items.values()) {
      if (item.verdict.kind !== "accept") continue;
      const key = squash(item.c.company);
      const n = perCompany.get(key) ?? 0;
      perCompany.set(key, n + 1);
      if (this.plan.companies.length > 0 || n < PER_COMPANY) count++;
      if (count >= this.plan.limit) return true;
    }
    return false;
  }

  /** Runs one piece of work through the limiter, and keeps count of it. */
  private track(kind: Task["kind"], targeted: boolean, key: string, priority: number, work: (signal: AbortSignal) => Promise<void>, board?: PlannedBoard): void {
    const task: Task = { kind, targeted, state: "queued", ...(board ? { board } : {}) };
    this.tasks.add(task);
    const signal = this.stop.signal;
    this.limiter
      .run(key, priority, async () => {
        if (signal.aborted) return;
        task.state = "running";
        await work(signal);
      }, signal)
      .catch(() => undefined)
      .finally(() => {
        if (this.stopped) return;
        task.state = "done";
        this.check();
      });
  }

  // ------------------------------------------------------------------ web

  private search(domains: readonly string[]): void {
    const query = this.plan.searchWords;
    if (!query.trim()) return;
    this.track("search", true, "search", PRIORITY.hit + 5, async (signal) => {
      const key = `${domains.join(",")}|${query.toLowerCase()}`;
      let answer = (await this.cache?.get<{ provider: string; results: SearchResult[] }>("search", key)) ?? null;
      if (this.stopped) return;
      const cached = answer !== null;
      if (cached) this.stats.cacheHits++;
      else {
        try {
          answer = await this.deps.webSearch!(query, signal, domains);
        } catch {
          answer = null;
        }
        if (this.stopped) return;
        this.deps.onSearch?.(query, answer?.provider ?? null, answer?.results.length ?? 0);
        if (answer) void this.cache?.set("search", key, answer);
      }
      const { boards, skipped } = boardsFromHits(answer?.results ?? []);
      this.leftAloneHits += skipped;
      let added = 0;
      for (const hit of boards) {
        if (this.countFrom("web") >= HIT_BOARDS) break;
        const seed = this.index.boards.get(boardKey(hit.ats, hit.token));
        const listed = this.index.companyByBoard.get(boardKey(hit.ats, hit.token));
        this.planBoard(
          {
            ats: hit.ats,
            token: seed?.token ?? hit.token,
            name: seed?.name ?? listed?.name ?? null,
            tags: listed?.tags ?? [],
            jobs: seed?.jobs ?? null,
            priority: PRIORITY.hit,
            origins: new Set<Origin>(["web"]),
            hitIds: new Set(hit.ids),
            why: "a web search found jobs on it",
          },
          true,
        );
        added++;
      }
      this.stats.searches.push({ provider: answer?.provider ?? null, query, results: answer?.results.length ?? 0, boards: added, cached });
    });
  }

  private countFrom(origin: Origin): number {
    let n = 0;
    for (const board of this.boards.values()) if (board.ref.origins.has(origin)) n++;
    return n;
  }

  // --------------------------------------------------------------- boards

  /** Companies asked for by name that the list has no board for: their likely boards on the largest systems. */
  private guessAskedBoards(): void {
    for (const want of this.plan.companies) {
      const key = squash(want);
      const known = [...this.boards.values()].some((b) => [b.ref.name ?? "", b.ref.token].some((n) => squash(n) === key || squash(n).includes(key)));
      if (known) continue;
      const domain = want.includes(".") ? want : "";
      for (const token of guessTokens(want.replace(/\.[a-z.]+$/i, ""), domain).slice(0, 3)) {
        for (const ats of ["greenhouse", "ashby", "lever"] as const) {
          this.planBoard(
            { ats, token, name: null, tags: [], jobs: null, priority: PRIORITY.asked - 15, origins: new Set<Origin>(["boards"]), hitIds: new Set(), why: `a likely board for ${want}` },
            true,
          );
        }
      }
    }
  }

  private planBoard(ref: BoardRef, targeted: boolean): void {
    const key = boardKey(ref.ats, ref.token);
    const existing = this.boards.get(key);
    if (existing) {
      for (const origin of ref.origins) existing.ref.origins.add(origin);
      for (const id of ref.hitIds) existing.ref.hitIds.add(id);
      existing.ref.priority = Math.max(existing.ref.priority, ref.priority);
      if (existing.state === "read") this.markHits(key, existing.ref);
      // A board waiting its turn among the wide reads is asked again at the higher priority; whichever turn comes first reads it.
      if (existing.state !== "queued" || existing.targeted || !targeted) return;
      existing.targeted = true;
    } else {
      this.stats.boards.planned++;
      if (SKIP_LIVE.has(ref.ats)) {
        this.boards.set(key, { ref, state: "skipped", targeted, hadJobs: false });
        this.stats.boards.skipped++;
        return;
      }
      this.boards.set(key, { ref, state: "queued", targeted, hadJobs: (ref.jobs ?? 0) > 0 });
    }
    this.track("board", targeted, hostOf(ref.ats), ref.priority, (signal) => this.readOne(key, signal), this.boards.get(key));
  }

  private async readOne(key: string, signal: AbortSignal): Promise<void> {
    const planned = this.boards.get(key);
    if (!planned || planned.state !== "queued") return;
    const { ref } = planned;
    if (this.paused.has(ref.ats)) {
      planned.state = "skipped";
      this.stats.boards.skipped++;
      return;
    }
    planned.state = "reading";
    const withText = ref.ats === "greenhouse" && (ref.jobs ?? 0) <= TEXT_IN_LIST_UP_TO;
    const words = SEARCHED.has(ref.ats) ? this.plan.boardWords : "";
    const cacheKey = `${ref.ats}:${ref.token.toLowerCase()}:${withText ? "text" : "list"}${words ? `:${words.toLowerCase()}` : ""}`;
    let board = await this.cachedBoard(cacheKey);
    if (this.stopped) return;
    if (!board && (await this.cache?.get<true>("none", boardKey(ref.ats, ref.token)))) {
      if (this.stopped) return;
      this.stats.cacheHits++;
      planned.state = "failed";
      this.stats.boards.failed++;
      return;
    }
    if (board) this.stats.cacheHits++;
    else {
      try {
        board = await this.deps.readBoard(ref.ats, ref.token, signal, { withText, ...(words ? { words } : {}) });
      } catch (err) {
        board = null;
        if (signal.aborted) return;
        if (err instanceof BusyError || err instanceof ChallengedError) this.turnedAway.add(ref.name ?? nameFromToken(ref.ats, ref.token));
      }
      if (this.stopped) return;
      if (!board) {
        planned.state = "failed";
        this.stats.boards.failed++;
        this.failed(ref.ats, planned.hadJobs);
        void this.cache?.set("none", boardKey(ref.ats, ref.token), true);
        return;
      }
      this.failuresInARow.set(ref.ats, 0);
      void this.cache?.set("board", cacheKey, board);
    }
    planned.state = board.jobs.length === 0 ? "empty" : "read";
    this.stats.boards.read++;
    if (board.jobs.length === 0) {
      this.stats.boards.empty++;
      return;
    }
    this.takeBoard(key, planned, board);
  }

  private async cachedBoard(cacheKey: string): Promise<Board | null> {
    const board = (await this.cache?.get<Board>("board", cacheKey)) ?? null;
    return board ? { ...board, jobs: board.jobs.map(withDates) } : null;
  }

  /** A board that had jobs and did not answer. Several in a row: the job system is left alone for the rest of this search. */
  private failed(ats: AtsKind, hadJobs: boolean): void {
    if (!hadJobs) return;
    const n = (this.failuresInARow.get(ats) ?? 0) + 1;
    this.failuresInARow.set(ats, n);
    if (n >= BREAKER && !this.paused.has(ats)) {
      this.paused.add(ats);
      this.notes.push(`${ats} stopped answering (${n} boards in a row), so its other boards were left for another time.`);
    }
  }

  private takeBoard(key: string, planned: PlannedBoard, board: Board): void {
    const { ref } = planned;
    const fallback = nameFromToken(ref.ats, ref.token);
    const company = board.companyName?.trim() || ref.name || fallback;
    const names = [...new Set([ref.token, board.companyName ?? "", ref.name ?? "", fallback].filter(Boolean).map((n) => n.toLowerCase()))];
    this.stats.jobsSeen += board.jobs.length;
    for (const job of board.jobs) {
      const c: Candidate = {
        title: job.title,
        company,
        companyNames: names,
        location: job.location,
        remote: job.remote,
        postedAt: job.postedAt,
        pay: job.pay,
        description: job.description,
        hadHiddenText: job.hadHiddenText,
        tags: ref.tags,
        hit: ref.hitIds.has(job.externalId),
      };
      const item: Item = {
        c,
        url: job.url,
        source: { kind: "board", ats: ref.ats, token: ref.token, externalId: job.externalId },
        origins: new Set(ref.origins),
        verdict: { kind: "reject", reason: "" },
        facts: undefined,
        boardKey: key,
      };
      item.verdict = this.judge(item);
      if (item.verdict.kind === "reject") continue;
      this.items.set(`${key}:${job.externalId}`, item);
      // A job that passed on its title, from a list without the text: read its posting. One that is already in,
      // without its text: read it too, for what it says about visas and pay, while the budget lasts.
      if (c.description === null) this.askText(item, planned, job);
    }
  }

  private markHits(key: string, ref: BoardRef): void {
    for (const id of ref.hitIds) {
      const item = this.items.get(`${key}:${id}`);
      if (!item) continue;
      item.c.hit = true;
      item.origins.add("web");
    }
  }

  private judge(item: Item): Verdict {
    return judge(item.c, this.plan, this.now, () => {
      if (item.facts === undefined) item.facts = factsOf(item.c);
      return item.facts;
    });
  }

  private askText(item: Item, planned: PlannedBoard, job: FeedJob): void {
    const { ref } = planned;
    const key = boardKey(ref.ats, ref.token);
    const used = this.textsPerBoard.get(key) ?? 0;
    // Jobs already in only want their text for the flags; those waiting on it come first.
    const needed = item.verdict.kind === "pending";
    if (this.textsAsked >= MAX_TEXTS || used >= MAX_TEXTS_PER_BOARD || (!needed && this.textsAsked >= MAX_TEXTS / 2)) {
      if (needed) this.textsOverBudget++;
      return;
    }
    this.textsAsked++;
    this.textsPerBoard.set(key, used + 1);
    this.track("text", planned.targeted, hostOf(ref.ats), ref.priority + (needed ? 2 : 1), async (signal) => {
      const cacheKey = `${ref.ats}:${ref.token.toLowerCase()}:${job.externalId}`;
      let text = await this.cache?.get<JobText>("text", cacheKey).then((t) => (t ? withDates(t) : null));
      if (this.stopped) return;
      if (text) this.stats.cacheHits++;
      else {
        try {
          text = await this.deps.jobText(ref.ats, ref.token, { externalId: job.externalId, url: job.url }, signal);
        } catch {
          text = null;
          if (signal.aborted) return;
        }
        if (this.stopped) return;
        if (text) void this.cache?.set("text", cacheKey, text);
      }
      if (!text || !text.description) {
        this.stats.postings.failed++;
        if (item.verdict.kind === "pending") item.verdict = { kind: "reject", reason: "its posting could not be read" };
        return;
      }
      this.stats.postings.read++;
      item.c.description = text.description;
      item.c.hadHiddenText = text.hadHiddenText;
      if (!item.c.postedAt && text.postedAt) item.c.postedAt = text.postedAt;
      item.facts = undefined;
      item.verdict = this.judge(item);
    });
  }

  // ------------------------------------------------------------- listings

  /** A listing feed starts at once, but a slow one does not hold up an answer that is already full. */
  private listing(name: string, read: (words: string, signal: AbortSignal) => Promise<Listing[]>): void {
    this.track("listing", false, `feed:${name}`, PRIORITY.listing, async (signal) => {
      const words = this.plan.coreWords;
      const cacheKey = `${name}|${words.toLowerCase()}`;
      let list = await this.cache?.get<Listing[]>("listing", cacheKey).then((l) => (l ? l.map(withDates) : null));
      if (this.stopped) return;
      if (list) this.stats.cacheHits++;
      else {
        try {
          list = await read(words, signal);
        } catch {
          if (signal.aborted) return;
          this.stats.listings.failed++;
          return;
        }
        if (this.stopped) return;
        void this.cache?.set("listing", cacheKey, list);
      }
      this.stats.listings.read++;
      this.stats.jobsSeen += list.length;
      for (const [i, listing] of list.entries()) {
        if (!listing.title || !listing.url) continue;
        const c: Candidate = {
          title: listing.title,
          company: listing.company || name,
          companyNames: [listing.company.toLowerCase()].filter(Boolean),
          location: listing.location,
          remote: listing.remote,
          postedAt: listing.postedAt,
          pay: listing.pay,
          description: listing.description.trim() === "" ? null : listing.description,
          hadHiddenText: listing.hadHiddenText,
          tags: [],
          hit: false,
        };
        const item: Item = { c, url: listing.url, source: { kind: "listing", feed: listing.source || name }, origins: new Set<Origin>(["listings"]), verdict: { kind: "reject", reason: "" }, facts: undefined, boardKey: null };
        item.verdict = this.judge(item);
        if (item.verdict.kind !== "reject") this.items.set(`listing:${name}:${i}:${listing.url}`, item);
      }
    });
  }

  // --------------------------------------------------------------- result

  result(): { jobs: LiveJob[]; pending: { jobs: number; needs: Map<string, number> } } {
    const pending = { jobs: 0, needs: new Map<string, number>() };
    const best = new Map<string, { item: Item; score: number; why: string[]; matched: string[] }>();
    for (const item of this.items.values()) {
      if (item.verdict.kind === "pending") {
        pending.jobs++;
        for (const need of item.verdict.needs) pending.needs.set(need, (pending.needs.get(need) ?? 0) + 1);
        continue;
      }
      if (item.verdict.kind !== "accept") continue;
      if (item.facts === undefined) item.facts = factsOf(item.c);
      const { score, why } = rank(item.c, this.plan, this.profile, this.now, item.facts, item.verdict.matched);
      // The same job from a listing feed and from its company's board, or on two boards: kept once, the company's own first.
      const key = `${squash(item.c.company)}|${squash(item.c.title)}|${squash(item.c.location)}`;
      const seen = best.get(key);
      const own = (i: Item): number => (i.source.kind === "board" ? 2 : 0) + (i.c.description !== null ? 1 : 0);
      if (seen) {
        for (const origin of item.origins) seen.item.origins.add(origin);
        if (own(item) < own(seen.item) || (own(item) === own(seen.item) && score <= seen.score)) continue;
        for (const origin of seen.item.origins) item.origins.add(origin);
      }
      best.set(key, { item, score, why, matched: item.verdict.matched });
    }
    const ranked = [...best.values()].sort(
      (a, b) => b.score - a.score || (b.item.c.postedAt?.getTime() ?? 0) - (a.item.c.postedAt?.getTime() ?? 0) || a.item.c.title.localeCompare(b.item.c.title),
    );
    this.stats.matched = ranked.length;
    // At most PER_COMPANY from one company while others have matches; past that, the rest fill the answer in order.
    const perCompany = new Map<string, number>();
    const chosen: typeof ranked = [];
    const held: typeof ranked = [];
    for (const entry of ranked) {
      if (chosen.length >= this.plan.limit) break;
      const company = squash(entry.item.c.company);
      const n = perCompany.get(company) ?? 0;
      if (this.plan.companies.length === 0 && n >= PER_COMPANY) {
        held.push(entry);
        continue;
      }
      perCompany.set(company, n + 1);
      chosen.push(entry);
    }
    chosen.push(...held.slice(0, Math.max(0, this.plan.limit - chosen.length)));
    const jobs: LiveJob[] = [];
    for (const { item, score, why, matched } of chosen) {
      const facts = item.facts ?? null;
      jobs.push({
        title: item.c.title,
        company: item.c.company,
        location: item.c.location,
        remote: item.c.remote,
        url: item.url,
        postedAt: item.c.postedAt ? item.c.postedAt.toISOString() : null,
        pay: facts?.pay ?? item.c.pay,
        yearsRequired: facts?.yearsRequired ?? null,
        flags: facts?.flags ?? [],
        postingRead: item.c.description !== null,
        ...(item.c.description !== null ? { description: item.c.description } : {}),
        source: item.source,
        foundBy: [...item.origins].sort(),
        score: Math.round(score),
        why,
        matched,
      });
    }
    return { jobs, pending };
  }

  writeNotes(jobs: LiveJob[], pending: { jobs: number; needs: Map<string, number> }): void {
    const s = this.stats;
    const seconds = (ms: number): string => `${Math.round(ms / 100) / 10} s`;
    if (this.stopReason === "deadline") {
      const named = this.stillReading.slice(0, 6).join(", ");
      const more = this.stillReading.length > 6 ? ` and ${this.stillReading.length - 6} more` : "";
      this.notes.push(
        `Stopped at the ${seconds(this.plan.deadlineMs)} limit with ${s.boards.read} of ${s.boards.planned} boards read.` +
          (s.boards.timedOut > 0 ? ` Timed out while reading: ${named}${more}.` : "") +
          (s.boards.notReached > 0 ? ` ${s.boards.notReached} boards were not reached.` : "") +
          (s.postings.timedOut > 0 ? ` ${s.postings.timedOut} postings were still being read.` : "") +
          (s.listings.timedOut > 0 ? ` ${s.listings.timedOut} listing feeds did not answer in time.` : ""),
      );
    } else if (this.stopReason === "enough" && s.boards.notReached > 0) {
      this.notes.push(`Stopped once enough jobs matched: ${s.boards.read} boards read, ${s.boards.notReached} more on the list left unread. A narrower request, or a longer deadline, reads further.`);
    }
    if (pending.jobs > 0) {
      const what = [...pending.needs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([need]) => need).join(", ");
      this.notes.push(`${pending.jobs} more jobs passed on their titles, but their postings were not read in time to check ${what}; they are left out.`);
    }
    if (this.textsOverBudget > 0) this.notes.push(`${this.textsOverBudget} postings were past this search's reading budget and were not checked.`);
    if (this.leftAloneHits > 0) this.notes.push(`${this.leftAloneHits} web results were on job systems Tukole does not read live; they are left out.`);
    if (this.turnedAway.size > 0) {
      const named = [...this.turnedAway].slice(0, 6).join(", ");
      this.notes.push(`Some boards asked Tukole to slow down or to pass a browser check (${named}). Tukole left them alone and does not try to pass such checks.`);
    }
    if (s.searches.length > 0 && s.searches.every((x) => x.provider === null)) this.notes.push("The web search did not answer (out of searches, or a key was refused); the list of boards was used alone.");
    if (s.listings.failed > 0) this.notes.push(`${s.listings.failed} listing feeds did not answer.`);
    if (jobs.length === 0) this.notes.push("Nothing matched. Fewer words or filters, a wider date range, or a longer deadline may find more.");
  }
}

/**
 * Finds jobs now, from the companies' own boards. Never throws for a board or
 * a feed that fails: those are counted and named in the notes.
 */
export async function findJobs(request: LiveRequest, deps: LiveDeps): Promise<LiveResult> {
  const started = performance.now();
  const index = await loadSeed(deps.boardsDir, deps.companiesFile);
  const { plan, understood } = makePlan(request, (word) => companyNamed(index, word));
  const run = new Run(plan, deps, index, request, started);
  await run.go();
  const { jobs, pending } = run.result();
  run.writeNotes(jobs, pending);
  run.stats.ms = Math.round(performance.now() - started);
  return { jobs, understood, stats: run.stats, notes: run.notes };
}
