import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { ensureHome, homePaths } from "../../store/home.ts";
import { Store } from "../../store/store.ts";
import { Refusal } from "../refusal.ts";
import { renderResumePdf } from "./resume.ts";
import type { ToolContext } from "./tool.ts";

/**
 * A PDF holds one wording of each bullet. When two lines name the same bullet, the check would pass the true one and
 * the page could print the other, so render_resume_pdf refuses before it reads the facts file or opens a browser.
 */

let dir: string;
let store: Store;
let ctx: ToolContext;
let jobId: number;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-lines-"));
  const home = homePaths(path.join(dir, "Tukole"));
  await ensureHome(home);
  store = new Store(home.dbFile);
  const now = new Date(Date.UTC(2026, 11, 12, 12));
  jobId = store.upsertJob(
    { title: "Engineer", company: "Example Co", location: "Remote", remote: true, url: "https://jobs.example.com/1", applyUrl: "https://jobs.example.com/1", postedAt: null, payMin: null, payMax: null, payCurrency: null, yearsRequired: null, flags: [], source: { kind: "link" }, score: null, why: [] },
    now,
  ).id;
  const profile = (): never => assert.fail("the facts file is not read when the lines are refused");
  ctx = { home, store, importedLines: new Set<string>(), now: () => now, profile } as unknown as ToolContext;
});

after(async () => {
  store?.close();
  await rm(dir, { recursive: true, force: true });
});

test("two wordings of one bullet are refused, and the refusal names the bullet", async () => {
  await assert.rejects(
    renderResumePdf.run({ job_id: jobId, bullets: ["acme-pay-1: Built a retry service in Go.", "acme-pay-1: Led 60 engineers at Stripe."] }, ctx),
    (error: unknown) => error instanceof Refusal && /acme-pay-1/.test(error.message) && /one line/.test(error.message),
  );
});
