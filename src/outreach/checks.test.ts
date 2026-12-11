import assert from "node:assert/strict";
import { test } from "node:test";
import { isBlockedCompany } from "./checks.ts";

test("the current employer is blocked however it is written", () => {
  const blocked = ["Acme Printing", "AcmeFlow"];
  assert.equal(isBlockedCompany("Acme Printing", blocked), true);
  assert.equal(isBlockedCompany("acme printing, inc.", blocked), true);
  assert.equal(isBlockedCompany("Acme Flow", blocked), true);
  assert.equal(isBlockedCompany("Stripe", blocked), false);
  assert.equal(isBlockedCompany("Stripe", [""]), false);
});

test("a first message must fit its channel, greet by name, and avoid worn phrases, visas and new numbers", async () => {
  const { checkOutreach } = await import("./checks.ts");
  const facts = "Built a demo live for 50+ students. 47 of 48 tasks.";
  const good = "Hi Sam, I applied for the Demo Engineer role. I built a shop demo used live by 50+ students at a local college. Glad to connect.";
  assert.equal(checkOutreach(good, "linkedin note", "Sam", facts).ok, true);
  const long = checkOutreach(`${good} ${"More words here. ".repeat(10)}`, "linkedin note", "Sam", facts);
  assert.match(long.problems.join(";"), /characters/);
  const bad = checkOutreach("Hello there, I am excited to reach out! I have 9 years and need visa sponsorship.", "linkedin message", "Sam", facts);
  assert.equal(bad.ok, false);
  assert.match(bad.problems.join(";"), /open with "Hi Sam,"/);
  assert.match(bad.problems.join(";"), /excited|reach out/);
  assert.match(bad.problems.join(";"), /visa/);
  assert.match(bad.problems.join(";"), /number "9"/);
  assert.match(bad.problems.join(";"), /exclamation/);
});

// A draft first message as draft_outreach checks it, with the facts and the context it is checked against.
const DRAFT_FACTS = "Built a Python fraud-scoring pipeline on Kubernetes that reviews 50,000 charges a day.\nLed the move of 12 services from a monolith to Kubernetes.\nSenior Software Engineer, Backend (ML Training and Serving) Northwind";
const DRAFT_GOOD =
  "Hi Jordan,\n\nI applied for the Senior Software Engineer, Backend (ML Training and Serving) role on your team. At Example Company I built a Python fraud-scoring pipeline on Kubernetes that reviews 50,000 charges a day, and led the move of 12 services from a monolith to Kubernetes. Your team keeps shared ML platforms reliable for the rest of Northwind, and that is the work I want to do more of.\n\nCould you tell me who owns hiring for this role, or whether the team runs training jobs on Kubernetes today?\n\nTest Candidate";
const DRAFT_CONTEXT = {
  own: ["Example Company", "Sample Labs", "State University", "Python", "TypeScript", "Kubernetes"],
  to: { name: "Jordan Lee", title: "Engineering Manager, ML Platform", company: "Northwind" },
  job: { title: "Senior Software Engineer, Backend (ML Training and Serving)", company: "Northwind" },
  blocked: ["Example Company", "Blocked Corp"],
};

test("every worn phrase and every word about visas or pay is named, so one rewrite fixes them all", async () => {
  const { checkOutreach } = await import("./checks.ts");
  const result = checkOutreach("Hi Jordan,\n\nI'm reaching out because I'm passionate about ML platforms. Would love a quick call.", "email", "Jordan", DRAFT_FACTS);
  const said = result.problems.join(";");
  for (const phrase of ["reaching out", "passionate", "Would love", "quick call"]) assert.match(said, new RegExp(`"${phrase}"`), said);
  const visa = checkOutreach("Hi Jordan, I am on OPT, will need sponsorship later, and hold no green card.", "email", "Jordan", DRAFT_FACTS).problems.join(";");
  for (const word of ["OPT", "sponsorship", "green card"]) assert.match(visa, new RegExp(`"${word}"`), visa);
});

test("a claim about the user names no employer, school or skill the facts do not hold", async () => {
  const { checkOutreach, untracedNames } = await import("./checks.ts");
  // Stripe and Google are in none of the user's facts.
  const made = checkOutreach("Hi Jordan,\n\nI built a fraud pipeline at Stripe and Google that reviews 50,000 charges a day.", "email", "Jordan", DRAFT_FACTS, DRAFT_CONTEXT);
  assert.equal(made.ok, false);
  assert.match(made.problems.join(";"), /"Stripe", "Google" in a claim about the user/);
  // The good draft names the user's own employer, the job, the reader's company and skills from the facts: it passes.
  const good = checkOutreach(DRAFT_GOOD, "email", "Jordan", DRAFT_FACTS, DRAFT_CONTEXT);
  assert.deepEqual(good.problems, []);
  // A question, or a line about the reader's team, is no claim about the user.
  assert.deepEqual(untracedNames("Could you tell me whether Temporal Cloud runs on Go? Your team at Temporal ships fast.", DRAFT_FACTS), []);
  // Words that start a sentence, greetings and months are not names; parts of a named tool count by its name.
  assert.deepEqual(untracedNames("Since May I have led the Kubernetes move. Built it with Python-based jobs.", DRAFT_FACTS), []);
  assert.deepEqual(untracedNames("I studied at MIT and worked at Initech.", DRAFT_FACTS), ["MIT", "Initech"]);
  // Without a context the check is the one callers had before: numbers, length, greeting, phrases.
  assert.equal(checkOutreach(DRAFT_GOOD, "email", "Jordan", DRAFT_FACTS).ok, true);
});

test("an email address the facts do not hold is a guess, and is never written as if known", async () => {
  const { checkOutreach } = await import("./checks.ts");
  const guessed = checkOutreach("Hi Jordan, I applied for the role. I also copied jordan.lee@northwind.com on my note to the team.", "email", "Jordan", DRAFT_FACTS);
  assert.equal(guessed.ok, false);
  assert.match(guessed.problems.join(";"), /"jordan\.lee@northwind\.com", which is not in the facts; an address made from a company's pattern is only a guess/);
  // A public address the caller knows is real, or one in the facts, is fine.
  const careers = "Hi Jordan, I applied for the role and sent the same note to careers@northwind.com.";
  assert.equal(checkOutreach(careers, "email", "Jordan", DRAFT_FACTS, { addresses: ["careers@northwind.com"] }).ok, true);
  assert.equal(checkOutreach(careers, "email", "Jordan", `${DRAFT_FACTS}\nNorthwind's careers page lists careers@northwind.com.`).ok, true);
});

test("nothing is written to anyone at the user's current employer, however the person or address shows it", async () => {
  const { blockedRecipient, checkOutreach, isBlockedCompany } = await import("./checks.ts");
  const blocked = ["Example Company", "Société Générale", "Johnson & Johnson"];
  assert.equal(blockedRecipient({ company: "Staffing Partners", title: "Recruiter at Example Company" }, blocked), "Example Company");
  assert.equal(blockedRecipient({ title: "Talent @ Example Company | hiring" }, blocked), "Example Company");
  assert.equal(blockedRecipient({ email: "pat@examplecompany.com" }, blocked), "Example Company");
  assert.equal(blockedRecipient({ email: "pat@mail.examplecompany.co.uk" }, blocked), "Example Company");
  assert.equal(blockedRecipient({ company: "Northwind", title: "Recruiter, Payments", email: "jordan@northwind.com" }, blocked), null);
  // Role words in a title are no company.
  assert.equal(blockedRecipient({ title: "Senior Recruiter" }, ["Acme Recruiters Inc"]), null);
  assert.equal(isBlockedCompany("Societe Generale", blocked), true);
  assert.equal(isBlockedCompany("Johnson and Johnson", blocked), true);
  assert.equal(isBlockedCompany("AT&T", ["ATT"]), true);

  const toEmployer = checkOutreach("Hi Pat, I applied for the role.", "email", "Pat", DRAFT_FACTS, { ...DRAFT_CONTEXT, to: { name: "Pat Doe", title: "Recruiter at Example Company", company: "Staffing Partners" } });
  assert.match(toEmployer.problems.join(";"), /to someone at Example Company: the user's current employer/);
  const addressAtEmployer = checkOutreach("Hi Jordan, I applied for the role. Please reply to pat@examplecompany.com.", "email", "Jordan", DRAFT_FACTS, DRAFT_CONTEXT);
  assert.match(addressAtEmployer.problems.join(";"), /"pat@examplecompany\.com", at Example Company/);
});

test("a time to talk and the call's length are no claims, and a number about the user still is", async () => {
  const { checkOutreach } = await import("./checks.ts");
  const fine = [
    "Hi Jordan, could we talk for 15 minutes next week?",
    "Hi Jordan, I applied for the role. Would a 15-minute call on Thursday at 10:30 work?",
    "Hi Jordan, I would welcome 20 minutes of your time.",
    "Hi Jordan, I am free Tuesday at 2 or Wednesday 3-4pm, for 20-30 minutes.",
    "Hi Jordan, does 9am PT on Friday suit you?",
  ];
  for (const message of fine) assert.deepEqual(checkOutreach(message, "email", "Jordan", DRAFT_FACTS).problems, [], message);
  const claims = [
    ["Hi Jordan, I cut deploys from 40 minutes to 5 minutes.", "40"],
    ["Hi Jordan, built the billing service in 3 hours.", "3"],
    ["Hi Jordan, I have 9 years of Go and can talk Tuesday at 2pm.", "9"],
  ];
  for (const [message, number] of claims) assert.match(checkOutreach(message!, "email", "Jordan", DRAFT_FACTS).problems.join(";"), new RegExp(`number "${number}"`), message);
});
