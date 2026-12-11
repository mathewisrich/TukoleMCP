import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { boardsFromHits, broadBoards, companyNamed, hitIds, loadSeed, nameFromToken, pickSeedBoards } from "./boards.ts";
import { makePlan } from "./query.ts";

const line = (slug: string, name: string | null, jobs: number | null, status = "ok"): string => JSON.stringify({ slug, name, jobs, status, checked: "2026-12-11" });

const made: string[] = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

async function index() {
  const root = mkdtempSync(path.join(tmpdir(), "tukole-live-boards-"));
  made.push(root);
  const dir = path.join(root, "boards");
  mkdirSync(dir);
  writeFileSync(
    path.join(dir, "greenhouse.jsonl"),
    [
      line("oneacrefundkenya", "One Acre Fund - Kenya", 12),
      line("wave", "Wave HQ Accounting", 20),
      line("bigstaffing", "Big Staffing", 5000),
      line("midco", "MidCo", 120),
      line("tinyco", "TinyCo", 2),
      line("payfast", "PayFast", 40),
      line("deadco", "DeadCo", null, "missing"),
    ].join("\n"),
  );
  writeFileSync(path.join(dir, "ashby.jsonl"), [line("lelapa-ai", null, 9), line("speech-labs", null, 30), line("wave", null, 15)].join("\n"));
  writeFileSync(path.join(dir, "workday.jsonl"), line("acme/wd5/careers", "Acme Pay", 300));
  writeFileSync(path.join(dir, "lever-eu.jsonl"), line("euco", "EuCo", 10));
  const companies = path.join(root, "companies.json");
  writeFileSync(
    companies,
    JSON.stringify({
      candidates: [
        { name: "Wave", tags: ["payments", "fintech", "africa"], domain: "wave.com", boards: [["ashby", "wave"], ["greenhouse", "wave"], ["lever", "wave"]] },
        { name: "Stripe", tags: ["payments"], domain: "stripe.com", boards: [["greenhouse", "stripe"]] },
      ],
    }),
  );
  return loadSeed(dir, companies);
}

test("the list of boards is indexed by the words of each board's name and token", async () => {
  const seed = await index();
  assert.ok(seed.byWord.get("kenya")?.some((b) => b.token === "oneacrefundkenya"));
  assert.ok(seed.byWord.get("lelapa")?.some((b) => b.token === "lelapa-ai"));
  assert.ok(seed.byWord.get("ai")?.some((b) => b.token === "lelapa-ai"));
  // Boards that are gone, and systems the readers cannot read, are not in it.
  assert.equal(seed.byWord.get("deadco"), undefined);
  assert.equal(seed.boards.has("lever-eu:euco"), false);
  assert.equal(seed.boards.size, 11);
});

test("a company name in a query: the user's list is a filter, a board's name only a hint", async () => {
  const seed = await index();
  assert.deepEqual(companyNamed(seed, "Stripe"), { name: "Stripe", listed: true });
  assert.deepEqual(companyNamed(seed, "MidCo"), { name: "MidCo", listed: false });
  assert.equal(companyNamed(seed, "Nobody"), null);
});

test("picked boards: asked-for companies first, then tags, names, the user's list and field hints; never Workday", async () => {
  const seed = await index();
  const stripe = pickSeedBoards(seed, makePlan({ companies: ["stripe.com"] }).plan, 50);
  assert.equal(stripe[0]?.token, "stripe");
  assert.equal(stripe[0]?.priority, 100);
  // Only Stripe's boards: no other company's board can have Stripe's jobs.
  assert.deepEqual(pickSeedBoards(seed, makePlan({ query: "payments engineer", companies: ["Stripe"] }).plan, 50).map((b) => b.token), ["stripe"]);

  const africa = pickSeedBoards(seed, makePlan({ query: "African languages NLP" }).plan, 50);
  const tokens = africa.map((b) => b.token);
  assert.ok(tokens.includes("oneacrefundkenya") === false, "a topic's hints are 'africa' and 'african', not every African country");
  assert.ok(tokens.includes("lelapa-ai"));
  assert.ok(tokens.includes("speech-labs"), "NLP hints read boards named for speech");
  assert.ok(africa.every((b) => b.ats !== "workday"));

  const swahili = pickSeedBoards(seed, makePlan({ query: "Swahili speech engineer" }).plan, 50);
  assert.ok(swahili.some((b) => b.token === "oneacrefundkenya"));
});

test("a guessed board that states another company's name does not take the listed company's tags", async () => {
  const seed = await index();
  const picks = pickSeedBoards(seed, makePlan({ query: "payments engineer" }).plan, 50);
  const ashbyWave = picks.find((b) => b.ats === "ashby" && b.token === "wave")!;
  const greenhouseWave = picks.find((b) => b.ats === "greenhouse" && b.token === "wave")!;
  assert.deepEqual(ashbyWave.tags, ["payments", "fintech", "africa"]);
  assert.equal(ashbyWave.name, "Wave");
  // "Wave HQ Accounting" holds "wave", so it is taken as the same company; a different name would not be.
  assert.equal(greenhouseWave.name, "Wave");
  // Wave's Lever board was only guessed, and Wave has boards known to have jobs: it is not read.
  assert.ok(!picks.some((b) => b.ats === "lever"));
});

test("the wide reading takes mid-sized boards from each system in turn, never the giants or the tiny", async () => {
  const seed = await index();
  const wide = broadBoards(seed, 10, new Set(["ashby:wave"]));
  const tokens = wide.map((b) => `${b.ats}:${b.token}`);
  assert.ok(!tokens.includes("greenhouse:bigstaffing"));
  assert.ok(!tokens.includes("greenhouse:tinyco"));
  assert.ok(!tokens.includes("ashby:wave"), "already picked");
  assert.ok(!tokens.some((t) => t.startsWith("workday")));
  assert.equal(wide[0]?.ats, "ashby");
  assert.equal(wide[1]?.ats, "greenhouse");
  assert.ok(wide.every((b) => b.priority < 30));
});

test("job ids and boards from web results", () => {
  assert.deepEqual(hitIds("https://job-boards.greenhouse.io/stripe/jobs/7123456"), ["stripe", "7123456"]);
  assert.ok(hitIds("https://www.brex.com/careers/8815443002?gh_jid=8815443002").includes("8815443002"));
  assert.ok(hitIds("https://jobs.smartrecruiters.com/Acme/744000012345678-senior-engineer").includes("744000012345678"));
  const { boards, skipped } = boardsFromHits([
    { title: "a", url: "https://jobs.ashbyhq.com/openai/5f1e2a7c-0000-4000-8000-000000000001" },
    { title: "b", url: "https://jobs.ashbyhq.com/openai/5f1e2a7c-0000-4000-8000-000000000002" },
    { title: "c", url: "https://acme.wd5.myworkdayjobs.com/careers/job/x" },
    { title: "d", url: "https://example.com/blog" },
  ]);
  assert.equal(skipped, 1);
  assert.equal(boards.length, 1);
  assert.equal(boards[0]?.ids.filter((id) => id.startsWith("5f1e")).length, 2);
  assert.equal(nameFromToken("ashby", "acme-pay"), "Acme Pay");
  assert.equal(nameFromToken("icims", "careers-acme"), "Acme");
});
