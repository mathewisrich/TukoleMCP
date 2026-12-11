import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { homePaths } from "../store/home.ts";
import type { FeedJob } from "./feeds/types.ts";
import { fromLive, searchDeps } from "./finder.ts";
import { liveDeps } from "./live/deps.ts";
import { findJobs } from "./live/search.ts";

test("the live search's cache lives in the user's folder, and no key means no web search", () => {
  const home = homePaths(path.join(tmpdir(), "tukole-test-home"));
  const deps = searchDeps(home, {});
  assert.equal(deps.cacheDir, path.join(home.cacheDir, "live"));
  assert.equal(deps.webSearch, null);
  assert.ok(deps.boardsDir.endsWith(path.join("data", "boards")));
});

test("the live search, with recorded board answers, gives jobs the store can keep", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tukole-live-mcp-"));
  try {
    const boardsDir = path.join(root, "boards");
    mkdirSync(boardsDir);
    writeFileSync(path.join(boardsDir, "greenhouse.jsonl"), `${JSON.stringify({ slug: "deltaai", name: "Delta AI", jobs: 2, status: "ok", checked: "2026-12-11" })}\n`);
    const companiesFile = path.join(root, "companies.json");
    writeFileSync(companiesFile, JSON.stringify({ candidates: [{ name: "Delta AI", tags: ["ai"], domain: "deltaai.test", boards: [["greenhouse", "deltaai"]] }] }));
    const now = new Date("2026-12-11T12:00:00Z");
    const job = (id: string, title: string): FeedJob => ({
      externalId: id, title, url: `https://boards.greenhouse.io/deltaai/jobs/${id}`, location: "Remote - US", remote: true, department: null,
      postedAt: new Date(now.getTime() - 2 * 86_400_000), description: "You will build models in Python. Students on OPT are welcome.", hadHiddenText: false, pay: null,
    });
    const reads: string[] = [];
    const deps = {
      ...liveDeps({ boardsDir, companiesFile, cacheDir: null, keys: null, listings: [], now: () => now }),
      readBoard: async (ats: string, token: string) => {
        reads.push(`${ats}/${token}`);
        return { companyName: "Delta AI", jobs: [job("1", "Machine Learning Engineer"), job("2", "Office Manager")] };
      },
      jobText: async () => null,
    };
    const result = await findJobs({ query: "machine learning engineer", remote: true, deadlineMs: 5000 }, deps);
    assert.deepEqual(reads, ["greenhouse/deltaai"]);
    assert.deepEqual(result.jobs.map((j) => j.title), ["Machine Learning Engineer"]);
    const kept = fromLive(result.jobs[0]!);
    assert.equal(kept.company, "Delta AI");
    assert.equal(kept.applyUrl, "https://boards.greenhouse.io/deltaai/jobs/1");
    assert.deepEqual(kept.source, { kind: "board", ats: "greenhouse", token: "deltaai", externalId: "1" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
