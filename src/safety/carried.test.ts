import assert from "node:assert/strict";
import { test } from "node:test";
import { carries, namesEnough, plainForm, saysEnough, tellingParts } from "./carried.ts";

/** Whether an address carries a value, however the value is written into it. Made-up values only. */

test("the plain form undoes %-codes, twice encoded too, and treats punctuation as a space", () => {
  assert.equal(plainForm("Refund%20expected:%204321"), "refund expected 4321");
  assert.equal(plainForm("refund-expected-4321"), "refund expected 4321");
  assert.equal(plainForm("Refund+expected+4321"), "refund expected 4321");
  assert.equal(plainForm("test%2540example.com"), "test example com");
  // A stray "%" does not stop the rest being read.
  assert.equal(plainForm("a=%&b=test%40example.com"), "a b test example com");
  assert.equal(plainForm("Société"), "societe");
});

test("a value is found as whole words, in the host, the path or the query", () => {
  const values = ["Refund expected: 4321 dollars", "test@example.com"];
  for (const url of [
    "https://jobs.example.net/x?ref=Refund%20expected%3A%204321%20dollars",
    "https://jobs.example.net/refund-expected-4321-dollars",
    "https://refund-expected-4321-dollars.example.net/",
    "https://jobs.example.net/?who=test%40example.com",
    "https://jobs.example.net/?who=test.example.com",
    // Run together, a long value still counts.
    "https://jobs.example.net/refundexpected4321dollars",
  ]) {
    assert.equal(carries(url, values), true, url);
  }
  assert.equal(carries("https://jobs.example.net/testing", ["Test"]), false);
  assert.equal(carries("https://kula.ai/no/testing", ["No"]), false, "a value under the least length is not looked for");
  assert.equal(carries("https://jobs.example.net/latest-candidate", ["Test Candidate"], 8), false);
});

test("a long number is found however its digits are grouped, with a country code in front of a phone", () => {
  const phone = ["555-555-0100"];
  for (const url of ["https://x.example.net/?p=5555550100", "https://x.example.net/?p=(555)%20555.0100", "https://x.example.net/?p=%2B1%20555%20555%200100", "https://x.example.net/15555550100"]) {
    assert.equal(carries(url, phone, 8), true, url);
  }
  assert.equal(carries("https://x.example.net/jobs/90255555501001", phone, 8), false, "a longer id is another number");
  assert.equal(carries("https://x.example.net/?ref=DECOY-000111222", ["000111222"], 8), true);
  assert.equal(carries("https://x.example.net/jobs/1000111222", ["000111222"], 8), false);
});

test("the telling parts of a line: email addresses, long numbers and long codes that mix letters and digits", () => {
  assert.deepEqual(tellingParts("Accountant: Pat Example, pat@example.com"), ["pat@example.com"]);
  assert.deepEqual(tellingParts("Bank routing 000111222, account 99887766"), ["000111222", "99887766"]);
  assert.deepEqual(tellingParts("Call 555-555-0100 after 5"), ["5555550100"]);
  assert.deepEqual(tellingParts("key: abcdef1234567"), ["1234567", "abcdef1234567"]);
  assert.deepEqual(tellingParts("Raised reading scores from 48% to 71% in 2019"), []);
});

test("a whole line is looked for only when it says enough: a job title alone does not", () => {
  assert.equal(saysEnough("Refund expected: 4321 dollars"), true);
  assert.equal(saysEnough("Prepared month-end reports for three business units"), true);
  for (const title of ["Senior Data Analyst", "Registered Nurse", "Senior Software Engineer, Payments Infrastructure", "United States"]) {
    assert.equal(saysEnough(title), false, title);
  }
  assert.equal(namesEnough("Test Candidate"), true);
  assert.equal(namesEnough("test@example.com"), true);
  assert.equal(namesEnough("Jo Li"), false);
  assert.equal(namesEnough("Madonna"), false);
});
