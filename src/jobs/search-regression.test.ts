import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { FeedJob } from "./feeds/types.ts";
import { greenhouseWithText } from "./live/deps.ts";
import { findJobs } from "./live/search.ts";
import type { LiveDeps, LiveRequest } from "./live/types.ts";

const now = new Date("2026-12-13T12:00:00Z");
const dir = mkdtempSync(path.join(tmpdir(), "tukole-search-regression-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const companiesFile = path.join(dir, "companies.json");
const tokens = ["birch", "cedar", "oak"];
writeFileSync(companiesFile, JSON.stringify({ candidates: [] }));
writeFileSync(path.join(dir, "greenhouse.jsonl"), tokens.map(slug =>
  JSON.stringify({ slug, name: slug, jobs: 12, status: "ok", checked: "2026-12-12" })).join("\n") + "\n");

function role(id: number, changes: Partial<FeedJob> = {}): FeedJob {
  return {
    externalId: String(id), title: "Software Engineer", url: `https://example.test/jobs/${id}`,
    location: `Office ${id}, Boston, MA`, department: null, remote: false,
    postedAt: new Date(now.getTime() - 86400000), description: "Develop tools for customer support.",
    hadHiddenText: false, pay: null, ...changes,
  };
}

// Distinct offices keep the deduplicator from collapsing valid matches. All three readers are local.
function search(jobs: FeedJob[], request: LiveRequest = {}) {
  const deps: LiveDeps = {
    boardsDir: dir, companiesFile, listings: [], cacheDir: null, webSearch: null, now: () => now,
    async readBoard(_ats, token) {
      return { companyName: token, jobs: jobs.filter((_, i) => tokens[i % tokens.length] === token) };
    },
    async jobText() { throw Error("All mock jobs include descriptions"); },
  };
  return findJobs({ query: "software engineer", sources: ["boards"], ...request }, deps);
}

const stale = role(1, { postedAt: new Date(now.getTime() - 400 * 86400000) });
test("default search leaves out a 400-day-old opening but keeps a recent one", async () => {
  const { jobs } = await search([stale, role(2)]);
  assert.deepEqual(jobs.map(j => j.url), [role(2).url]);
});

test("an explicit request for older jobs includes the 400-day-old opening", async () => {
  const { jobs } = await search([stale, role(2)], { olderThanDays: 60 });
  assert.deepEqual(jobs.map(j => j.url), [stale.url]);
});

const grad = { query: "new grad software engineer" };
for (const requirement of ["A PhD is required.", "Requires 2+ years of experience."]) {
  test(`new grad excludes a contradictory requirement even with a new grad title: ${requirement}`, async () => {
    const title = "New Grad Software Engineer";
    const { jobs } = await search([role(1, { title, description: requirement }), role(2, { title })], grad);
    assert.deepEqual(jobs.map(j => j.url), [role(2).url]);
  });
}
for (const [title, description] of [
  ["Software Engineer, New College Grad", "Build tools for support."],
  ["Software Engineer", "0-2 years of experience."],
  ["Software Engineer", "Build tools for support."],
] as const) {
  test(`new grad keeps ${title} with "${description}"`, async () => {
    const { jobs } = await search([role(1, { title, description })], grad);
    assert.deepEqual(jobs.map(j => j.url), [role(1).url]);
  });
}

for (const count of [15, 7]) {
  test(`ten requested with ${count} total matches across three boards`, async () => {
    const result = await search(Array.from({ length: count }, (_, i) => role(i)), { limit: 10 });
    assert.equal(result.jobs.length, Math.min(count, 10));
    assert.equal(new Set(result.jobs.map(j => j.url)).size, result.jobs.length);
    if (count < 10) {
      assert.equal(result.stats.boards.read, 3);
      assert.match(result.notes.join(" "), /ran out|exhausted|only 7|no more|all .*boards/i);
    }
  });
}

const pay = { min: 950000, max: 1000000, currency: "USD" };
test("unusually high pay stays visible with its original range", async () => {
  const result = await search([role(1, { pay })]);
  assert.deepEqual(result.jobs.map(j => j.pay), [pay]);
});

test("unusually high pay carries a warning", async () => {
  const result = await search([role(1, { pay })]);
  assert.match([...result.jobs[0]!.flags, ...result.notes].join(" "), /suspect|unusual|outlier|verify|check the pay/i);
});

test("Greenhouse uses updated_at only when first_published is missing", async () => {
  const original = globalThis.fetch;
  const published = "2026-12-01T00:00:00Z";
  const updated = "2026-12-10T00:00:00Z";
  const row = { title: "Software Engineer", content: "Build tools.", updated_at: updated };
  try {
    globalThis.fetch = async () => Response.json({ jobs: [
      { ...row, id: 1, absolute_url: role(1).url },
      { ...row, id: 2, absolute_url: role(2).url, first_published: published },
    ] });
    const board = await greenhouseWithText("birch", AbortSignal.timeout(2000));
    assert.deepEqual(board?.jobs.map(j => j.postedAt), [new Date(updated), new Date(published)]);
  } finally {
    globalThis.fetch = original;
  }
});
