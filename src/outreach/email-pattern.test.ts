import assert from "node:assert/strict";
import { test } from "node:test";
import { companyDomain, emailsAt, guessEmail, hostFits, inferPattern, isRoleAddress, linksInText, nameNear, patternOf, registrable } from "./email-pattern.ts";

test("addresses at the company's domain are picked out of a page, each once", () => {
  const page = "Press: press@acme.com. Jane Doe <Jane.Doe@acme.com>, mailto:jane.doe@acme.com, sales@eu.acme.com, bob@gmail.com, x@acme.co";
  assert.deepEqual(emailsAt(page, "acme.com"), ["press@acme.com", "jane.doe@acme.com", "sales@eu.acme.com"]);
  assert.equal(isRoleAddress("careers@acme.com"), true);
  assert.equal(isRoleAddress("press+eu@acme.com"), true);
  assert.equal(isRoleAddress("jane.doe@acme.com"), false);
});

test("the pattern an address follows for a named person", () => {
  assert.equal(patternOf("jane.doe@acme.com", "Jane Doe"), "first.last");
  assert.equal(patternOf("jdoe@acme.com", "Jane Q. Doe"), "flast");
  assert.equal(patternOf("jane@acme.com", "Jane Doe"), "first");
  assert.equal(patternOf("janed@acme.com", "Jane Doe"), "firstl");
  assert.equal(patternOf("jose.nunez@acme.com", "José Núñez"), "first.last");
  assert.equal(patternOf("someone@acme.com", "Jane Doe"), null);
  assert.equal(patternOf("jane@acme.com", "Jane"), null);
});

test("a name written next to an address counts only when the address fits it", () => {
  assert.equal(nameNear("Talk to our founder, Dana Okafor (dana@acme.com) about it.", "dana@acme.com"), "Dana Okafor");
  assert.equal(nameNear("Built by Acme Robotics. Write to dana@acme.com", "dana@acme.com"), null);
});

test("the pattern most public addresses follow, with how sure it is", () => {
  assert.deepEqual(inferPattern([{ email: "jane.doe@acme.com", name: "Jane Doe" }, { email: "sam.lee@acme.com", name: "Sam Lee" }, { email: "careers@acme.com", name: null }]), {
    pattern: "first.last",
    confidence: "high",
    evidence: [{ email: "jane.doe@acme.com", name: "Jane Doe" }, { email: "sam.lee@acme.com", name: "Sam Lee" }],
  });
  assert.equal(inferPattern([{ email: "dana@acme.com", name: "Dana Okafor" }])?.confidence, "medium");
  // With no name, only the shape of an address with a dot between two words says anything, and only a little.
  assert.deepEqual(inferPattern([{ email: "kim.park@acme.com", name: null }]), { pattern: "first.last", confidence: "low", evidence: [{ email: "kim.park@acme.com", name: null }] });
  assert.equal(inferPattern([{ email: "kpark@acme.com", name: null }, { email: "hello@acme.com", name: null }]), null);
  assert.equal(guessEmail("Robin Gray", "first.last", "acme.com"), "robin.gray@acme.com");
  assert.equal(guessEmail("Madonna", "first.last", "acme.com"), null);
});

test("the company's own domain, never a job board, a social site or a data seller", () => {
  assert.equal(registrable("www.jobs.acme.com"), "acme.com");
  assert.equal(registrable("www.acme.co.uk"), "acme.co.uk");
  assert.equal(hostFits("getquillwork.com", "Quillwork"), true);
  assert.equal(hostFits("example.com", "Quillwork"), false);
  const results = [
    "https://www.linkedin.com/company/quillwork",
    "https://boards.greenhouse.io/quillwork",
    "https://rocketreach.co/quillwork-email-format",
    "https://www.getquillwork.com/about",
  ];
  assert.equal(companyDomain("Quillwork", results), "getquillwork.com");
  assert.equal(companyDomain("Harbor Freightways", ["https://www.harborfreightways.com/"]), "harborfreightways.com");
  assert.equal(companyDomain("Acme", ["https://www.glassdoor.com/acme"]), null);
  assert.ok(linksInText("Learn more at ledgerline.io or write to jobs@ledgerline.io").includes("https://ledgerline.io"));
});
