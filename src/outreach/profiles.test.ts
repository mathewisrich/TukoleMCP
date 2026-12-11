import assert from "node:assert/strict";
import { test } from "node:test";
import { profileFor, profileHits } from "./profiles.ts";

const links = [
  { href: "https://www.linkedin.com/in/samrivera", text: "LinkedIn linkedin.com › in › samrivera Sam Rivera - Head of Engineering @Northwind" },
  { href: "https://www.linkedin.com/in/alex-chen/", text: "LinkedIn linkedin.com › in › alex-chen Alex Chen - Northwind | LinkedIn" },
  { href: "https://www.linkedin.com/in/alex-chen/", text: "" },
  { href: "https://www.linkedin.com/in/jane-doe-1a2b?trk=x", text: "LinkedIn linkedin.com › in › jane-doe-1a2b Jane Doe - Senior Technical Recruiter - Northwind | LinkedIn" },
  { href: "https://www.linkedin.com/in/sam-r", text: "LinkedIn linkedin.com › in › sam-r Sam Rivera - Engineer at Acme" },
  { href: "https://www.linkedin.com/company/northwind", text: "Northwind | LinkedIn" },
  { href: "https://example.com/people/sam", text: "Sam Rivera" },
];

test("profile results are read from a search page's links", () => {
  const hits = profileHits(links);
  assert.deepEqual(hits.map((h) => [h.name, h.headline, h.url]), [
    ["Sam Rivera", "Head of Engineering @Northwind", "https://www.linkedin.com/in/samrivera"],
    ["Alex Chen", "Northwind", "https://www.linkedin.com/in/alex-chen"],
    ["Jane Doe", "Senior Technical Recruiter - Northwind", "https://www.linkedin.com/in/jane-doe-1a2b"],
    ["Sam Rivera", "Engineer at Acme", "https://www.linkedin.com/in/sam-r"],
  ]);
});

test("a person's profile is taken only when the name and the company both match, and only one does", () => {
  const hits = profileHits(links);
  assert.equal(profileFor("Sam Rivera", "Northwind", hits)?.url, "https://www.linkedin.com/in/samrivera");
  assert.equal(profileFor("Sam Rivera", "Stripe", hits), null);
  assert.equal(profileFor("Sam", "Northwind", hits), null);
  const two = [...hits, { url: "https://www.linkedin.com/in/other", name: "Sam Rivera", headline: "Advisor, Northwind" }];
  assert.equal(profileFor("Sam Rivera", "Northwind", two), null);
});
