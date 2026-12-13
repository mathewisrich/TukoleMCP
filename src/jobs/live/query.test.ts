import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DATA } from "../../data.ts";
import { companyNamed, loadSeed } from "./boards.ts";
import { factsOf, judge, type Candidate } from "./match.ts";
import { DOMAINS_FILE, makePlan, placeFor, placeMatches, readDomains, readQuery, readTitles, titlePattern, TITLES_FILE } from "./query.ts";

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
  assert.deepEqual(readQuery("remote AI engineer posted this week sponsors OPT"), { words: "AI engineer", postedWithinDays: 7, sponsorsVisa: true, usStatus: true, workPlaces: ["remote"] });
  // Hours are read as days, with no word left over to match: 24 is one day, 48 two, 72 three.
  for (const [words, days] of [["software engineer past 24 hours", 1], ["software engineer past 48 hours", 2], ["software engineer within the last 72 hours", 3], ["software engineer over the past 48 hours", 2], ["software engineer posted today", 1]] as const) {
    assert.deepEqual(readQuery(words), { words: "software engineer", postedWithinDays: days }, words);
  }
  assert.deepEqual(readQuery("fintech backend engineer New York $180k+"), { words: "fintech backend engineer", minPay: 180_000, location: "New York" });
  assert.deepEqual(readQuery("African languages NLP"), { words: "African languages NLP" });
  assert.deepEqual(readQuery("new grad software engineer"), { words: "new grad software engineer" });
  assert.deepEqual(readQuery("frontend engineer Austin older than 30 days"), { words: "frontend engineer", olderThanDays: 30, location: "Austin" });
  assert.deepEqual(readQuery("forward deployed engineer remote, no citizenship required"), { words: "forward deployed engineer", excludeCitizenOnlyAndNoSponsorship: true, workPlaces: ["remote"] });
});

test("a pay floor in another currency is read with its currency, and held to pay in that currency", () => {
  assert.deepEqual(readQuery("product manager London £80k+"), { words: "product manager", minPay: 80_000, payCurrency: "GBP", location: "London" });
  assert.deepEqual(readQuery("data engineer over €70,000"), { words: "data engineer", minPay: 70_000, payCurrency: "EUR" });
  assert.equal(readQuery("engineer $180k+").payCurrency, undefined);
  assert.deepEqual(readQuery("designer at least 90k EUR"), { words: "designer", minPay: 90_000, payCurrency: "EUR" });
  assert.deepEqual(readQuery("backend engineer CAD $120k+"), { words: "backend engineer", minPay: 120_000, payCurrency: "CAD" });
  assert.deepEqual(readQuery("data scientist US$150k"), { words: "data scientist", minPay: 150_000 });
  // min_pay given as a number is in US dollars, whatever the query says.
  const given = makePlan({ query: "designer £80k+", minPay: 100_000 }).understood;
  assert.deepEqual([given.minPay, given.payCurrency], [100_000, "USD"]);
  const understood = makePlan({ query: "product manager £80k+" }).understood;
  assert.deepEqual([understood.minPay, understood.payCurrency], [80_000, "GBP"]);
  assert.equal(makePlan({ query: "product manager" }).understood.payCurrency, null);
  assert.equal(verdict("product manager £80k+", candidate({ title: "Product Manager", description: "Salary £85,000 - £95,000." })), "accept");
  assert.equal(verdict("product manager £80k+", candidate({ title: "Product Manager", description: "Salary £60,000 - £75,000." })), "reject");
  assert.equal(verdict("product manager £80k+", candidate({ title: "Product Manager", description: "Salary $150,000 - $180,000." })), "reject");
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

test("company names of more than one word are read whole, and a city is never taken for one", async () => {
  const seed = await loadSeed(DATA.boardsDir, DATA.companiesFile);
  const read = (query: string) => makePlan({ query }, (words) => companyNamed(seed, words)).understood;

  const panw = read("security engineer at Palo Alto Networks");
  assert.deepEqual([panw.companies, panw.fields, panw.roles, panw.topics, panw.location], [["Palo Alto Networks"], ["security"], ["engineer"], [], null]);
  assert.deepEqual(read("Mercado Libre backend engineer").companies, ["Mercado Libre"]);
  assert.deepEqual(read("Khan Academy").companies, ["Khan Academy"]);
  // "AI" in "Scale AI" is part of the name, not a field the title must say.
  const scale = read("software engineer at Scale AI");
  assert.deepEqual([scale.companies, scale.fields], [["Scale AI"], []]);
  // A place inside a name ("New York", "London") is not taken for where the job is.
  for (const query of ["reporter at The New York Times", "reporter at New York Times"]) {
    assert.deepEqual([read(query).companies, read(query).location], [["The New York Times"], null], query);
  }
  assert.deepEqual([read("data analyst Transport for London").companies, read("data analyst Transport for London").location], [["Transport for London"], null]);

  // Palo Alto the city is a place, not Palo Alto Networks.
  const city = read("security engineer in Palo Alto");
  assert.deepEqual([city.companies, city.companyHints, city.topics, city.location], [[], [], [], "San Francisco Bay Area"]);

  // A name on the list of candidate companies counts however it is written, and the city still does not.
  assert.deepEqual(read("jobs at mercado libre").companies, ["Mercado Libre"]);
  const lower = read("palo alto networks security engineer");
  assert.deepEqual([lower.companies, lower.fields, lower.topics, lower.location], [["Palo Alto Networks"], ["security"], [], null]);
  const lowerCity = read("security engineer in palo alto");
  assert.deepEqual([lowerCity.companies, lowerCity.location], [[], "San Francisco Bay Area"]);
});

test("a name of more than one word that only a board goes by is a hint, and never one that holds a place or a job word", () => {
  const boards: Record<string, string> = { "jane street": "Jane Street", "palo alto": "Palo Alto", "senior software": "Senior Software", "remote jobs": "Remote Jobs" };
  const named = (words: string) => (boards[words.toLowerCase()] ? { name: boards[words.toLowerCase()]!, listed: false } : null);
  const jane = makePlan({ query: "quant developer Jane Street" }, named).understood;
  assert.deepEqual([jane.companies, jane.companyHints, jane.topics], [[], ["Jane Street"], []]);
  // Only with capitals: in lower case, such words are the query's own.
  assert.deepEqual(makePlan({ query: "quant developer jane street" }, named).understood.companyHints, []);
  assert.deepEqual(makePlan({ query: "engineer in Palo Alto" }, named).understood.companyHints, []);
  const senior = makePlan({ query: "Senior Software Engineer" }, named).understood;
  assert.deepEqual([senior.companyHints, senior.level, senior.roles], [[], "senior", ["engineer"]]);
  const remote = makePlan({ query: "Remote Jobs for designers" }, named).understood;
  assert.deepEqual([remote.companyHints, remote.remote], [[], true]);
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
  // A new-grad title does not keep a PhD or a role that asks for 2 or more years. A plain title with no years stays.
  assert.equal(verdict("new grad software engineer", candidate({ title: "New Grad Software Engineer", description: "A PhD is required." })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ title: "AI Research Engineer, New PhD Graduate", description: "Build models." })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ title: "New Grad Software Engineer", description: "No relocation offered; a PhD is required." })), "reject");
  assert.equal(verdict("new grad PhD software engineer", candidate({ title: "AI Research Engineer, New PhD Graduate", description: "A PhD is required." })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ title: "New Grad Software Engineer", description: "Requires 2+ years of experience." })), "reject");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Software Engineer", description: "Build tools for support." })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ description: "0-2 years of experience." })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ title: "Software Engineer, New College Grad", description: "Build tools for support." })), "accept");
  assert.equal(verdict("new grad software engineer", candidate({ description: "PhD preferred. A bachelor's degree is required." })), "accept");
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
  // Pay is compared only within one currency: £190,000 is not over $180k, nor under it.
  assert.equal(verdict("engineer $180k+", candidate({ description: "Base pay £190,000 - £240,000." })), "reject");
  assert.equal(verdict("engineer $180k+", candidate({ pay: { min: 190_000, max: 240_000, currency: "EUR" }, description: null })), "reject");
  assert.equal(verdict("engineer posted this week", candidate({ postedAt: daysAgo(10) })), "reject");
  assert.equal(verdict("engineer posted this week", candidate({ postedAt: null })), "reject");
  assert.equal(verdict("engineer older than 30 days", candidate({ postedAt: daysAgo(45) })), "accept");
  // No date asked for: a known date over 60 days is left out. No date is kept. Asking for older jobs lifts the cap.
  assert.equal(verdict("engineer", candidate({ postedAt: daysAgo(400) })), "reject");
  assert.equal(verdict("engineer", candidate({ postedAt: daysAgo(59) })), "accept");
  assert.equal(verdict("engineer", candidate({ postedAt: null })), "accept");
  assert.equal(verdict("engineer older than 60 days", candidate({ postedAt: daysAgo(400) })), "accept");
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

test("a job a person names is one job: \"financial analyst\" is not an analyst at a fintech company", () => {
  const plan = makePlan({ query: "financial analyst", location: "Chicago" }).understood;
  assert.deepEqual([plan.roles, plan.domains, plan.fields], [["financial analyst"], [], []]);
  const at = (title: string, over: Partial<Candidate> = {}) => verdict("financial analyst", candidate({ title, location: "Chicago, IL", ...over }), { location: "Chicago" });
  for (const title of ["Senior Financial Analyst", "Financial Analyst II", "Senior Analyst, FP&A", "Finance Analyst", "Lead Financial Analyst, Revenue"]) assert.equal(at(title), "accept", title);
  for (const title of ["Credit Operations Analyst", "Senior Optimization Data Analyst", "Treasury Management Analyst", "Manager, FP&A", "Financial Systems Analyst"]) {
    assert.equal(at(title, { tags: ["fintech"], company: "Stripe" }), "reject", title);
  }
  // FP&A: the planning team's titles, and financial analysts, who do that work; not managers or wealth planners.
  const fpa = (title: string) => verdict("FP&A analyst Chicago", candidate({ title, location: "Chicago, IL" }));
  for (const title of ["FP&A Analyst", "Senior Financial Analyst", "Analyst, Financial Planning & Analysis", "Senior FP&A Analyst"]) assert.equal(fpa(title), "accept", title);
  for (const title of ["FP&A Manager", "Director, FP&A", "Financial Planning Consultant"]) assert.equal(fpa(title), "reject", title);
  assert.deepEqual(makePlan({ query: "FP & A analyst" }).understood.roles, ["FP&A analyst"]);
});

test("finance is a kind of work, fintech is an industry", () => {
  assert.deepEqual(makePlan({ query: "finance jobs in Chicago" }).understood.fields, ["finance"]);
  assert.deepEqual(makePlan({ query: "finance jobs in Chicago" }).understood.domains, []);
  assert.deepEqual(makePlan({ query: "fintech backend engineer" }).understood.domains, ["fintech"]);
  assert.deepEqual(makePlan({ query: "financial services sales" }).understood.domains, ["fintech"]);
  assert.equal(verdict("finance jobs", candidate({ title: "Senior Accountant" })), "accept");
  assert.equal(verdict("finance jobs", candidate({ title: "Software Engineer, Payments", tags: ["fintech"] })), "reject");
  // A word ruled out comes back when the request says it.
  assert.equal(verdict("finance engineer", candidate({ title: "Software Engineer, Finance" })), "accept");
});

test("each job title people outside tech type finds that title and its common variants", () => {
  const cases: [query: string, fits: string[], not: string[]][] = [
    ["staff accountant", ["Staff Accountant", "Senior Staff Accountant", "Accountant II", "Junior Accountant"], ["Accounting Manager", "Staff Software Engineer", "Financial Controller"]],
    ["accountant", ["Accountant", "Tax Accountant", "Accounting Associate"], ["Account Executive", "Accounting Software Engineer"]],
    ["controller", ["Controller", "Assistant Controller", "Financial Controller"], ["Flight Controller Engineer", "Credit Controller", "Air Traffic Controller"]],
    ["registered nurse", ["Registered Nurse (RN) - ICU", "RN - Med Surg", "Charge Nurse", "Travel Nurse - Telemetry"], ["Nurse Practitioner", "LPN", "Nurse Recruiter", "Certified Nursing Assistant", "Nursery Nurse", "Director of Clinical Services - RN"]],
    ["nurse practitioner", ["Nurse Practitioner", "Family Nurse Practitioner (FNP)", "PMHNP - Telehealth", "Advanced Practice Provider"], ["Registered Nurse", "Nurse Practitioner Recruiter"]],
    ["medical assistant", ["Medical Assistant", "Certified Medical Assistant (CMA)", "Clinical Medical Assistant"], ["Physician Assistant", "Administrative Assistant"]],
    ["account executive", ["Account Executive", "Enterprise Account Executive", "Sr. AE, Mid-Market"], ["Account Manager", "Executive Assistant"]],
    ["sales representative", ["Sales Representative", "Inside Sales Representative", "Business Development Representative", "Account Executive"], ["Sales Manager", "Sales Operations Analyst", "Sales Engineer"]],
    ["teacher", ["Teacher", "Math Teacher", "Lead Preschool Teacher", "Educator"], ["Teacher Success Manager", "Software Engineer, Teachers", "Senior Manager, Tutor Brand"]],
    ["store manager", ["Store Manager", "Assistant Store Manager", "Retail General Manager - Team Store", "Store Director"], ["Product Manager", "Engineering Manager"]],
    ["HR generalist", ["HR Generalist", "Human Resources Generalist", "People Operations Generalist", "HR Advisor"], ["HR Director", "HRIS Systems Engineer", "Recruiter"]],
    ["recruiter", ["Recruiter", "Technical Recruiter", "Talent Acquisition Partner", "Sourcer"], ["Systems Engineer"]],
    ["paralegal", ["Paralegal", "Litigation Paralegal", "Legal Assistant"], ["Counsel", "Legal Engineer"]],
    ["customer success manager", ["Customer Success Manager", "Senior Customer Success Manager, SMB", "Client Success Manager"], ["Director of Customer Success", "Customer Success Operations Analyst", "Product Manager"]],
    ["operations manager", ["Operations Manager", "Manager, Operations", "Regional Repair Operations Manager"], ["Engineering Manager", "Branch Experience Manager", "IT Operations Manager"]],
    ["project manager", ["Project Manager", "Technical Project Manager", "Project Coordinator", "Programme Manager"], ["Product Manager", "Resource Manager"]],
    ["HR business partner", ["HR Business Partner", "Senior People Partner", "HRBP"], ["HR Generalist"]],
    ["customer service", ["Customer Service Representative", "Customer Support Agent", "Call Center Representative"], ["Customer Support Engineer", "IT Support Specialist", "Customer Service Manager"]],
  ];
  for (const [query, fits, not] of cases) {
    for (const title of fits) assert.equal(verdict(query, candidate({ title })), "accept", `${query}: ${title}`);
    for (const title of not) assert.equal(verdict(query, candidate({ title })), "reject", `${query}: ${title}`);
  }
  // A word one job rules out is the job asked for when the request says it.
  assert.equal(verdict("nurse recruiter", candidate({ title: "Nurse Recruiter" })), "accept");
  assert.equal(verdict("customer service manager", candidate({ title: "Customer Service Manager" })), "accept");
  // Words around the job still count: a level, a place.
  assert.equal(makePlan({ query: "staff accountant" }).understood.level, null);
  assert.equal(verdict("senior accountant", candidate({ title: "Accountant" })), "reject");
  assert.equal(verdict("senior accountant", candidate({ title: "Senior Accountant" })), "accept");
});

test("job titles and fields of work come from data/titles.json, so a job is added without a code change", (t) => {
  assert.ok(TITLES_FILE.endsWith(path.join("data", "titles.json")));
  const labels = readTitles(TITLES_FILE).map((d) => d.entry.label);
  for (const label of ["financial analyst", "FP&A analyst", "accountant", "staff accountant", "controller", "registered nurse", "nurse practitioner", "medical assistant",
    "account executive", "sales representative", "teacher", "store manager", "HR generalist", "recruiter", "paralegal", "customer success manager", "operations manager",
    "project manager", "finance", "sales", "HR"]) {
    assert.ok(labels.includes(label), label);
  }
  const dir = mkdtempSync(path.join(tmpdir(), "tukole-titles-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "titles.json");
  writeFileSync(file, JSON.stringify({ notForAny: ["recruiter"], titles: [{ label: "welder", words: ["Welder"], titles: ["welder", ["welding", "technician"]], notTitles: ["engineer"] }] }));
  const [welder] = readTitles(file);
  assert.deepEqual(welder, { keys: ["welder"], entry: { kind: "role", label: "welder", alts: ["welder"], all: [["welding", "technician"]], not: ["engineer", "recruiter"], tags: [] } });
  writeFileSync(file, JSON.stringify({ titles: [{ label: "welder", words: ["welder"] }] }));
  assert.throws(() => readTitles(file), /title 1 needs a label, words and titles/);
});

test("a title pattern takes any phrase, or every word of a group in any order, and leaves out the words ruled out", () => {
  const p = titlePattern(["financial analyst"], [["analyst", "fp&a"]], ["manager"])!;
  assert.ok(p.test("Senior Financial Analyst"));
  assert.ok(p.test("Analyst II, FP&A"));
  assert.ok(p.test("FP&A Senior Analyst"));
  assert.ok(!p.test("FP&A Manager"));
  assert.ok(!p.test("Financial Analyst Manager"));
  assert.ok(!p.test("Analytics Lead"));
  assert.equal(titlePattern([], []), null);
});

test("a remote search keeps the jobs open to the user's country: the place asked for, or the place in their facts file", () => {
  const remote = (location: string, request: Parameters<typeof makePlan>[0]) =>
    verdict("financial analyst", candidate({ title: "Financial Analyst", location, remote: true }), { remote: true, ...request });
  const chicago = { home: "Chicago, IL" };
  assert.equal(makePlan({ query: "financial analyst", remote: true, ...chicago }).understood.remoteOpenTo, "United States");
  for (const location of ["Remote - US", "Remote", "Worldwide", "Remote · United States, Canada", "Remote - North America", "Austin, TX"]) assert.equal(remote(location, chicago), "accept", location);
  for (const location of ["Remote (UK)", "Remote, India", "Remote - EMEA", "Colombia - Remote", "Remote - Latin America"]) assert.equal(remote(location, chicago), "reject", location);
  // "Anywhere" lifts it.
  assert.equal(verdict("financial analyst anywhere", candidate({ title: "Financial Analyst", location: "Remote (UK)", remote: true }), { remote: true, ...chicago }), "accept");
  assert.equal(makePlan({ query: "remote financial analyst worldwide", ...chicago }).understood.remoteOpenTo, null);
  // The same for other countries.
  const london = { home: "London, UK" };
  for (const location of ["Remote (UK)", "Remote - EMEA", "Remote - Europe", "Remote"]) assert.equal(remote(location, london), "accept", location);
  for (const location of ["Remote - US", "Remote, India", "Canada - Remote"]) assert.equal(remote(location, london), "reject", location);
  const toronto = { home: "Toronto, ON" };
  for (const location of ["Canada - Remote", "Remote - North America", "Remote within Canada or United States"]) assert.equal(remote(location, toronto), "accept", location);
  for (const location of ["US Only", "Remote · Ireland", "Remote (UK)"]) assert.equal(remote(location, toronto), "reject", location);
  const lagos = { home: "Lagos" };
  for (const location of ["Remote, Nigeria", "Remote - Africa", "Remote - EMEA"]) assert.equal(remote(location, lagos), "accept", location);
  assert.equal(remote("Remote - US", lagos), "reject");
  const bangalore = { home: "Bengaluru, India" };
  for (const location of ["Remote, India", "Remote - APAC"]) assert.equal(remote(location, bangalore), "accept", location);
  assert.equal(remote("Remote - Europe", bangalore), "reject");
  // A place asked for wins over the facts file, and a remote search with it keeps that country's remote jobs.
  assert.equal(remote("Remote (UK)", { location: "London", ...chicago }), "accept");
  assert.equal(remote("Remote - US", { location: "London", ...chicago }), "reject");
  // No place and no facts: the United States first, so a remote job open only to the UK is left out; "anywhere" lifts it.
  assert.equal(remote("Remote (UK)", {}), "reject");
  assert.equal(remote("Remote", {}), "accept");
  assert.equal(verdict("financial analyst anywhere", candidate({ title: "Financial Analyst", location: "Remote (UK)", remote: true }), { remote: true }), "accept");
  // Not remote: the facts file does not narrow the search.
  assert.equal(makePlan({ query: "financial analyst", ...chicago }).understood.remoteOpenTo, null);
});

test("a place written with its state or country is the place", () => {
  assert.equal(placeFor("Chicago, IL").label, "Chicago");
  assert.ok(placeFor("Chicago, IL").pattern!.test("Chicago"));
  assert.equal(placeFor("Lagos, Nigeria").label, "Nigeria");
  assert.ok(placeFor("Springfield, IL").pattern!.test("Springfield, Illinois"));
});

// ------------------------------------------------- negations and places of work

/** What a query reads as, as the find_jobs tool shows it in read_as. */
const readAs = (query: string, request: Parameters<typeof makePlan>[0] = {}): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(makePlan({ query, ...request }).understood).filter(
      ([k, v]) => !["limit", "deadlineMs", "topicsAny", "words", "keptTo"].includes(k) && v !== null && v !== false && v !== "" && !(Array.isArray(v) && v.length === 0),
    ),
  );
const notesOf = (query: string): string => makePlan({ query }).plan.notes.join("\n");
const onSite = (over: Partial<Candidate> = {}): Candidate => candidate({ location: "Austin, TX", remote: false, ...over });

test("a negation never becomes the filter it turns around (bridge 26)", () => {
  // Not remote: remote jobs are left out; hybrid and on-site jobs are kept.
  for (const query of ["not remote", "no remote", "non-remote", "jobs that are not remote", "except remote", "anything but remote"]) {
    assert.deepEqual(readAs(query), { workPlace: "hybrid or on-site" }, query);
    assert.deepEqual(makePlan({ query }).plan.workPlaces, ["hybrid", "on-site"], query);
  }
  assert.equal(verdict("not remote", candidate()), "reject");
  assert.equal(verdict("not remote", onSite()), "accept");
  assert.equal(verdict("not remote", onSite({ location: "Austin, TX (Hybrid)" })), "accept");
  // Not senior: senior titles are left out, and no level is asked for.
  assert.deepEqual(readAs("not senior"), { titleLacks: ["senior"] });
  assert.deepEqual(readAs("not senior software engineer"), { roles: ["engineer"], titleLacks: ["senior"] });
  assert.equal(verdict("not senior software engineer", candidate({ title: "Senior Software Engineer" })), "reject");
  assert.equal(verdict("not senior software engineer", candidate({ title: "Software Engineer" })), "accept");
  // No sales: sales titles are left out, never asked for.
  for (const query of ["no sales", "anything but sales", "non-sales"]) assert.deepEqual(readAs(query), { titleLacks: ["sales"] }, query);
  assert.equal(verdict("accountant no sales", candidate({ title: "Sales Accountant" })), "reject");
  assert.equal(verdict("accountant no sales", candidate({ title: "Staff Accountant" })), "accept");
  // Nurse, no nights: titles that say nights are left out, but not one that says "No Nights" itself.
  assert.deepEqual(readAs("nurse no nights"), { roles: ["nurse"], titleLacks: ["nights"] });
  assert.match(notesOf("nurse no nights"), /leave out job titles that say "nights"/);
  assert.equal(verdict("nurse no nights", candidate({ title: "Registered Nurse - Nights" })), "reject");
  assert.equal(verdict("nurse no nights", candidate({ title: "Night Shift Nurse" })), "reject");
  assert.equal(verdict("nurse no nights", candidate({ title: "Registered Nurse | Monday-Friday | No Nights" })), "accept");
  assert.deepEqual(readAs("nurse not night shift"), { roles: ["nurse"], titleLacks: ["night shift"] });
  assert.deepEqual(readAs("no weekends"), { titleLacks: ["weekends"] });
  // "No nights or weekends": both are left out, and the "or" does not make the topics optional.
  const both = makePlan({ query: "nurse no nights or weekends" });
  assert.deepEqual(both.understood.titleLacks, ["nights", "weekends"]);
  assert.equal(both.plan.topicsAny, false);
  // A word left out does not count as said: an engineer search still leaves out sellers and managers.
  assert.equal(makePlan({ query: "engineer no sales" }).plan.softwareOnly, true);
  assert.equal(makePlan({ query: "engineer, not manager" }).plan.makersOnly, true);
  // A word that says nothing a title can be checked for is not used, and the notes say so.
  assert.deepEqual(readAs("not contract"), {});
  assert.match(notesOf("not contract"), /I did not use "not contract"/);
  // A place cannot be left out: "not in Texas" is not a search in Texas.
  assert.deepEqual(readAs("nurse not in Texas"), { roles: ["nurse"] });
  assert.match(notesOf("nurse not in Texas"), /I did not use "not in Texas"/);
  // "Non-profit" is a word, not a negation.
  assert.deepEqual(readAs("non-profit accountant").topics, ["non-profit"]);
});

test("no experience, no degree and the first year read as the entry level; filler words are never topics", () => {
  assert.deepEqual(readAs("sales rep no experience needed"), { roles: ["sales representative"], level: "new grad / entry level" });
  assert.equal(verdict("sales rep no experience needed", candidate({ title: "Senior Sales Executive" })), "reject");
  for (const query of ["no experience", "no experience required", "no degree", "without a degree", "0-1 years", "0-1 years of experience", "fresher", "graduate scheme"]) {
    assert.deepEqual(readAs(query), { level: "new grad / entry level" }, query);
  }
  assert.deepEqual(readAs("warehouse worker no degree"), { roles: ["warehouse worker"], level: "new grad / entry level" });
  // A posting that says no experience is needed is for the entry level.
  assert.equal(verdict("cashier no experience", candidate({ title: "Cashier", description: "No experience required. We train you." })), "accept");
  const filler = ["no", "not", "non", "needed", "required", "only", "least", "but", "without", "except"];
  for (const query of ["not remote", "no sales", "nurse no nights", "sales rep no experience needed", "on-site only", "at least 60000", "anything but sales", "without a degree", "nurse not night shift", "no weekends"]) {
    const topics = makePlan({ query }).understood.topics.map((t) => t.toLowerCase());
    assert.deepEqual(topics.filter((t) => filler.includes(t)), [], query);
  }
});

test("on-site and hybrid can be asked for, in words or with workPlace, and remote still works", () => {
  assert.deepEqual(readAs("on-site only"), { workPlace: "on-site" });
  assert.deepEqual(readAs("onsite nurse"), { roles: ["nurse"], workPlace: "on-site" });
  assert.deepEqual(readAs("in person teacher"), { roles: ["teacher"], workPlace: "on-site" });
  assert.deepEqual(readAs("in office"), { workPlace: "on-site" });
  assert.deepEqual(readAs("hybrid accountant"), { roles: ["accountant"], workPlace: "hybrid" });
  assert.deepEqual(readAs("remote or hybrid accountant"), { roles: ["accountant"], workPlace: "remote or hybrid" });
  assert.equal(makePlan({ query: "remote or hybrid accountant" }).plan.topicsAny, false);
  assert.deepEqual(readAs("remote, not hybrid"), { remote: true, workPlace: "remote" });
  // "Hybrid cloud" is a kind of work, and an office manager is a job.
  assert.equal(readAs("hybrid cloud engineer")["workPlace"], undefined);
  assert.equal(readAs("in office manager")["workPlace"], undefined);
  // The notes say what the place filters can and cannot see.
  assert.match(notesOf("on-site only"), /jobs marked remote, or whose place or title says remote or hybrid, are left out/);
  assert.match(notesOf("hybrid accountant"), /kept only when their place, title or posting says hybrid/);
  // On-site: remote and hybrid jobs are left out.
  assert.equal(verdict("on-site", candidate()), "reject");
  assert.equal(verdict("on-site", onSite({ location: "Hybrid - Austin, TX" })), "reject");
  assert.equal(verdict("on-site", onSite()), "accept");
  // Hybrid: the place or title says so, or else the posting must.
  assert.equal(verdict("hybrid", onSite({ location: "Austin, TX (Hybrid)" })), "accept");
  assert.equal(verdict("hybrid", onSite({ description: "This is a hybrid role: three days a week in the office." })), "accept");
  assert.equal(verdict("hybrid", onSite({ description: "Work with our hybrid cloud platform team." })), "reject");
  assert.equal(verdict("hybrid", onSite({ description: null })), "pending");
  assert.equal(verdict("hybrid", candidate()), "reject");
  // Remote or hybrid: both kinds are kept, an on-site one is not.
  assert.equal(verdict("remote or hybrid", candidate()), "accept");
  assert.equal(verdict("remote or hybrid", onSite({ location: "Hybrid - Austin" })), "accept");
  assert.equal(verdict("remote or hybrid", onSite()), "reject");
  // workPlace wins over remote and over the query's words; remote: true and remote: false work as before.
  assert.deepEqual(makePlan({ query: "accountant", workPlace: "on-site" }).plan.workPlaces, ["on-site"]);
  assert.deepEqual(makePlan({ query: "remote accountant", workPlace: "hybrid", remote: true }).plan.workPlaces, ["hybrid"]);
  assert.deepEqual(makePlan({ query: "accountant", remote: true }).understood.remote, true);
  assert.deepEqual(makePlan({ query: "remote accountant", remote: false }).plan.workPlaces, []);
  assert.deepEqual(makePlan({ query: "not remote accountant", remote: false }).plan.workPlaces, ["hybrid", "on-site"]);
  assert.equal(verdict("accountant", candidate({ title: "Accountant" }), { workPlace: "on-site" }), "reject");
  assert.equal(verdict("accountant", onSite({ title: "Accountant" }), { workPlace: "on-site" }), "accept");
});

test("pay floors written in full, six figures, hourly pay and part time", () => {
  assert.deepEqual(readQuery("at least 60000"), { words: "", minPay: 60_000 });
  assert.deepEqual(readQuery("accountant at least 60,000"), { words: "accountant", minPay: 60_000 });
  assert.deepEqual(readQuery("60k+"), { words: "", minPay: 60_000 });
  assert.deepEqual(readQuery("60,000+ accountant"), { words: "accountant", minPay: 60_000 });
  assert.deepEqual(readQuery("over 100k"), { words: "", minPay: 100_000 });
  assert.deepEqual(readQuery("six figures"), { words: "", minPay: 100_000 });
  // Years are not pay.
  assert.equal(readQuery("at least 3 years").minPay, undefined);
  // Pay by the hour is not compared with yearly pay; the notes say it was not used.
  const hourly = readQuery("cashier $25/hr");
  assert.deepEqual([hourly.words, hourly.minPay], ["cashier", undefined]);
  assert.match(hourly.notes!.join(" "), /I did not use "\$25\/hr"/);
  // Part time is not two topics: it is not used, and the notes say how to ask for it.
  for (const query of ["part time cashier", "part-time cashier"]) {
    assert.deepEqual(readAs(query), { roles: ["cashier"] }, query);
    assert.match(notesOf(query), /I did not use "part time".*posting_has \["part-time"\]/, query);
  }
});

test("the readings that already worked still do (bridge 26)", () => {
  assert.deepEqual(readAs("entry level accounting"), { fields: ["accounting"], level: "new grad / entry level" });
  assert.deepEqual(readAs("new grad RN"), { roles: ["registered nurse"], level: "new grad / entry level" });
  assert.deepEqual(readAs("CNA"), { roles: ["nursing assistant"] });
  assert.deepEqual(readAs("work from home data entry"), { roles: ["data entry"], remote: true, workPlace: "remote" });
  assert.deepEqual(readAs("nursing jobs in Texas"), { roles: ["nurse"], location: "Texas" });
  assert.deepEqual(readAs("second shift forklift").roles, ["warehouse worker"]);
  assert.deepEqual(readAs("bilingual spanish call center"), { roles: ["customer service representative"], topics: ["bilingual", "spanish"] });
  assert.deepEqual(readAs("over 100k"), { minPay: 100_000, payCurrency: "USD" });
  assert.equal(makePlan({ query: "remote financial analyst" }).understood.remote, true);
  assert.equal(makePlan({ query: "financial analyst" }).plan.notes.length, 0);
});

test("a pay range in the words is read whole: its bottom is the floor, its top is never a word to find", () => {
  const analyst = candidate({ title: "Data Analyst", pay: { min: 90_000, max: 105_000, currency: "USD" }, description: "Analyze data for the team." });
  for (const query of ["data analyst $80k-$110k", "data analyst $80k to $110k", "data analyst $80,000 to $110,000"]) {
    assert.equal(verdict(query, analyst), "accept", query);
    const read = readQuery(query);
    assert.equal(read.minPay, 80_000, query);
    assert.equal(read.words, "data analyst", query);
    assert.match(read.notes?.[0] ?? "", /posted pay reaches 80k .*did not use 110k as a cap/, query);
  }
  assert.equal(verdict("data analyst $120k-$140k", analyst), "reject");
});

test("with no place named, jobs are kept to the user's country, the United States when the facts file names none", () => {
  const job = (location: string, remote = false) => candidate({ title: "Financial Analyst", location, remote });
  const v = (location: string, request: Parameters<typeof makePlan>[0] = {}, remote = false) => verdict("financial analyst", job(location, remote), request);
  assert.equal(makePlan({ query: "financial analyst" }).understood.keptTo, "United States");
  // In the US, or naming no place: kept. A US company's job abroad is not; its job in the US is.
  for (const location of ["Austin, TX", "San Francisco, CA, US", "New York, NY; London, UK", "", "Headquarters", "Remote - Americas"]) assert.equal(v(location), "accept", location);
  // A word or a county before a state code that is also a country's code leaves it a state.
  for (const location of ["HQ, Indianapolis, IN", "Fort Wayne, Allen County, IN", "Office, Wilmington, DE", "Tucson, Pima County, AZ", "Hybrid, Baltimore, MD", "Hybrid, New Orleans, LA"]) {
    assert.equal(v(location), "accept", location);
  }
  for (const location of ["London, UK", "Toronto, ON, CA", "Bangalore, KA, IN", "Berlin, DE", "Vancouver, BC", "Remote - EMEA", "Sydney, NSW, AU", "Medellín, Antioquia, CO"]) {
    assert.equal(v(location), "reject", location);
  }
  // Remote jobs: open to people in the US.
  assert.equal(v("Remote", {}, true), "accept");
  assert.equal(v("Remote (UK)", {}, true), "reject");
  // The facts file's country, when it names one.
  assert.equal(makePlan({ query: "financial analyst", home: "London, UK" }).understood.keptTo, "United Kingdom");
  assert.equal(v("London, UK", { home: "London, UK" }), "accept");
  assert.equal(v("Austin, TX", { home: "London, UK" }), "reject");
  // A place named, or "anywhere", lifts it.
  assert.equal(makePlan({ query: "financial analyst anywhere" }).understood.keptTo, null);
  assert.equal(verdict("financial analyst anywhere", job("London, UK")), "accept");
  assert.equal(v("London, UK", { location: "London" }), "accept");
  assert.equal(makePlan({ query: "financial analyst", location: "London" }).understood.keptTo, null);
});

test("a place's state or country after the comma counts, and a board's country code is a country", () => {
  const cases: [string, string, boolean][] = [
    ["United States", "", false], ["United States", "Toronto, ON, CA", false], ["United States", "San Francisco, CA", true], ["United States", "Remote - US", true],
    ["United States", "Bangalore, KA, IN", false], ["United States", "New York, NY; London, UK", true],
    ["Vancouver, WA", "Vancouver, BC", false], ["Vancouver, WA", "Vancouver, WA", true], ["Vancouver, WA", "Vancouver", true], ["Vancouver, BC", "Vancouver, WA", false],
    ["Cambridge, MA", "Cambridge, UK", false], ["Cambridge, MA", "Cambridge, MA", true], ["Cambridge, MA", "Boston, MA", true],
    ["Portland, OR", "Portland, ME", false], ["Portland, OR", "Portland, Oregon", true], ["Chicago, IL", "Chicago, Illinois", true], ["London, UK", "London, ON", false],
  ];
  for (const [asked, location, want] of cases) assert.equal(placeMatches(placeFor(asked), location), want, `${asked} | ${location}`);
});

