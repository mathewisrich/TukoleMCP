import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { jobKey, MIGRATIONS, Store, type NewJob } from "./store.ts";

const job = (url: string, extra: Partial<NewJob> = {}): NewJob => ({
  title: "AI Engineer", company: "Delta AI", location: "Remote", remote: true, url, applyUrl: url, postedAt: null, payMin: null, payMax: null,
  payCurrency: null, yearsRequired: null, flags: [], source: { kind: "link" }, score: null, why: [], ...extra,
});

async function withStore(run: (store: Store, file: string) => Promise<void> | void): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), "tukole-store-"));
  const file = path.join(dir, "tukole.db");
  const store = new Store(file);
  try {
    await run(store, file);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("a job's address is its key: tracking parameters and the fragment do not make a second job", () => {
  assert.equal(jobKey("https://x.com/jobs/1?utm_source=a&gh_src=b#apply"), jobKey("https://x.com/jobs/1"));
  assert.notEqual(jobKey("https://x.com/jobs/1"), jobKey("https://x.com/jobs/2"));
});

test("a job found again keeps its id, status and posting text, and gains facts it lacked", () =>
  withStore((store) => {
    const now = new Date("2026-12-11T12:00:00Z");
    const first = store.upsertJob(job("https://x.com/jobs/1"), now);
    store.setJobStatus(first.id, "saved");
    store.setPosting(first.id, "We pay $100,000.", { flags: ["sponsors_visa"], payMin: 100000, payMax: 100000, payCurrency: "USD", yearsRequired: null });
    const again = store.upsertJob(job("https://x.com/jobs/1?utm_source=feed", { postedAt: "2026-12-10T00:00:00Z" }), now);
    assert.equal(again.id, first.id);
    assert.equal(again.status, "saved");
    assert.equal(again.description, "We pay $100,000.");
    assert.deepEqual(again.flags, ["sponsors_visa"]);
    assert.equal(again.payMin, 100000);
    assert.equal(again.payCurrency, "USD");
    assert.equal(again.postedAt, "2026-12-10T00:00:00Z");
    assert.deepEqual(store.jobsWithStatus("saved", 10).map((j) => j.id), [first.id]);
  }));

test("pay read from a posting keeps the posting's currency, and pay the board stated is kept as it was", () =>
  withStore((store) => {
    const now = new Date("2026-12-11T12:00:00Z");
    const london = store.upsertJob(job("https://x.com/jobs/london"), now);
    store.setPosting(london.id, "Salary £80,000 - £100,000.", { flags: [], payMin: 80000, payMax: 100000, payCurrency: "GBP", yearsRequired: null });
    assert.deepEqual([store.job(london.id)!.payMin, store.job(london.id)!.payCurrency], [80000, "GBP"]);
    const stated = store.upsertJob(job("https://x.com/jobs/berlin", { payMin: 70000, payMax: 90000, payCurrency: "EUR" }), now);
    store.setPosting(stated.id, "Salary £80,000 - £100,000.", { flags: [], payMin: 80000, payMax: 100000, payCurrency: "GBP", yearsRequired: null });
    assert.deepEqual([store.job(stated.id)!.payMin, store.job(stated.id)!.payCurrency], [70000, "EUR"]);
  }));

test("an application is recorded once per job and marks the job applied", () =>
  withStore((store) => {
    const now = new Date("2026-12-11T12:00:00Z");
    const j = store.upsertJob(job("https://x.com/jobs/1"), now);
    const a = { jobId: j.id, company: "Delta AI", title: "AI Engineer", url: j.url, appliedAt: now.toISOString(), how: "test", confirmed: true, resumeFile: null, stage: "applied" };
    store.addApplication(a);
    assert.equal(store.job(j.id)!.status, "applied");
    assert.throws(() => store.addApplication(a), /UNIQUE/i);
    // One found elsewhere has no job; several of those are fine.
    store.addApplication({ ...a, jobId: null, title: "Other" });
    store.addApplication({ ...a, jobId: null, title: "Another" });
    assert.equal(store.applications().length, 3);
  }));

test("answers are remembered by question, a newer answer replaces an older one", () =>
  withStore((store) => {
    const now = new Date("2026-12-11T12:00:00Z");
    store.rememberAnswer("how did you hear about us", "How did you hear about us?", "A friend", now);
    store.rememberAnswer("how did you hear about us", "How did you hear about us?", "The job board", now);
    assert.deepEqual(store.formAnswers().map((a) => a.answer), ["The job board"]);
  }));

test("one approved resume per job: approving another replaces it", () =>
  withStore((store) => {
    const now = new Date("2026-12-11T12:00:00Z");
    const j = store.upsertJob(job("https://x.com/jobs/1"), now);
    const r = { jobId: j.id, file: "/tmp/a.pdf", preview: null, pages: 1, lines: [], leftOut: [], madeAt: now.toISOString() };
    const one = store.addResume(r);
    const two = store.addResume({ ...r, file: "/tmp/b.pdf" });
    assert.equal(store.approvedResume(j.id), null, "a proposed resume is not attached");
    store.approveResume(one.id, now);
    store.approveResume(two.id, now);
    assert.equal(store.approvedResume(j.id)!.file, "/tmp/b.pdf");
    assert.equal(store.resume(one.id)!.status, "replaced");
  }));

test("a job marked not sent keeps that row and can hold one live application beside it", () =>
  withStore((store) => {
    const now = new Date("2026-12-11T12:00:00Z");
    const j = store.upsertJob(job("https://x.com/jobs/2"), now);
    const a = { jobId: j.id, company: "Delta AI", title: "AI Engineer", url: j.url, appliedAt: now.toISOString(), how: "test", confirmed: false, resumeFile: null, stage: "sent, not confirmed" };
    const first = store.addApplication(a);
    store.markNotSent(first.id, "not sent");
    assert.equal(store.job(j.id)!.status, "saved");
    const again = store.addApplication({ ...a, confirmed: true, stage: "applied" });
    assert.equal(store.job(j.id)!.status, "applied");
    assert.deepEqual(store.applications().map((x) => [x.id, x.stage]).sort(), [[first.id, "not sent"], [again.id, "applied"]]);
    // Still one live application per job.
    assert.throws(() => store.addApplication(a), /UNIQUE/i);
  }));

test("a database from 0.1.0 moves forward once: its applications stay, and a job marked not sent can be sent again", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "tukole-store-"));
  const file = path.join(dir, "tukole.db");
  try {
    // As 0.1.0 left it: the first step only.
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS[0]!);
    old.exec("pragma user_version = 1");
    old.exec("insert into jobs (key, title, company, location, url, apply_url, found_at, seen_at) values ('k', 'AI Engineer', 'Delta AI', 'Remote', 'https://x.com/jobs/3', 'https://x.com/jobs/3', '2026-12-11T12:00:00Z', '2026-12-11T12:00:00Z')");
    old.exec("insert into applications (job_id, company, title, applied_at, how, stage) values (1, 'Delta AI', 'AI Engineer', '2026-12-11T12:00:00Z', 'test', 'sent, not confirmed')");
    old.close();
    const store = new Store(file);
    try {
      assert.equal(store.applications().length, 1);
      store.markNotSent(1, "not sent");
      const a = { jobId: 1, company: "Delta AI", title: "AI Engineer", url: "", appliedAt: "2026-12-12T12:00:00Z", how: "test", confirmed: true, resumeFile: null, stage: "applied" };
      store.addApplication(a);
      assert.throws(() => store.addApplication(a), /UNIQUE/i);
      assert.equal(store.applications().length, 2);
    } finally {
      store.close();
    }
    const check = new DatabaseSync(file);
    assert.equal((check.prepare("pragma user_version").get() as { user_version: number }).user_version, MIGRATIONS.length);
    check.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the database opens again with its data, and the migration is not run twice", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "tukole-store-"));
  const file = path.join(dir, "tukole.db");
  try {
    const first = new Store(file);
    first.upsertJob(job("https://x.com/jobs/1"), new Date());
    first.close();
    const second = new Store(file);
    assert.equal(second.jobByUrl("https://x.com/jobs/1")!.title, "AI Engineer");
    second.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
