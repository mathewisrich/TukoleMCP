import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { DATA } from "../../data.ts";
import { ATS_KINDS } from "../ats.ts";
import { boardKey, boardsFromHits, broadBoards, companyNamed, hitIds, loadSeed, nameFromToken, pickSeedBoards, TARGETED } from "./boards.ts";
import { DOMAINS_FILE, makePlan, readDomains } from "./query.ts";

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

test("picked boards: asked-for companies first, then tags, names, the user's list and field hints", async () => {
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
  // A Workday board is picked like any other when its name says the field.
  assert.ok(pickSeedBoards(seed, makePlan({ query: "payments engineer" }).plan, 50).some((b) => b.ats === "workday" && b.token === "acme/wd5/careers"));

  const swahili = pickSeedBoards(seed, makePlan({ query: "Swahili speech engineer" }).plan, 50);
  assert.ok(swahili.some((b) => b.token === "oneacrefundkenya"));
});

test("the list to watch is waited for only when no field is asked for, and never a board that is searched rather than read", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tukole-live-watch-"));
  made.push(root);
  const dir = path.join(root, "boards");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "greenhouse.jsonl"), [line("payco", "PayCo", 30), line("gameco", "GameCo", 30), line("shop-hub", "Shop Hub", 60)].join("\n"));
  writeFileSync(path.join(dir, "workday.jsonl"), line("bigstore/wd5/careers", null, 900));
  // Boards too large to read in a search's time (NVIDIA's on Eightfold, Bloomberg's on Avature) are searched instead.
  writeFileSync(path.join(dir, "eightfold.jsonl"), line("chipco/chipco.com", null, 2600));
  writeFileSync(path.join(dir, "avature.jsonl"), line("newsco/careers", "NewsCo", 300));
  const companies = path.join(root, "companies.json");
  writeFileSync(
    companies,
    JSON.stringify({
      candidates: [
        { name: "PayCo", tags: ["payments"], boards: [["greenhouse", "payco"]] },
        { name: "GameCo", tags: ["gaming"], boards: [["greenhouse", "gameco"]] },
        { name: "BigStore", tags: ["retail"], boards: [["workday", "bigstore/wd5/careers"]] },
        { name: "ChipCo", tags: ["hardware"], boards: [["eightfold", "chipco/chipco.com"]] },
        { name: "NewsCo", tags: ["media"], boards: [["avature", "newsco/careers"]] },
      ],
    }),
  );
  const seed = await loadSeed(dir, companies);
  const waited = (query: string): string[] => pickSeedBoards(seed, makePlan({ query }).plan, 50).filter((b) => b.priority >= TARGETED).map((b) => b.token);
  assert.deepEqual(waited("software engineer").sort(), ["gameco", "payco"]);
  assert.deepEqual(waited("payments engineer"), ["payco"]);
  assert.deepEqual(waited("retail engineer"), ["bigstore/wd5/careers"], "a request that points at a Workday board waits for it");
  // A board whose name only hints at the field ("Shop Hub") is read as time allows, however many jobs it has.
  assert.ok(pickSeedBoards(seed, makePlan({ query: "retail engineer" }).plan, 50).some((b) => b.token === "shop-hub"));
  // The rest of the list is still read, as time allows.
  assert.deepEqual(pickSeedBoards(seed, makePlan({ query: "payments engineer" }).plan, 50).map((b) => b.token).sort(), ["bigstore/wd5/careers", "chipco/chipco.com", "gameco", "newsco/careers", "payco"]);
});

test("a search waits for the biggest eighty boards on the list to watch, and reads the rest as time allows", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tukole-live-watch-"));
  made.push(root);
  const dir = path.join(root, "boards");
  mkdirSync(dir);
  const tokens = Array.from({ length: 90 }, (_, i) => `co${i}`);
  writeFileSync(path.join(dir, "greenhouse.jsonl"), tokens.map((t, i) => line(t, `Co ${i}`, 100 - i)).join("\n"));
  const companies = path.join(root, "companies.json");
  writeFileSync(companies, JSON.stringify({ candidates: tokens.map((t, i) => ({ name: `Co ${i}`, tags: [], boards: [["greenhouse", t]] })) }));
  const picked = pickSeedBoards(await loadSeed(dir, companies), makePlan({ query: "software engineer" }).plan, 200);
  assert.equal(picked.length, 90);
  assert.deepEqual(picked.filter((b) => b.priority >= TARGETED).map((b) => b.token), tokens.slice(0, 80));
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
  assert.ok(!tokens.some((t) => t.startsWith("workday")), "Workday is searched for a request, never read widely");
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
  assert.equal(skipped, 0);
  assert.deepEqual(boards.map((b) => `${b.ats}:${b.token}`), ["ashby:openai", "workday:acme/wd5/careers"]);
  assert.equal(boards[0]?.ids.filter((id) => id.startsWith("5f1e")).length, 2);
  assert.equal(nameFromToken("ashby", "acme-pay"), "Acme Pay");
  assert.equal(nameFromToken("icims", "careers-acme"), "Acme");
  assert.equal(nameFromToken("workday", "nvidia/wd5/NVIDIAExternalCareerSite"), "Nvidia");
});

test("the shipped company list: known job systems, no board twice, tags the search knows, and every field stocked", async () => {
  const raw = (JSON.parse(readFileSync(DATA.companiesFile, "utf8")) as { candidates: { name: string; tags: string[]; boards: [string, string][] }[] }).candidates;
  const systems = new Set<string>(ATS_KINDS);
  const unknown = raw.flatMap((c) => c.boards.filter(([ats]) => !systems.has(ats)).map(([ats, token]) => `${c.name}: ${ats}:${token}`));
  assert.deepEqual(unknown, [], "every board is on a job system Tukole reads");

  const seed = await loadSeed(DATA.boardsDir, DATA.companiesFile);
  assert.equal(seed.companies.length, raw.length);
  const keys = seed.companies.flatMap((c) => c.boards.map(([ats, token]) => boardKey(ats, token)));
  assert.equal(new Set(keys).size, keys.length, "a board belongs to one company");
  assert.equal(new Set(seed.companies.map((c) => c.name.toLowerCase())).size, seed.companies.length, "a company is listed once");

  const known = new Set([...readDomains(DOMAINS_FILE).flatMap((d) => d.entry.tags ?? []), ...makePlan({ query: "ai engineer" }).plan.tags]);
  const strays = seed.companies.flatMap((c) => c.tags.filter((t) => !known.has(t)).map((t) => `${c.name}: ${t}`));
  assert.deepEqual(strays, [], "every tag is one a search can ask for");

  // Each field a search can name has companies whose boards were found to have jobs.
  const fields = ["saas", "ai", "health", "climate", "education", "retail", "govtech", "gaming", "media", "hardware"];
  const stocked = (tag: string): number =>
    seed.companies.filter((c) => c.tags.includes(tag) && c.boards.some(([ats, token]) => {
      const board = seed.boards.get(boardKey(ats, token));
      return board?.status === "ok" && (board.jobs ?? 0) > 0;
    })).length;
  assert.deepEqual(fields.filter((tag) => stocked(tag) < 8), []);
});

test("a job most often found outside tech waits for the boards of the employers that have it, not the list to watch", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "tukole-live-employers-"));
  made.push(root);
  const dir = path.join(root, "boards");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "greenhouse.jsonl"), [line("payco", "PayCo", 300), line("city-hospital", "City Hospital", 40), line("lakeside-school", "Lakeside School", 20)].join("\n"));
  writeFileSync(path.join(dir, "icims.jsonl"), line("careers-valleyhealth", "Valley Health", 200));
  writeFileSync(path.join(dir, "workday.jsonl"), line("bighealth/wd1/careers", "Big Health", 600));
  const companies = path.join(root, "companies.json");
  writeFileSync(companies, JSON.stringify({ candidates: [{ name: "PayCo", tags: [], boards: [["greenhouse", "payco"]] }] }));
  const seed = await loadSeed(dir, companies);
  const waited = (query: string): string[] => pickSeedBoards(seed, makePlan({ query }).plan, 50).filter((b) => b.priority >= TARGETED).map((b) => b.token).sort();
  assert.deepEqual(waited("registered nurse"), ["careers-valleyhealth", "city-hospital"], "a Workday board is still searched only as time allows");
  assert.deepEqual(waited("teacher"), ["lakeside-school"]);
  // The list to watch is still read, as time allows; and a tech job waits for it as before.
  assert.ok(pickSeedBoards(seed, makePlan({ query: "registered nurse" }).plan, 50).some((b) => b.token === "payco"));
  assert.deepEqual(waited("software engineer"), ["payco"]);
});
