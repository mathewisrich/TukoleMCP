import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ensureHome, homePaths } from "../../store/home.ts";
import { Store } from "../../store/store.ts";
import { Refusal } from "../refusal.ts";
import { findJobs } from "./find.ts";
import type { ToolContext } from "./tool.ts";

const NOW = new Date("2026-12-01T12:00:00.000Z");
let dir: string;
let store: Store;
let ctx: ToolContext;
type SavedList = { listed: number; total_saved?: number; next_saved_after?: string; notes?: string[]; jobs: { id: number }[] };

const add = (n: number): number =>
  store.upsertJob(
    { title: `Engineer ${n}`, company: "Example Co", location: "Remote", remote: true, url: `https://jobs.example.com/${n}`, applyUrl: `https://jobs.example.com/${n}`, postedAt: null, payMin: null, payMax: null, payCurrency: null, yearsRequired: null, flags: [], source: { kind: "link" }, score: null, why: [] },
    NOW,
  ).id;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-saved-"));
  const home = homePaths(path.join(dir, "Tukole"));
  await ensureHome(home);
  store = new Store(home.dbFile);
  // The web is never searched on this path: a search would fail the test.
  const findLive = (): never => assert.fail("saved_only never searches");
  ctx = { home, store, now: () => NOW, findLive, progress: async () => undefined, signal: new AbortController().signal } as unknown as ToolContext;
});
after(async () => {
  store?.close();
  await rm(dir, { recursive: true, force: true });
});

test("an empty shortlist says so", async () => {
  const empty = (await findJobs.run({ saved_only: true }, ctx)) as SavedList;
  assert.equal(empty.listed, 0);
  assert.equal(empty.total_saved, 0);
  assert.equal(empty.next_saved_after, undefined);
  assert.match(empty.notes?.[0] ?? "", /No jobs are saved yet/);
});

test("saved jobs seen at one moment come in pages of 50 then 5, newest id first, none twice", async () => {
  const ids: number[] = [];
  for (let n = 1; n <= 56; n++) ids.push(add(n));
  // One job is found but not saved: it is never listed.
  for (const id of ids.slice(0, 55)) store.setJobStatus(id, "saved");
  const first = (await findJobs.run({ saved_only: true }, ctx)) as SavedList;
  assert.equal(first.listed, 50);
  assert.equal(first.total_saved, 55);
  assert.ok(first.next_saved_after);
  const rest = (await findJobs.run({ saved_only: true, saved_after: first.next_saved_after }, ctx)) as SavedList;
  assert.equal(rest.listed, 5);
  assert.equal(rest.next_saved_after, undefined);
  const seen = [...first.jobs, ...rest.jobs].map((j) => j.id);
  assert.deepEqual(seen, ids.slice(0, 55).reverse());
  assert.equal(new Set(seen).size, 55);
  // Past the end: an empty page that is not an empty shortlist.
  const lastId = rest.jobs.at(-1)!.id;
  const beyond = (await findJobs.run({ saved_only: true, saved_after: `${NOW.toISOString()}~${lastId}` }, ctx)) as SavedList;
  assert.equal(beyond.listed, 0);
  assert.equal(beyond.total_saved, 55);
  assert.match(beyond.notes?.[0] ?? "", /No more saved jobs/);
  // Listing changes nothing: every job keeps its status.
  assert.equal(store.job(ids[55]!)?.status, "new");
  assert.equal(store.job(ids[0]!)?.status, "saved");
});

test("saved_after without saved_only, or one Tukole did not give, is refused before any search", async () => {
  await assert.rejects(findJobs.run({ saved_after: `${NOW.toISOString()}~3` }, ctx), Refusal);
  await assert.rejects(findJobs.run({ saved_only: true, saved_after: "page 2" }, ctx), Refusal);
});
