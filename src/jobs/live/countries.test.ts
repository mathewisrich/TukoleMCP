import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { COUNTRIES_FILE, countryOf, namesNowhere, opensTo, placesNamed, readCountries } from "./countries.ts";

const named = (location: string) => {
  const n = placesNamed(location);
  return { countries: [...n.countries].sort(), regions: [...n.regions].sort() };
};

test("the countries and regions a job's place names, read the way boards write them", () => {
  assert.deepEqual(named("Remote (UK)"), { countries: ["United Kingdom"], regions: [] });
  assert.deepEqual(named("Remote - EMEA"), { countries: [], regions: ["EMEA"] });
  assert.deepEqual(named("IN - Bangalore"), { countries: ["India"], regions: [] }, "IN before a dash is India, not Indiana");
  assert.deepEqual(named("London, ON, Canada"), { countries: ["Canada"], regions: [] });
  assert.deepEqual(named("Remote - New Mexico"), { countries: ["United States"], regions: [] });
  assert.deepEqual(named("Johannesburg, South Africa"), { countries: ["South Africa"], regions: [] });
  assert.deepEqual(named("Remote - Latin America"), { countries: [], regions: ["LATAM"] });
  assert.deepEqual(named("Austin, TX"), { countries: ["United States"], regions: [] });
  assert.deepEqual(named("Lagos"), { countries: ["Nigeria"], regions: [] }, "a city alone names its country");
  assert.deepEqual(named("Hybrid, On-site"), { countries: [], regions: [] });
});

test("the one country a person's place is in, or none when it names more or nothing", () => {
  assert.equal(countryOf("Chicago, IL")?.label, "United States");
  assert.equal(countryOf("Toronto, ON")?.label, "Canada");
  assert.equal(countryOf("London, UK")?.label, "United Kingdom");
  assert.equal(countryOf("Bengaluru")?.label, "India");
  assert.equal(countryOf("Remote · United States, Canada"), null);
  assert.equal(countryOf("somewhere nice"), null);
});

test("a remote job is open to a country when it names it, a region it is in, anywhere, or nowhere", () => {
  const us = countryOf("United States")!;
  const ng = countryOf("Nigeria")!;
  assert.ok(opensTo(us, "Remote - US"));
  assert.ok(opensTo(us, "Remote - North America"));
  assert.ok(opensTo(us, "Worldwide"));
  assert.ok(opensTo(us, "Remote"));
  assert.ok(opensTo(us, "Anywhere"));
  assert.ok(!opensTo(us, "Anywhere in Europe"));
  assert.ok(!opensTo(us, "Remote (UK)"));
  assert.ok(!opensTo(us, "Remote · Anguilla, Antigua and Barbuda, Aruba"));
  assert.ok(opensTo(ng, "Remote - EMEA"));
  assert.ok(opensTo(ng, "Remote - Africa"));
  assert.ok(!opensTo(ng, "Remote - Europe"));
  assert.ok(namesNowhere("Remote"));
  assert.ok(!namesNowhere("Remote - US"));
});

test("countries and regions are data: a country in a region the file does not have is an error", (t) => {
  assert.ok(COUNTRIES_FILE.endsWith(path.join("data", "countries.json")));
  assert.doesNotThrow(() => readCountries(COUNTRIES_FILE));
  const dir = mkdtempSync(path.join(tmpdir(), "tukole-countries-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "countries.json");
  writeFileSync(file, JSON.stringify({ regions: [{ label: "Nordics", names: ["nordics"] }], countries: [{ label: "Iceland", names: ["iceland"], cities: ["reykjavik"], regions: ["Nordics"] }] }));
  const lex = readCountries(file);
  assert.deepEqual([...placesNamed("Reykjavik", lex).countries], ["Iceland"]);
  assert.ok(opensTo(countryOf("Iceland", lex)!, "Remote - Nordics", lex));
  writeFileSync(file, JSON.stringify({ regions: [], countries: [{ label: "Iceland", names: ["iceland"], regions: ["Nordics"] }] }));
  assert.throws(() => readCountries(file), /Iceland is in "Nordics", which is not one of the regions/);
  writeFileSync(file, JSON.stringify({ regions: [], countries: [{ label: "Iceland" }] }));
  assert.throws(() => readCountries(file), /country 1 needs a label and names/);
});
