import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRewrite, namesIn, numbersIn } from "./fact-check.ts";
import { Vocabulary } from "./vocabulary.ts";

const vocabulary = new Vocabulary({
  x: { Payments: ["payment", "payments"], Webhooks: ["webhook", "webhooks"], Kubernetes: ["kubernetes"], Ledger: ["ledger"], Go: ["go", "golang"] },
});
const source = "Integrated Adyen card and bank payments (ACH, SEPA) with HMAC-verified webhooks for secure subscription billing.";
const entryContext = `Software Engineer\nAcme Pay\n${source}\nShipped one React Native codebase to iOS, Android, and web.`;
const check = (text: string) => checkRewrite(text, { source, entryContext, vocabulary });

test("a rewording that only changes words passes", () => {
  assert.deepEqual(check("Built secure subscription billing on Adyen card and bank payments (ACH, SEPA), with HMAC-verified webhooks."), { ok: true, reason: null });
});

test("a new number is rejected", () => {
  assert.equal(check("Integrated Adyen payments for 5,000 members with HMAC-verified webhooks.").reason, 'adds the number "5000"');
  assert.equal(check("Cut payment failures by 40% with HMAC-verified webhooks.").reason, 'adds the number "40%"');
});

test("a new skill is rejected, even when the job asks for it", () => {
  assert.equal(check("Integrated Adyen payments and a ledger with HMAC-verified webhooks.").reason, 'adds the skill "Ledger"');
  assert.equal(check("Integrated Adyen payments on Kubernetes with webhooks.").reason, 'adds the skill "Kubernetes"');
});

test("a new name is rejected", () => {
  assert.equal(check("Integrated Adyen and Stripe payments with HMAC-verified webhooks.").reason, 'adds the name "Stripe"');
});

test("a name from elsewhere in the same role is allowed", () => {
  assert.equal(check("Integrated Adyen card payments for the React Native app, with HMAC-verified webhooks.").ok, true);
});

test("empty and bloated rewordings are rejected", () => {
  assert.equal(check("  ").reason, "empty");
  assert.equal(check(`${source} ${"and more words ".repeat(12)}`).reason, "much longer than the original");
});

test("numbers and names are read consistently", () => {
  assert.deepEqual(numbersIn("12,000+ orders ($80M+ volume), 2.5M+ records, 10.6% rate, 20–40 hours"), ["12000", "80m", "2.5m", "10.6%", "20", "40"]);
  assert.deepEqual(namesIn("Built Relay for Claude Code. Shipped on Next.js"), ["Relay", "Claude", "Code", "Next.js"]);
});

test("a rewording may draw on the person's own facts about the same work, and on nothing else", () => {
  const vocabulary = new Vocabulary({ Web: { "Next.js": ["nextjs"], React: [], Vue: [] }, Charts: { "Chart.js": [] } });
  const source = "Lead developer of ShopMetrics, a retail analytics platform that turns raw sales exports into interactive dashboards.";
  const base = { source, entryContext: source, vocabulary };
  const frontend = "Lead developer of ShopMetrics, building interactive Next.js dashboards with Chart.js from raw sales exports.";
  // Without the facts, the new technologies are refused.
  assert.equal(checkRewrite(frontend, base).ok, false);
  // With the person's own fact about that work, they are allowed.
  const facts = "ShopMetrics dashboards are built with Next.js 15 App Router and Chart.js, used by 12 staff.";
  assert.equal(checkRewrite(frontend, { ...base, facts }).ok, true);
  assert.equal(checkRewrite(`${frontend.slice(0, -1)} for 12 staff.`, { ...base, facts }).ok, true);
  // A technology or a number that is in neither is still refused.
  assert.match(checkRewrite(frontend.replace("Next.js", "Vue"), { ...base, facts }).reason ?? "", /Vue/);
  assert.match(checkRewrite(`${frontend.slice(0, -1)} for 40 staff.`, { ...base, facts }).reason ?? "", /40/);
});

test("a name is caught after a full stop, colon or semicolon, and inside no other word", () => {
  assert.equal(check("Integrated Adyen card and bank payments with HMAC-verified webhooks. Netflix adopted the design.").reason, 'adds the name "Netflix"');
  assert.equal(check("Integrated Adyen card and bank payments with HMAC-verified webhooks for: Netflix.").reason, 'adds the name "Netflix"');
  assert.equal(check("Integrated Adyen card and bank payments with HMAC-verified webhooks; Visa licensed it.").reason, 'adds the name "Visa"');
  // "AI" is not found inside "secure" or "failed", nor "Uber" inside "Kubernetes".
  assert.equal(check("Integrated Adyen card and bank payments with AI and HMAC-verified webhooks.").reason, 'adds the name "AI"');
});

test("a number written in words or with a magnitude is caught", () => {
  assert.equal(check("Integrated Adyen payments for twelve teams with HMAC-verified webhooks.").reason, 'adds the number "twelve"');
  assert.equal(check("Integrated Adyen payments with HMAC-verified webhooks for 3 million members.").reason, 'adds the number "3 million"');
  assert.equal(check("Cut failed Adyen payments by ninety percent with HMAC-verified webhooks.").reason, 'adds the number "ninety percent"');
});
