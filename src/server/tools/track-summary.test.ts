import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ensureHome, homePaths } from "../../store/home.ts";
import { Store } from "../../store/store.ts";
import type { ToolContext } from "./tool.ts";
import { listApplications } from "./track.ts";

let dir: string;
let store: Store;
let ctx: ToolContext;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-track-"));
  const home = homePaths(path.join(dir, "Tukole"));
  await ensureHome(home);
  store = new Store(home.dbFile);
  const stages = ["applied", "sent, not confirmed", "waiting for the emailed code"];
  // 500 applications, written straight to the store: the company limit is the tools' rule, not the store's.
  for (let n = 0; n < 500; n++) {
    store.addApplication({
      jobId: null, company: `Company ${n % 250}`, title: `Role ${n}`, url: `https://jobs.example.com/${n}`, appliedAt: "2026-12-01T00:00:00Z",
      how: "recorded on the user's word", confirmed: n % 3 === 0, resumeFile: `/tmp/resume-${n}.pdf`, stage: stages[n % 3]!,
    });
  }
  ctx = { home, store } as unknown as ToolContext;
});
after(async () => {
  store?.close();
  await rm(dir, { recursive: true, force: true });
});

test("summary_only gives the counts without any application or company name, and they agree with the full list", async () => {
  const full = (await listApplications.run({}, ctx)) as { total: number; listed: number; stages: Record<string, number>; applications: { stage: string }[] };
  const summary = await listApplications.run({ summary_only: true }, ctx);
  assert.equal(summary.total, 500);
  assert.equal(summary.listed, 500);
  assert.equal("applications" in summary, false);
  assert.equal("companies_at_the_limit" in summary, false);
  assert.doesNotMatch(JSON.stringify(summary), /Company|example\.com|resume-/);
  const counted: Record<string, number> = {};
  for (const a of full.applications) counted[a.stage] = (counted[a.stage] ?? 0) + 1;
  assert.deepEqual(summary.stages, counted);
  assert.deepEqual(full.stages, counted);
  assert.ok(JSON.stringify(summary).length < 200, "a summary stays small");
});

test("a company filter that matches nothing gives zero listed, and the tracker's total", async () => {
  const none = await listApplications.run({ company: "Nobody Inc", summary_only: true }, ctx);
  assert.deepEqual(none, { total: 500, listed: 0, stages: {} });
  const one = (await listApplications.run({ company: "Company 7", summary_only: true }, ctx)) as { listed: number };
  assert.ok(one.listed >= 2, String(one.listed));
});

test("a recorded moment is shown as the user's own calendar day; the stored time is kept", async () => {
  const { localDay } = await import("./shared.ts");
  assert.equal(localDay("2026-12-01T01:15:00.000Z", "America/New_York"), "2026-11-30");
  assert.equal(localDay("2026-12-31T16:20:00.000Z", "Asia/Tokyo"), "2027-01-01");
  assert.equal(localDay("2026-12-12T15:00:00.000Z", "UTC"), "2026-12-12");
  assert.equal(localDay("not a date"), "not a date");
});
