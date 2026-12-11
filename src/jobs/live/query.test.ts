import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { factsOf, judge, type Candidate } from "./match.ts";
import { DOMAINS_FILE, makePlan, readDomains, readQuery } from "./query.ts";

const NOW = new Date("2026-12-11T12:00:00Z");
const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * 86_400_000);

function candidate(over: Partial<Candidate> = {}): Candidate {
  return {
    title: "Software Engineer",
    company: "Acme",
    companyNames: ["acme"],
    location: "Remote - US",
    remote: true,
    postedAt: daysAgo(2),
    pay: null,
    description: "We build things.",
    hadHiddenText: false,
    tags: [],
    hit: false,
    ...over,
  };
}

const verdict = (query: string, c: Candidate, request: Parameters<typeof makePlan>[0] = {}) => {
  const { plan } = makePlan({ query, ...request });
  return judge(c, plan, NOW, () => factsOf(c)).kind;
};

test("the plain-word filters of the measured queries are read out of the words", () => {
  assert.deepEqual(readQuery("remote AI engineer posted this week sponsors OPT"), { words: "AI engineer", postedWithinDays: 7, sponsorsVisa: true, usStatus: true, remote: true });
  assert.deepEqual(readQuery("fintech backend engineer New York $180k+"), { words: "fintech backend engineer", minPay: 180_000, location: "New York" });
  assert.deepEqual(readQuery("African languages NLP"), { words: "African languages NLP" });
  assert.deepEqual(readQuery("new grad software engineer"), { words: "new grad software engineer" });
  assert.deepEqual(readQuery("frontend engineer Austin older than 30 days"), { words: "frontend engineer", olderThanDays: 30, location: "Austin" });
  assert.deepEqual(readQuery("forward deployed engineer remote, no citizenship required"), { words: "forward deployed engineer", excludeCitizenOnlyAndNoSponsorship: true, remote: true });
});

test("Visa the company is not a visa filter; visa words next to sponsorship are", () => {
  assert.equal(readQuery("payments engineer at Visa").sponsorsVisa, undefined);
  assert.equal(readQuery("visa friendly backend roles").sponsorsVisa, true);
  assert.equal(readQuery("H-1B sponsorship ML engineer").sponsorsVisa, true);
});

test("a US work status implies US jobs, unless a place is given", () => {
  const opt = makePlan({ query: "remote AI engineer sponsors OPT" });
  assert.equal(opt.understood.location, "United States");
  assert.equal(opt.plan.placeImplied, true);
  const london = makePlan({ query: "AI engineer sponsors OPT", location: "London" });
  assert.equal(london.understood.location, "London");
  assert.equal(london.plan.placeImplied, false);
  // "Remote Spain" is out for someone on OPT; "Remote" and US places are in.
  assert.equal(verdict("remote AI engineer sponsors OPT", candidate({ title: "AI Engineer", location: "Remote Spain", description: "We sponsor visas." })), "reject");
  assert.equal(verdict("remote AI engineer sponsors OPT", candidate({ title: "AI Engineer", location: "Remote", description: "We sponsor visas." })), "accept");
});

test("a listed company in the query is required; a name only a board goes by is a hint", () => {
  const named = (word: string) => (word === "Stripe" ? { name: "Stripe", listed: true } : word === "Python" ? { name: "Python", listed: false } : null);
  const stripe = makePlan({ query: "payments engineer Stripe" }, named);
  assert.deepEqual(stripe.plan.companies, ["Stripe"]);
  const python = makePlan({ query: "Python developer" }, named);
  assert.deepEqual(python.plan.companies, []);
  assert.deepEqual(python.plan.companyHints, ["Python"]);
  assert.deepEqual(python.understood.topics, ["python"]);
});

test("field words carry board-name hints and topic tags", () => {
  const { plan } = makePlan({ query: "African languages NLP" });
  assert.ok(plan.tags.includes("africa"));
  assert.ok(plan.nameHints.includes("african") && plan.nameHints.includes("language"));
});

test("managers, recruiters and sellers are left out of a search for engineers, unless asked for", () => {
  // "Financial Services" is a domain, not a backend title.
  assert.equal(verdict("fintech backend engineer", candidate({ title: "Forward Deployed Engineer, Financial Services", tags: ["fintech"] })), "reject");
  for (const title of ["Engineering Manager, Data Platform", "Technical Program Manager, Forward Deployed Engineering", "Technical Sourcer | Engineering (Contract)", "Account Executive, Engineering"]) {
    assert.equal(verdict("backend engineer", candidate({ title: `${title} backend` })), "reject", title);
  }
  assert.equal(verdict("engineering manager", candidate({ title: "Engineering Manager, Payments" })), "accept");
});

test("new grad: the title says so, or the posting does; years alone are not enough", () => {
  assert.equal(verdict("new grad software engineer", candidate({ title: "Software Engineer, New Grad" })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Software Engineer I, Backend" })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Senior Software Engineer" })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Software Engineer II" })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Senior Software Engineer I" })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Analyst I, Payments Engineering Operations" })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Senior/Junior AI Inference Engineer" })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Associate Software Engineer" })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ description: "1+ years of experience with SQL. 5+ years building systems." })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ description: "This role is for recent graduates (class of 2026)." })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ description: null })), "pending");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Software Engineering Intern" })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ description: "It is not intended for internship, new graduate, or entry-level applicants." })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ description: "Not for interns. This is an early-career role." })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Associate Legal Engineer", description: "Early career." })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ title: "GTM Engineer", description: "1-2 years as an SDR." })), "reject");
});

test("a domain asked for at a named company must be in the title", () => {
  const named = (word: string) => (word === "Stripe" ? { name: "Stripe", listed: true } : null);
  const at = (title: string) => {
    const { plan } = makePlan({ query: "payments engineer Stripe" }, named);
    const c = candidate({ title, company: "Stripe", companyNames: ["stripe"], tags: ["payments"], description: "Stripe is a payments platform." });
    return judge(c, plan, NOW, () => factsOf(c)).kind;
  };
  assert.equal(at("Frontend Engineer, Payments & Risk"), "accept");
  assert.equal(at("Design Engineer, Design AI"), "reject");
  // Without a company, the company's tags or the posting will do.
  assert.equal(verdict("payments engineer", candidate({ title: "Backend Engineer", tags: ["payments"] })), "accept");
});

test("pay, dates and visa wording come from the board or the posting, never guessed", () => {
  assert.equal(verdict("engineer $180k+", candidate({ pay: { min: 150_000, max: 200_000, currency: "USD" } })), "accept");
  assert.equal(verdict("engineer $180k+", candidate({ pay: { min: 120_000, max: 150_000, currency: "USD" } })), "reject");
  assert.equal(verdict("engineer $180k+", candidate({ description: "Base pay $190,000 - $240,000." })), "accept");
  assert.equal(verdict("engineer $180k+", candidate({ description: "Competitive pay." })), "reject");
  assert.equal(verdict("engineer $180k+", candidate({ description: null })), "pending");
  assert.equal(verdict("engineer posted this week", candidate({ postedAt: daysAgo(10) })), "reject");
  assert.equal(verdict("engineer posted this week", candidate({ postedAt: null })), "reject");
  assert.equal(verdict("engineer older than 30 days", candidate({ postedAt: daysAgo(45) })), "accept");
  assert.equal(verdict("engineer sponsors visa", candidate({ description: "We are unable to sponsor visas." })), "reject");
  assert.equal(verdict("engineer sponsors visa", candidate({ description: "Visa sponsorship is available for this role." })), "accept");
  assert.equal(verdict("engineer", candidate({ description: "Must be a U.S. citizen." }), { excludeCitizenOnlyAndNoSponsorship: true }), "reject");
  assert.equal(verdict("engineer", candidate({ description: "Students on OPT are welcome to apply." }), { welcomesOptCpt: true }), "accept");
});

test("title words must or must not appear; posting phrases use filters.ts", () => {
  assert.equal(verdict("engineer", candidate({ title: "Staff Engineer" }), { titleLacks: ["staff"] }), "reject");
  assert.equal(verdict("engineer", candidate({ title: "Rust Engineer" }), { titleHas: ["rust", "go"] }), "accept");
  assert.equal(verdict("engineer", candidate({ title: "Java Engineer" }), { titleHas: ["rust", "go"] }), "reject");
  assert.equal(verdict("engineer", candidate({ description: "We work a four-day week." }), { postingHas: ["four-day week"] }), "accept");
  assert.equal(verdict("engineer", candidate({ description: "Interviews are done without AI tools." }), { postingHas: ["interview * without AI"] }), "accept");
  assert.equal(verdict("engineer", candidate({ description: "You will be on call weekly." }), { postingLacks: ["on call"] }), "reject");
  assert.equal(verdict("engineer", candidate({ description: null }), { postingLacks: ["on call"] }), "pending");
});

test("a narrow topic lets a maker's title through when the posting says the field", () => {
  const c = candidate({ title: "Research Engineer", description: "Build language models for Swahili and Yoruba speakers." });
  assert.equal(verdict("African languages NLP", c), "accept");
  assert.equal(verdict("African languages NLP", candidate({ title: "Research Engineer", description: "Build language models for English." })), "reject");
  assert.equal(verdict("African languages NLP", candidate({ title: "Account Executive", description: "Sell language models in Swahili." })), "reject");
});

test("industries and topics come from data/domains.json, so a field is added without a code change", (t) => {
  assert.ok(DOMAINS_FILE.endsWith(path.join("data", "domains.json")));
  const labels = readDomains(DOMAINS_FILE).map((d) => d.entry.label);
  for (const label of ["fintech", "payments", "Africa", "African languages", "health", "climate", "education", "gaming", "media", "hardware", "government tech", "retail"]) {
    assert.ok(labels.includes(label), label);
  }
  const gaming = makePlan({ query: "gaming backend engineer" });
  assert.deepEqual(gaming.understood.domains, ["gaming"]);
  assert.ok(gaming.plan.tags.includes("gaming"));
  assert.equal(verdict("gaming engineer", candidate({ title: "Backend Engineer", tags: ["gaming"] })), "accept");
  assert.equal(verdict("gaming engineer", candidate({ title: "Backend Engineer", description: "We build payroll software." })), "reject");
  const swahili = makePlan({ query: "Swahili speech engineer" });
  assert.deepEqual(swahili.understood.topics, ["Swahili"]);
  assert.ok(swahili.plan.tags.includes("africa"));

  const dir = mkdtempSync(path.join(tmpdir(), "tukole-domains-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "domains.json");
  writeFileSync(file, JSON.stringify({ domains: [{ label: "space", words: ["space", "Aerospace"], matches: ["space", "satellite"], tags: ["space"] }] }));
  assert.deepEqual(readDomains(file), [{ keys: ["space", "aerospace"], entry: { kind: "domain", label: "space", alts: ["space", "satellite"], tags: ["space"] } }]);
  writeFileSync(file, JSON.stringify({ domains: [], topics: [{ label: "Rust", matches: ["rust"] }] }));
  assert.throws(() => readDomains(file), /topic 1 needs a label, words and matches/);
});
