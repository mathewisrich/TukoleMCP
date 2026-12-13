import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/**
 * Tukole's own small database: one SQLite file in the user's
 * Tukole folder, through Node's built-in node:sqlite. No server runs; the file
 * is opened when a tool needs it. It holds jobs found or saved, applications,
 * answers the user gave to form questions, resumes made, forms filled, and
 * proposed changes to the facts file.
 *
 * The schema only ever moves forward: each step below runs once, in order, and
 * is never edited after it ships.
 */

export const MIGRATIONS: readonly string[] = [
  `create table jobs (
     id integer primary key,
     key text not null unique,
     title text not null,
     company text not null,
     location text not null default '',
     remote integer not null default 0,
     url text not null,
     apply_url text not null,
     posted_at text,
     pay_min integer,
     pay_max integer,
     pay_currency text,
     years_required integer,
     flags text not null default '[]',
     source text not null default '{}',
     description text,
     score integer,
     why text not null default '[]',
     status text not null default 'new',
     found_at text not null,
     seen_at text not null
   );
   create table applications (
     id integer primary key,
     job_id integer references jobs(id),
     company text not null,
     title text not null,
     url text not null default '',
     applied_at text not null,
     how text not null,
     confirmed integer not null default 0,
     resume_file text,
     stage text not null default 'applied'
   );
   create unique index applications_one_per_job on applications(job_id) where job_id is not null;
   create table form_answers (
     question_key text primary key,
     question text not null,
     answer text not null,
     saved_at text not null
   );
   create table resumes (
     id integer primary key,
     job_id integer not null references jobs(id),
     file text not null,
     preview text,
     pages integer not null,
     status text not null default 'proposed',
     lines text not null default '[]',
     left_out text not null default '[]',
     made_at text not null,
     approved_at text
   );
   create table fills (
     id integer primary key,
     job_id integer not null references jobs(id),
     url text not null,
     filled integer not null,
     needs_you integer not null,
     report text not null,
     screenshot text,
     must_clear text not null default '[]',
     filled_at text not null
   );
   create table proposals (
     id integer primary key,
     kind text not null,
     file text not null,
     summary text not null default '',
     made_at text not null,
     applied_at text
   );`,
  // One live application per job. A row the user marked "not sent" stays as history beside it, so the job can be sent
  // again and recorded.
  `drop index applications_one_per_job;
   create unique index applications_one_live_per_job on applications(job_id) where job_id is not null and stage <> 'not sent';`,
];

export type JobStatus = "new" | "saved" | "skipped" | "applied";

/** Where a job came from, so its posting can be read again. */
export type JobSource =
  | { kind: "board"; ats: string; token: string; externalId: string }
  | { kind: "listing"; feed: string }
  | { kind: "link" };

export interface StoredJob {
  id: number;
  title: string;
  company: string;
  location: string;
  remote: boolean;
  url: string;
  applyUrl: string;
  postedAt: string | null;
  payMin: number | null;
  payMax: number | null;
  payCurrency: string | null;
  yearsRequired: number | null;
  flags: string[];
  source: JobSource;
  description: string | null;
  score: number | null;
  why: string[];
  status: JobStatus;
  foundAt: string;
}

export type NewJob = Omit<StoredJob, "id" | "status" | "foundAt" | "description"> & { description?: string | null };

export interface StoredApplication {
  id: number;
  jobId: number | null;
  company: string;
  title: string;
  url: string;
  appliedAt: string;
  how: string;
  confirmed: boolean;
  resumeFile: string | null;
  stage: string;
}

export interface StoredResume {
  id: number;
  jobId: number;
  file: string;
  preview: string | null;
  pages: number;
  status: "proposed" | "approved" | "replaced";
  lines: { id: string; text: string; status: "yours" | "reworded" | "kept the user's wording"; why?: string }[];
  leftOut: string[];
  madeAt: string;
  approvedAt: string | null;
}

export interface StoredFill {
  id: number;
  jobId: number;
  url: string;
  filled: number;
  needsYou: number;
  report: unknown;
  screenshot: string | null;
  mustClear: string[];
  filledAt: string;
}

type Row = Record<string, SQLInputValue>;

const json = <T>(text: unknown, fallback: T): T => {
  try {
    return typeof text === "string" ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
};
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function jobOf(r: Row): StoredJob {
  return {
    id: Number(r["id"]),
    title: String(r["title"]),
    company: String(r["company"]),
    location: String(r["location"]),
    remote: Number(r["remote"]) === 1,
    url: String(r["url"]),
    applyUrl: String(r["apply_url"]),
    postedAt: str(r["posted_at"]),
    payMin: num(r["pay_min"]),
    payMax: num(r["pay_max"]),
    payCurrency: str(r["pay_currency"]),
    yearsRequired: num(r["years_required"]),
    flags: json<string[]>(r["flags"], []),
    source: json<JobSource>(r["source"], { kind: "link" }),
    description: str(r["description"]),
    score: num(r["score"]),
    why: json<string[]>(r["why"], []),
    status: String(r["status"]) as JobStatus,
    foundAt: String(r["found_at"]),
  };
}

function applicationOf(r: Row): StoredApplication {
  return {
    id: Number(r["id"]),
    jobId: num(r["job_id"]),
    company: String(r["company"]),
    title: String(r["title"]),
    url: String(r["url"]),
    appliedAt: String(r["applied_at"]),
    how: String(r["how"]),
    confirmed: Number(r["confirmed"]) === 1,
    resumeFile: str(r["resume_file"]),
    stage: String(r["stage"]),
  };
}

function resumeOf(r: Row): StoredResume {
  return {
    id: Number(r["id"]),
    jobId: Number(r["job_id"]),
    file: String(r["file"]),
    preview: str(r["preview"]),
    pages: Number(r["pages"]),
    status: String(r["status"]) as StoredResume["status"],
    lines: json<StoredResume["lines"]>(r["lines"], []),
    leftOut: json<string[]>(r["left_out"], []),
    madeAt: String(r["made_at"]),
    approvedAt: str(r["approved_at"]),
  };
}

/** The same job seen twice has one row: it is known by its own page's address. */
export function jobKey(url: string): string {
  try {
    const u = new URL(url.trim());
    for (const p of [...u.searchParams.keys()]) if (/^(utm_|ref$|source$|gh_src$|lever-source)/i.test(p)) u.searchParams.delete(p);
    u.hash = "";
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec("pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 3000;");
    const version = Number((this.db.prepare("pragma user_version").get() as Row)["user_version"]);
    for (let step = version; step < MIGRATIONS.length; step++) {
      this.db.exec("begin");
      try {
        this.db.exec(MIGRATIONS[step]!);
        this.db.exec(`pragma user_version = ${step + 1}`);
        this.db.exec("commit");
      } catch (err) {
        this.db.exec("rollback");
        throw err;
      }
    }
  }

  close(): void {
    this.db.close();
  }

  // ------------------------------------------------------------ jobs

  /** Saves a job found now, or brings a known one up to date. Its status and posting text are kept. */
  upsertJob(job: NewJob, now: Date): StoredJob {
    const at = now.toISOString();
    const key = jobKey(job.url);
    this.db
      .prepare(
        `insert into jobs (key, title, company, location, remote, url, apply_url, posted_at, pay_min, pay_max, pay_currency, years_required, flags, source, description, score, why, found_at, seen_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(key) do update set title = excluded.title, company = excluded.company, location = excluded.location, remote = excluded.remote,
           apply_url = excluded.apply_url, posted_at = coalesce(excluded.posted_at, jobs.posted_at), pay_min = coalesce(excluded.pay_min, jobs.pay_min),
           pay_max = coalesce(excluded.pay_max, jobs.pay_max), pay_currency = coalesce(excluded.pay_currency, jobs.pay_currency),
           years_required = coalesce(excluded.years_required, jobs.years_required),
           flags = case when excluded.flags = '[]' then jobs.flags else excluded.flags end,
           description = coalesce(excluded.description, jobs.description),
           score = coalesce(excluded.score, jobs.score), why = excluded.why, seen_at = excluded.seen_at`,
      )
      .run(
        key, job.title, job.company, job.location, job.remote ? 1 : 0, job.url, job.applyUrl, job.postedAt, job.payMin, job.payMax, job.payCurrency,
        job.yearsRequired, JSON.stringify(job.flags), JSON.stringify(job.source), job.description ?? null, job.score, JSON.stringify(job.why), at, at,
      );
    return jobOf(this.db.prepare("select * from jobs where key = ?").get(key) as Row);
  }

  job(id: number): StoredJob | null {
    const row = this.db.prepare("select * from jobs where id = ?").get(id) as Row | undefined;
    return row ? jobOf(row) : null;
  }

  jobByUrl(url: string): StoredJob | null {
    const row = this.db.prepare("select * from jobs where key = ?").get(jobKey(url)) as Row | undefined;
    return row ? jobOf(row) : null;
  }

  /** Every company with a job in the folder, each once. */
  companies(): string[] {
    return (this.db.prepare("select distinct company from jobs").all() as { company: string }[]).map((r) => r.company);
  }

  /**
   * The saved jobs, newest first, a page at a time: after is where the last page ended (its last job's seen_at and id),
   * so jobs seen at the same moment are neither repeated nor skipped. next is where this page ends, when more follow.
   */
  savedJobs(limit: number, after: { seenAt: string; id: number } | null): { jobs: StoredJob[]; next: { seenAt: string; id: number } | null; total: number } {
    const rows = (
      after
        ? this.db.prepare("select * from jobs where status = 'saved' and (seen_at, id) < (?, ?) order by seen_at desc, id desc limit ?").all(after.seenAt, after.id, limit + 1)
        : this.db.prepare("select * from jobs where status = 'saved' order by seen_at desc, id desc limit ?").all(limit + 1)
    ) as Row[];
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const total = Number((this.db.prepare("select count(*) as n from jobs where status = 'saved'").get() as { n: number }).n);
    return { jobs: page.map(jobOf), next: rows.length > limit && last ? { seenAt: String(last["seen_at"]), id: Number(last["id"]) } : null, total };
  }

  jobsWithStatus(status: JobStatus, limit: number): StoredJob[] {
    return (this.db.prepare("select * from jobs where status = ? order by seen_at desc limit ?").all(status, limit) as Row[]).map(jobOf);
  }

  setJobStatus(id: number, status: JobStatus): void {
    this.db.prepare("update jobs set status = ? where id = ?").run(status, id);
  }

  /** Keeps a posting's text once read, with what was read from it. Pay the board stated stays, in its own currency. */
  setPosting(
    id: number,
    description: string,
    facts: { flags: string[]; payMin: number | null; payMax: number | null; payCurrency: string | null; yearsRequired: number | null },
  ): void {
    this.db
      .prepare(
        `update jobs set description = ?, flags = ?, pay_min = coalesce(pay_min, ?), pay_max = coalesce(pay_max, ?),
           pay_currency = case when pay_min is null and ? is not null then ? else pay_currency end, years_required = coalesce(years_required, ?) where id = ?`,
      )
      .run(description, JSON.stringify(facts.flags), facts.payMin, facts.payMax, facts.payMin, facts.payCurrency, facts.yearsRequired, id);
  }

  // ------------------------------------------------------------ applications

  applications(): StoredApplication[] {
    return (this.db.prepare("select * from applications order by applied_at desc, id desc").all() as Row[]).map(applicationOf);
  }

  /** Marks an application as never having reached the company. The row stays, so the tracker keeps its history. */
  markNotSent(id: number, stage: string): StoredApplication | null {
    const row = this.db.prepare("select * from applications where id = ?").get(id) as Row | undefined;
    if (!row) return null;
    this.db.prepare("update applications set stage = ? where id = ?").run(stage, id);
    const jobId = row["job_id"] === null ? null : Number(row["job_id"]);
    if (jobId !== null) this.setJobStatus(jobId, "saved");
    return applicationOf(this.db.prepare("select * from applications where id = ?").get(id) as Row);
  }

  addApplication(a: Omit<StoredApplication, "id">): StoredApplication {
    const result = this.db
      .prepare("insert into applications (job_id, company, title, url, applied_at, how, confirmed, resume_file, stage) values (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(a.jobId, a.company, a.title, a.url, a.appliedAt, a.how, a.confirmed ? 1 : 0, a.resumeFile, a.stage);
    if (a.jobId !== null) this.setJobStatus(a.jobId, "applied");
    return applicationOf(this.db.prepare("select * from applications where id = ?").get(Number(result.lastInsertRowid)) as Row);
  }

  // ------------------------------------------------------------ form answers

  formAnswers(): { key: string; question: string; answer: string }[] {
    return (this.db.prepare("select * from form_answers order by saved_at").all() as Row[]).map((r) => ({ key: String(r["question_key"]), question: String(r["question"]), answer: String(r["answer"]) }));
  }

  rememberAnswer(key: string, question: string, answer: string, now: Date): void {
    this.db
      .prepare("insert into form_answers (question_key, question, answer, saved_at) values (?, ?, ?, ?) on conflict(question_key) do update set question = excluded.question, answer = excluded.answer, saved_at = excluded.saved_at")
      .run(key, question, answer, now.toISOString());
  }

  // ------------------------------------------------------------ resumes

  addResume(r: Omit<StoredResume, "id" | "status" | "approvedAt">): StoredResume {
    const result = this.db
      .prepare("insert into resumes (job_id, file, preview, pages, lines, left_out, made_at) values (?, ?, ?, ?, ?, ?, ?)")
      .run(r.jobId, r.file, r.preview, r.pages, JSON.stringify(r.lines), JSON.stringify(r.leftOut), r.madeAt);
    return this.resume(Number(result.lastInsertRowid))!;
  }

  resume(id: number): StoredResume | null {
    const row = this.db.prepare("select * from resumes where id = ?").get(id) as Row | undefined;
    return row ? resumeOf(row) : null;
  }

  /** The resume the user approved for a job: the one attached to its form. */
  approvedResume(jobId: number): StoredResume | null {
    const row = this.db.prepare("select * from resumes where job_id = ? and status = 'approved' order by approved_at desc limit 1").get(jobId) as Row | undefined;
    return row ? resumeOf(row) : null;
  }

  /** Approves one resume for its job; an earlier approved one for the same job is marked replaced. Its file is kept. */
  approveResume(id: number, now: Date): StoredResume {
    const r = this.resume(id);
    if (!r) throw new Error(`there is no resume ${id}`);
    this.db.prepare("update resumes set status = 'replaced' where job_id = ? and status = 'approved' and id <> ?").run(r.jobId, id);
    this.db.prepare("update resumes set status = 'approved', approved_at = ? where id = ?").run(now.toISOString(), id);
    return this.resume(id)!;
  }

  // ------------------------------------------------------------ fills

  addFill(f: Omit<StoredFill, "id">): StoredFill {
    const result = this.db
      .prepare("insert into fills (job_id, url, filled, needs_you, report, screenshot, must_clear, filled_at) values (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(f.jobId, f.url, f.filled, f.needsYou, JSON.stringify(f.report), f.screenshot, JSON.stringify(f.mustClear), f.filledAt);
    return { ...f, id: Number(result.lastInsertRowid) };
  }

  latestFill(jobId: number): StoredFill | null {
    const r = this.db.prepare("select * from fills where job_id = ? order by id desc limit 1").get(jobId) as Row | undefined;
    if (!r) return null;
    return {
      id: Number(r["id"]), jobId: Number(r["job_id"]), url: String(r["url"]), filled: Number(r["filled"]), needsYou: Number(r["needs_you"]),
      report: json<unknown>(r["report"], null), screenshot: str(r["screenshot"]), mustClear: json<string[]>(r["must_clear"], []), filledAt: String(r["filled_at"]),
    };
  }

  // ------------------------------------------------------------ proposals

  addProposal(kind: string, file: string, summary: string, now: Date): number {
    return Number(this.db.prepare("insert into proposals (kind, file, summary, made_at) values (?, ?, ?, ?)").run(kind, file, summary, now.toISOString()).lastInsertRowid);
  }

  proposal(id: number): { id: number; kind: string; file: string; summary: string; madeAt: string; appliedAt: string | null } | null {
    const r = this.db.prepare("select * from proposals where id = ?").get(id) as Row | undefined;
    return r ? { id: Number(r["id"]), kind: String(r["kind"]), file: String(r["file"]), summary: String(r["summary"]), madeAt: String(r["made_at"]), appliedAt: str(r["applied_at"]) } : null;
  }

  markProposalApplied(id: number, now: Date): void {
    this.db.prepare("update proposals set applied_at = ? where id = ?").run(now.toISOString(), id);
  }
}
