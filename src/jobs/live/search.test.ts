import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AtsKind } from "../ats.ts";
import { BusyError } from "../feeds/http.ts";
import type { Board, FeedJob, JobText } from "../feeds/types.ts";
import type { Listing } from "../listings.ts";
import { CACHE_TTL_MS, LiveCache, wipeCache } from "./cache.ts";
import { Limiter } from "./limiter.ts";
import { findJobs } from "./search.ts";
import type { LiveDeps } from "./types.ts";
import type { WebSearchFn } from "../../web/search.ts";

/*
 * findJobs against a small list of boards and recorded-style answers. No network: every read goes through fakes,
 * which also count how many reads run at once against each job system.
 */

const NOW = new Date("2026-12-11T12:00:00Z");
const made: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * 86_400_000);

function job(id: string, title: string, over: Partial<FeedJob> = {}): FeedJob {
  return {
    externalId: id,
    title,
    url: `https://jobs.example.test/${id}`,
    location: "Remote - US",
    remote: true,
    department: null,
    postedAt: daysAgo(2),
    description: "You will build payments APIs in TypeScript. Visa sponsorship is available.",
    hadHiddenText: false,
    pay: { min: 150_000, max: 200_000, currency: "USD" },
    ...over,
  };
}

const line = (slug: string, name: string | null, jobs: number | null, status = "ok"): string => JSON.stringify({ slug, name, jobs, status, checked: "2026-12-11" });

/** A list of boards and candidate companies in a fresh folder. */
function seed(extra: Partial<Record<string, string[]>> = {}): { boardsDir: string; companiesFile: string; root: string } {
  const root = tempDir("tukole-live-");
  const boardsDir = path.join(root, "boards");
  mkdirSync(boardsDir);
  const files: Record<string, string[]> = {
    greenhouse: [line("acme", "Acme", 3), line("slowco", "SlowCo", 5), line("gone", null, null, "missing"), ...(extra["greenhouse"] ?? [])],
    ashby: [line("payco", null, 4), ...(extra["ashby"] ?? [])],
    workday: [line("bigcorp/wd5/careers", null, 900)],
    ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "greenhouse" && k !== "ashby")),
  };
  for (const [ats, rows] of Object.entries(files)) writeFileSync(path.join(boardsDir, `${ats}.jsonl`), `${(rows ?? []).join("\n")}\n`);
  const companiesFile = path.join(root, "companies.json");
  writeFileSync(
    companiesFile,
    JSON.stringify({
      candidates: [
        { name: "PayCo", tags: ["payments", "fintech"], domain: "payco.test", boards: [["ashby", "payco"], ["lever", "payco"]] },
        { name: "Acme", tags: ["ai"], domain: "acme.test", boards: [["greenhouse", "acme"]] },
        { name: "SlowCo", tags: ["payments"], domain: "slowco.test", boards: [["greenhouse", "slowco"]] },
      ],
    }),
  );
  return { boardsDir, companiesFile, root };
}

interface Fakes {
  deps: LiveDeps;
  reads: string[];
  /** The words each board searched rather than read was asked for, as "ats:token=words". */
  searched: string[];
  texts: string[];
  /** The most reads at once against each job system. */
  peak: Map<string, number>;
}

function fakes(boards: Record<string, Board | "hang" | "fail" | "busy">, over: Partial<LiveDeps> & { texts?: Record<string, JobText>; delayMs?: number } = {}): Fakes {
  const { boardsDir, companiesFile } = seed();
  const reads: string[] = [];
  const searched: string[] = [];
  const texts: string[] = [];
  const running = new Map<string, number>();
  const peak = new Map<string, number>();
  const wait = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      }, { once: true });
    });
  const enter = (ats: string): void => {
    running.set(ats, (running.get(ats) ?? 0) + 1);
    peak.set(ats, Math.max(peak.get(ats) ?? 0, running.get(ats)!));
  };
  const leave = (ats: string): void => {
    running.set(ats, running.get(ats)! - 1);
  };
  const deps: LiveDeps = {
    async readBoard(ats: AtsKind, token: string, signal: AbortSignal, options?: { words?: string }) {
      reads.push(`${ats}:${token}`);
      if (options?.words !== undefined) searched.push(`${ats}:${token}=${options.words}`);
      enter(ats);
      try {
        const board = boards[`${ats}:${token}`];
        if (board === "hang") await wait(60_000, signal);
        await wait(over.delayMs ?? 5, signal);
        if (board === "busy") throw new BusyError(`${token} said it was busy`);
        if (board === "fail" || board === undefined || board === "hang") return null;
        return structuredClone(board);
      } finally {
        leave(ats);
      }
    },
    async jobText(ats, token, j, signal) {
      texts.push(`${ats}:${token}:${j.externalId}`);
      enter(ats);
      try {
        await wait(5, signal);
        return over.texts?.[j.externalId] ?? null;
      } finally {
        leave(ats);
      }
    },
    webSearch: null,
    listings: [],
    boardsDir,
    companiesFile,
    cacheDir: null,
    now: () => NOW,
    maxBoards: 50,
    ...over,
  };
  return { deps, reads, searched, texts, peak };
}

const BOARDS: Record<string, Board> = {
  "ashby:payco": {
    companyName: null,
    jobs: [
      job("p1", "Backend Engineer, Payments"),
      job("p2", "Senior Payments Engineer", { postedAt: daysAgo(20) }),
      job("p3", "Account Executive"),
      job("p4", "Backend Engineer, Ledger", { description: "We cannot sponsor visas for this role.", location: "Remote - US" }),
    ],
  },
  "greenhouse:acme": {
    companyName: "Acme AI",
    jobs: [job("a1", "Machine Learning Engineer", { description: "Train models. We sponsor H-1B visas." }), job("a2", "Recruiter")],
  },
};

test("finds, filters and ranks jobs from the list of boards with no search keys, and says the web search is off", async () => {
  const { deps, reads } = fakes({ ...BOARDS, "greenhouse:slowco": { companyName: "SlowCo", jobs: [] } });
  const result = await findJobs({ query: "payments engineer sponsors visa" }, deps);
  assert.deepEqual(result.jobs.map((j) => j.title), ["Backend Engineer, Payments", "Senior Payments Engineer"]);
  const top = result.jobs[0]!;
  assert.equal(top.company, "PayCo");
  assert.deepEqual(top.source, { kind: "board", ats: "ashby", token: "payco", externalId: "p1" });
  assert.ok(top.flags.includes("sponsors_visa"));
  assert.equal(top.postingRead, true);
  assert.ok(top.why.length > 0);
  // Ledger says it cannot sponsor; the account executive is not an engineer; missing boards are never read.
  assert.ok(!reads.includes("greenhouse:gone"));
  // PayCo's guessed Lever board is left alone: its Ashby board is known to have jobs.
  assert.ok(!reads.includes("lever:payco"));
  assert.match(result.notes.join(" "), /no Exa or Tavily key/);
  assert.equal(result.understood.sponsorsVisa, true);
  assert.equal(result.stats.boards.read, 3);
});

test("at the deadline, what is done is returned and the board still being read is named", async () => {
  const { deps } = fakes({ ...BOARDS, "greenhouse:slowco": "hang" });
  const started = Date.now();
  const result = await findJobs({ query: "payments engineer", deadlineMs: 1_000 }, deps);
  const took = Date.now() - started;
  assert.ok(took < 1_500, `took ${took} ms`);
  assert.ok(result.jobs.some((j) => j.company === "PayCo"));
  assert.equal(result.stats.boards.timedOut, 1);
  assert.match(result.notes.join(" "), /Timed out while reading: SlowCo \(greenhouse\)/);
});

test("never more than four reads at once against one job system", async () => {
  const many = Array.from({ length: 14 }, (_, i) => `co${i}`);
  const { deps, peak, reads } = fakes(
    Object.fromEntries(many.map((t) => [`greenhouse:${t}`, { companyName: t, jobs: [job(`${t}-1`, "Software Engineer")] }])),
    { delayMs: 30 },
  );
  // The boards are named for the query, so all of them are picked.
  const named = seed({ greenhouse: many.map((t) => line(t, `Widget ${t}`, 3)) });
  const result = await findJobs({ query: "widget software engineer", limit: 50 }, { ...deps, boardsDir: named.boardsDir, companiesFile: named.companiesFile });
  assert.ok(reads.filter((r) => r.startsWith("greenhouse:co")).length >= 8, `${reads.length} reads`);
  assert.ok((peak.get("greenhouse") ?? 0) <= 4, `peak ${peak.get("greenhouse")}`);
  assert.ok((peak.get("greenhouse") ?? 0) >= 2);
  assert.ok(result.jobs.length >= 8);
});

test("boards a web search found are read first and their jobs marked; a Workday board is searched for the request's words", async () => {
  const searches: { query: string; domains: readonly string[] }[] = [];
  const webSearch: WebSearchFn = async (query, _signal, domains = []) => {
    searches.push({ query, domains });
    return {
      provider: "exa",
      results: domains.includes("jobs.ashbyhq.com")
        ? [
            { title: "Founding Engineer", url: "https://jobs.ashbyhq.com/newco/5f1e2a7c-0000-4000-8000-000000000001" },
            { title: "Engineer", url: "https://bigcorp.wd5.myworkdayjobs.com/careers/job/Austin/Engineer_R1" },
          ]
        : [],
    };
  };
  const { deps, reads, searched } = fakes(
    { ...BOARDS, "ashby:newco": { companyName: null, jobs: [job("5f1e2a7c-0000-4000-8000-000000000001", "Founding Engineer, Payments"), job("5f1e2a7c-0000-4000-8000-000000000002", "Payments Engineer")] } },
    { webSearch },
  );
  const result = await findJobs({ query: "payments engineer" }, deps);
  assert.equal(searches.length, 2);
  assert.ok(searches.every((s) => !s.domains.some((d) => /linkedin|indeed|glassdoor|ziprecruiter/.test(d))));
  assert.ok(searches.some((s) => s.domains.includes("myworkdayjobs.com")));
  assert.ok(reads.includes("ashby:newco"));
  assert.deepEqual(searched, ["workday:bigcorp/wd5/careers=payments engineer"]);
  const hit = result.jobs.find((j) => j.title === "Founding Engineer, Payments")!;
  assert.deepEqual(hit.foundBy, ["web"]);
  assert.ok(hit.why.includes("a web search found this job"));
  assert.ok(hit.score > result.jobs.find((j) => j.title === "Payments Engineer")!.score);
  assert.equal(result.stats.searches[0]?.provider, "exa");
});

test("Workday boards are searched for the request's words without the company's name, two at a time at most", async () => {
  const sites = Array.from({ length: 6 }, (_, i) => `widget${i}/wd5/careers`);
  const { deps, searched, peak } = fakes(
    Object.fromEntries(sites.map((token, i) => [`workday:${token}`, { companyName: null, jobs: [job(`w${i}`, "Software Engineer, Widgets")] }])),
    { delayMs: 30 },
  );
  const named = seed({ workday: sites.map((token, i) => line(token, `Widget Works ${i}`, 40)) });
  const companiesFile = path.join(named.root, "companies.json");
  writeFileSync(companiesFile, JSON.stringify({ candidates: [{ name: "Widgetco", tags: [], boards: [["workday", sites[0]]] }] }));
  await findJobs({ query: "widget software engineer", limit: 50 }, { ...deps, boardsDir: named.boardsDir, companiesFile });
  assert.ok(searched.length >= 4, `${searched.length} searched`);
  assert.ok(searched.every((s) => s.endsWith("=widget software engineer")));
  assert.ok((peak.get("workday") ?? 0) <= 2, `peak ${peak.get("workday")}`);
  searched.length = 0;
  // A company named in the query is a filter: its board is not searched for its own name.
  await findJobs({ query: "Widgetco software engineer" }, { ...deps, boardsDir: named.boardsDir, companiesFile });
  assert.deepEqual(searched, [`workday:${sites[0]}=software engineer`]);
});

test("a board that asks Tukole to slow down is left alone, and the answer says so", async () => {
  const named = seed({ workday: [line("busyco/wd1/careers", "BusyCo Payments", 40)] });
  const { deps } = fakes({ ...BOARDS, "workday:busyco/wd1/careers": "busy" });
  const result = await findJobs({ query: "payments engineer" }, { ...deps, boardsDir: named.boardsDir, companiesFile: named.companiesFile });
  assert.ok(result.jobs.some((j) => j.company === "PayCo"));
  assert.match(result.notes.join(" "), /asked Tukole to slow down or to pass a browser check \(BusyCo Payments\)\. Tukole left them alone/);
});

test("pay is compared only within one currency, and the jobs left out for stating pay in another are counted", async () => {
  const { deps } = fakes({
    ...BOARDS,
    "greenhouse:acme": {
      companyName: "Acme AI",
      jobs: [
        job("a1", "Payments Engineer", { pay: null, location: "London", description: "Build payments. Salary £190,000 - £220,000." }),
        job("a2", "Payments Engineer, Cards", { pay: { min: 200_000, max: 240_000, currency: "EUR" }, location: "Berlin" }),
      ],
    },
  });
  // "Anywhere": the London and Berlin jobs are not left out for their place first.
  const dollars = await findJobs({ query: "payments engineer $180k+ anywhere" }, deps);
  assert.ok(dollars.jobs.length > 0 && dollars.jobs.every((j) => j.company === "PayCo" && j.pay?.currency === "USD"));
  assert.ok(
    dollars.notes.includes("2 jobs were left out because they state their pay in euros or pounds, and this search's pay floor is in US dollars. Tukole does not convert between currencies."),
    dollars.notes.join("\n"),
  );

  const pounds = await findJobs({ query: "payments engineer £150k+ anywhere" }, deps);
  assert.equal(pounds.understood.payCurrency, "GBP");
  assert.deepEqual(pounds.jobs.map((j) => [j.title, j.pay]), [["Payments Engineer", { min: 190_000, max: 220_000, currency: "GBP" }]]);
  assert.match(pounds.notes.join(" "), /left out because they state their pay in euros or US dollars, and this search's pay floor is in pounds/);

  // With no pay floor, nothing is left out for its currency.
  const any = await findJobs({ query: "payments engineer anywhere" }, deps);
  assert.ok(any.jobs.some((j) => j.pay?.currency === "EUR"));
  assert.ok(!any.notes.some((n) => /currenc/.test(n)));
});

/** The notes that are about a company, and whether any note talks of a deadline or says nothing matched. */
const notesOn = (notes: readonly string[], company: string) => ({
  about: notes.filter((n) => n.includes(company)),
  stray: notes.filter((n) => /nothing matched|deadline|stopped at/i.test(n)),
});

test("an asked-for company whose board was not read is named in one line that says why, with no deadline the caller cannot set", async () => {
  const named = seed({ workday: [line("busyco/wd1/careers", "BusyCo", 40)] });
  const { deps } = fakes({ ...BOARDS, "workday:busyco/wd1/careers": "busy", "greenhouse:slowco": "hang" });
  const at = { ...deps, boardsDir: named.boardsDir, companiesFile: named.companiesFile };

  const busy = await findJobs({ query: "software engineer", companies: ["BusyCo"] }, at);
  assert.equal(busy.jobs.length, 0);
  // No jobs here says nothing about what BusyCo has open, and the result says so for find_jobs.
  assert.equal(busy.askedUnread, true);
  assert.deepEqual(notesOn(busy.notes, "BusyCo"), {
    about: ["Could not read the BusyCo job board on Workday just now: it asked Tukole to slow down, so Tukole left it alone. Asking again in a few minutes may work."],
    stray: [],
  });

  const slow = await findJobs({ query: "payments engineer", companies: ["SlowCo"], deadlineMs: 2_000 }, at);
  assert.deepEqual(notesOn(slow.notes, "SlowCo"), {
    about: ["Could not read the SlowCo job board on Greenhouse in time: it was still answering when this search's 2 seconds were up."],
    stray: [],
  });

  const nobody = await findJobs({ query: "software engineer", companies: ["Nobodyco"] }, at);
  assert.deepEqual(notesOn(nobody.notes, "Nobodyco"), { about: ["Tukole knows no job board for Nobodyco, and found none by that name on Greenhouse, Ashby or Lever."], stray: [] });

  // A company whose board was read, even with nothing that matched, is not unread; nor is a search for no company.
  const read = await findJobs({ query: "astronaut", companies: ["Acme", "BusyCo"] }, at);
  assert.deepEqual([read.jobs.length, read.askedUnread], [0, undefined]);
  assert.equal((await findJobs({ query: "astronaut" }, at)).askedUnread, undefined);
});

test("an asked-for board that failed a few minutes ago is not asked again, and the answer says so", async () => {
  const cacheDir = tempDir("tukole-live-cache-");
  const { deps } = fakes({ ...BOARDS, "greenhouse:acme": "fail" }, { cacheDir });
  const first = await findJobs({ query: "engineer", companies: ["Acme"] }, deps);
  assert.deepEqual(notesOn(first.notes, "Acme").about, ["Could not read the Acme job board on Greenhouse: it did not send its list of jobs."]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const second = await findJobs({ query: "engineer", companies: ["Acme"] }, deps);
  assert.deepEqual(notesOn(second.notes, "Acme"), {
    about: ["Could not read the Acme job board on Greenhouse: it did not answer when Tukole tried it a few minutes ago, so it is left alone for up to 20 minutes. A fresh search asks it again."],
    stray: [],
  });
});

test("a board that asked Tukole to slow down a few minutes ago is still said to have asked, not to have failed", async () => {
  const cacheDir = tempDir("tukole-live-cache-");
  const named = seed({ workday: [line("busyco/wd1/careers", "BusyCo", 40)] });
  const { deps, reads } = fakes({ ...BOARDS, "workday:busyco/wd1/careers": "busy" }, { cacheDir });
  const at = { ...deps, boardsDir: named.boardsDir, companiesFile: named.companiesFile };
  await findJobs({ query: "software engineer", companies: ["BusyCo"] }, at);
  await new Promise((resolve) => setTimeout(resolve, 100));
  reads.length = 0;
  const again = await findJobs({ query: "software engineer", companies: ["BusyCo"] }, at);
  assert.deepEqual(reads, []);
  assert.deepEqual(notesOn(again.notes, "BusyCo"), {
    about: ["Could not read the BusyCo job board on Workday just now: it asked Tukole to slow down a few minutes ago, so it is left alone for up to 20 minutes."],
    stray: [],
  });
});

test("a job on a listing feed and on the company's board is kept once, from the board", async () => {
  const listing: Listing = {
    source: "Remote OK",
    title: "Backend Engineer, Payments",
    company: "PayCo",
    url: "https://remoteok.example.test/1",
    location: "Remote - US",
    remote: true,
    postedAt: daysAgo(1),
    description: "Payments APIs.",
    hadHiddenText: false,
    pay: null,
  };
  const other: Listing = { ...listing, title: "Payments Platform Engineer", company: "Elsewhere", url: "https://remoteok.example.test/2" };
  const { deps } = fakes(BOARDS, { listings: [["Remote OK", async () => [listing, other]]] });
  const result = await findJobs({ query: "payments engineer" }, deps);
  const same = result.jobs.filter((j) => j.title === "Backend Engineer, Payments");
  assert.equal(same.length, 1);
  assert.equal(same[0]!.source.kind, "board");
  assert.deepEqual(same[0]!.foundBy, ["boards", "listings"]);
  assert.deepEqual(result.jobs.find((j) => j.company === "Elsewhere")?.source, { kind: "listing", feed: "Remote OK" });
});

test("a job a listing feed gives with another place or company spelling is still the company's own job, kept once with its board link", async () => {
  // Himalayas names the countries a remote job is open to; the board names its own place, and the company its full name.
  const listing: Listing = {
    source: "Himalayas",
    title: "Backend Engineer, Payments",
    company: "PayCo Inc.",
    url: "https://himalayas.example.test/payco/1",
    location: "Remote · United States",
    remote: true,
    postedAt: daysAgo(1),
    description: "Payments APIs.",
    hadHiddenText: false,
    pay: null,
  };
  const again: Listing = { ...listing, source: "Remote OK", company: "PayCo", url: "https://remoteok.example.test/9", location: "US Only" };
  const twice: Listing = { ...listing, title: "Payments Platform Engineer", company: "Elsewhere", url: "https://himalayas.example.test/elsewhere/1" };
  const { deps } = fakes(BOARDS, { listings: [["Himalayas", async () => [listing, twice, { ...twice, url: "https://himalayas.example.test/elsewhere/2" }]], ["Remote OK", async () => [again]]] });
  const result = await findJobs({ query: "payments engineer" }, deps);
  const same = result.jobs.filter((j) => j.title === "Backend Engineer, Payments");
  assert.equal(same.length, 1);
  assert.equal(same[0]!.source.kind, "board");
  assert.equal(same[0]!.url, "https://jobs.example.test/p1");
  assert.deepEqual(same[0]!.foundBy, ["boards", "listings"]);
  // The same job listed twice by one feed is shown once.
  assert.equal(result.jobs.filter((j) => j.company === "Elsewhere").length, 1);
});

test("a remote search keeps jobs open to the country in the user's facts file, and says how many it left out", async () => {
  const board = (location: string, id: string): FeedJob => job(id, "Payments Engineer", { location });
  const { deps } = fakes({ ...BOARDS, "ashby:payco": { companyName: null, jobs: [board("Remote - US", "u1"), board("Remote (UK)", "k1"), board("Remote, India", "i1"), board("Remote", "w1")] } });
  const result = await findJobs({ query: "payments engineer", remote: true, home: "Chicago, IL" }, deps);
  assert.deepEqual(result.jobs.filter((j) => j.company === "PayCo").map((j) => j.location).sort(), ["Remote", "Remote - US"]);
  assert.equal(result.understood.remoteOpenTo, "United States");
  assert.ok(result.notes.some((n) => n.includes("people where you live can take them: United States, from your facts file") && n.includes("2 other remote jobs were only for people in other countries")), result.notes.join("\n"));
  const anywhere = await findJobs({ query: "payments engineer anywhere", remote: true, home: "Chicago, IL" }, deps);
  assert.equal(anywhere.jobs.filter((j) => j.company === "PayCo").length, 4);
});

test("a search that says not remote leaves remote jobs out, on-site and hybrid are filters, and the notes say what was not used", async () => {
  // Distinct titles: the same title, company and place is one job, kept once.
  const at = (id: string, location: string, over: Partial<FeedJob> = {}): FeedJob => job(id, `Payments Engineer ${id}`, { location, remote: /remote/i.test(location), ...over });
  const jobs = [at("r1", "Remote - US"), at("o1", "Austin, TX"), at("h1", "Austin, TX (Hybrid)"), at("h2", "Austin, TX", { description: "A hybrid role: three days a week in the office." })];
  const { deps } = fakes({ ...BOARDS, "ashby:payco": { companyName: null, jobs } });
  const ids = (result: Awaited<ReturnType<typeof findJobs>>): string[] => result.jobs.filter((j) => j.company === "PayCo").map((j) => j.source.kind === "board" ? j.source.externalId : "").sort();
  const notRemote = await findJobs({ query: "payments engineer not remote part time" }, deps);
  assert.deepEqual(ids(notRemote), ["h1", "h2", "o1"]);
  assert.equal(notRemote.understood.workPlace, "hybrid or on-site");
  assert.ok(notRemote.notes.some((n) => n.startsWith('I did not use "part time"')), notRemote.notes.join("\n"));
  assert.deepEqual(ids(await findJobs({ query: "payments engineer", workPlace: "on-site" }, deps)), ["h2", "o1"]);
  assert.deepEqual(ids(await findJobs({ query: "hybrid payments engineer" }, deps)), ["h1", "h2"]);
  assert.deepEqual(ids(await findJobs({ query: "payments engineer", remote: true }, deps)), ["r1"]);
});

test("postings listed without their text are read one by one, and their own words decide", async () => {
  const bare = (id: string, title: string): FeedJob => job(id, title, { description: null, pay: null });
  const { deps, texts } = fakes(
    { ...BOARDS, "greenhouse:acme": { companyName: "Acme", jobs: [bare("t1", "Payments Engineer"), bare("t2", "Payments Engineer, Risk"), bare("t3", "Office Manager")] } },
    {
      texts: {
        t1: { description: "We sponsor H-1B visas. Pay $190,000 - $230,000.", hadHiddenText: false, department: null },
        t2: { description: "Must be a U.S. citizen.", hadHiddenText: false, department: null },
      },
    },
  );
  const result = await findJobs({ query: "payments engineer sponsors visa" }, deps);
  assert.deepEqual(texts.sort(), ["greenhouse:acme:t1", "greenhouse:acme:t2"]);
  const t1 = result.jobs.find((j) => j.source.kind === "board" && j.source.externalId === "t1")!;
  assert.ok(t1.flags.includes("sponsors_visa"));
  assert.equal(t1.postingRead, true);
  assert.ok(!result.jobs.some((j) => j.source.kind === "board" && j.source.externalId === "t2"));
});

test("a job system that stops answering is left alone for the rest of the search", async () => {
  const dead = Array.from({ length: 8 }, (_, i) => `dead${i}`);
  const named = seed({ lever: dead.map((t) => line(t, `Widget ${t}`, 10)) });
  const { deps, reads } = fakes(Object.fromEntries(dead.map((t) => [`lever:${t}`, "fail" as const])), {});
  const result = await findJobs({ query: "widget engineer" }, { ...deps, boardsDir: named.boardsDir, companiesFile: named.companiesFile });
  assert.ok(reads.filter((r) => r.startsWith("lever:")).length < dead.length, `${reads.length} reads`);
  assert.ok(result.stats.boards.skipped > 0);
  assert.match(result.notes.join(" "), /lever stopped answering/);
});

test("at most four jobs from one company while others match; the rest fill the answer", async () => {
  const lots: Board = { companyName: null, jobs: Array.from({ length: 7 }, (_, i) => job(`p${i}`, `Payments Engineer ${i}`)) };
  const { deps } = fakes({ "ashby:payco": lots, "greenhouse:acme": { companyName: "Acme", jobs: [job("a1", "Payments Engineer, Cards")] } });
  const five = await findJobs({ query: "payments engineer", limit: 5 }, deps);
  assert.equal(five.jobs.filter((j) => j.company === "PayCo").length, 4);
  assert.equal(five.jobs.filter((j) => j.company === "Acme").length, 1);
  const all = await findJobs({ query: "payments engineer", limit: 20 }, deps);
  assert.equal(all.jobs.length, 8);
});

test("the cache on this machine: read back, skipped when fresh, wiped, and expired", async () => {
  const cacheDir = tempDir("tukole-live-cache-");
  const { deps, reads } = fakes(BOARDS, { cacheDir });
  const first = await findJobs({ query: "payments engineer" }, deps);
  // Writes finish in the background.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const before = reads.length;
  const second = await findJobs({ query: "payments engineer" }, deps);
  assert.equal(reads.length, before, "the second search read nothing");
  assert.ok(second.stats.cacheHits >= 2);
  assert.deepEqual(second.jobs.map((j) => j.url), first.jobs.map((j) => j.url));
  assert.ok(second.jobs.every((j) => j.postedAt === null || !Number.isNaN(Date.parse(j.postedAt))));
  await findJobs({ query: "payments engineer", fresh: true }, deps);
  assert.ok(reads.length > before, "fresh reads again");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(readdirSync(cacheDir).length > 0);
  writeFileSync(path.join(cacheDir, "notes.txt"), "not the cache's");
  assert.ok((await wipeCache(cacheDir)) > 0);
  assert.deepEqual(readdirSync(cacheDir), ["notes.txt"]);

  let now = 0;
  const cache = new LiveCache(cacheDir, { now: () => now });
  await cache.set("board", "k", { a: 1 });
  assert.deepEqual(await cache.get("board", "k"), { a: 1 });
  now = CACHE_TTL_MS.board + 1;
  assert.equal(await cache.get("board", "k"), null);
  assert.equal(await new LiveCache(cacheDir, { now: () => 0, reads: false }).get("board", "k"), null);
});

test("a slow listing feed does not hold up an answer that is already full", async () => {
  const slow = (_words: string, signal: AbortSignal): Promise<Listing[]> =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  const { deps } = fakes(BOARDS, { listings: [["Slow feed", slow]] });
  const started = Date.now();
  const result = await findJobs({ query: "payments engineer", limit: 2, deadlineMs: 5_000 }, deps);
  assert.ok(Date.now() - started < 1_000, `took ${Date.now() - started} ms`);
  assert.equal(result.jobs.length, 2);
});

test("only the asked-for sources are used", async () => {
  const listing: Listing = { source: "Remotive", title: "Payments Engineer", company: "Far", url: "https://remotive.example.test/9", location: "Remote", remote: true, postedAt: daysAgo(1), description: "Payments.", hadHiddenText: false, pay: null };
  const { deps, reads } = fakes(BOARDS, { listings: [["Remotive", async () => [listing]]] });
  const result = await findJobs({ query: "payments engineer", sources: ["listings"] }, deps);
  assert.equal(reads.length, 0);
  assert.deepEqual(result.jobs.map((j) => j.company), ["Far"]);
});

test("the limiter keeps to its caps, starts the highest priority first, and drops waiting work when stopped", async () => {
  const limiter = new Limiter(2, 3);
  const stop = new AbortController();
  const order: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const runs = ["a1", "a2", "a3", "b1"].map((name) =>
    limiter.run(name[0]!, name === "a3" ? 9 : 1, async () => {
      order.push(name);
      await gate;
    }, stop.signal),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(order, ["a1", "a2", "b1"]);
  assert.equal(limiter.running("a"), 2);
  const late = limiter.run("c", 5, async () => order.push("c"), stop.signal);
  release();
  await Promise.all(runs);
  await late;
  // a3 waited for a's cap, and then went before nothing else; c had room at once after b1's slot freed.
  assert.ok(order.includes("a3") && order.includes("c"));
  const blocked = new Limiter(1, 1);
  const hold = blocked.run("x", 1, () => new Promise((resolve) => setTimeout(resolve, 50)), stop.signal);
  const waiting = blocked.run("x", 1, async () => "ran", stop.signal);
  stop.abort(new Error("stop"));
  await assert.rejects(waiting);
  await hold;
});
