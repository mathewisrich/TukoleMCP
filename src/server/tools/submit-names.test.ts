import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredJob } from "../../store/store.ts";
import { saysSubmit } from "../../safety/submit-words.ts";
import { passedNotNamed, wordNotPassed } from "./apply.ts";

const job = (id: number, title: string, company: string) => ({ id, title, company }) as StoredJob;

test("a submit names only jobs that were passed: any other company, title word or id stops it", () => {
  const passed = [job(2, "Software Engineer", "Beta Labs")];
  for (const words of ["Submit it", "Submit the Beta Labs application", "Submit the software engineer one", "Submit job 2", "Yes, go ahead and submit it now please", "Submit it, then show me the tracker"]) {
    assert.equal(wordNotPassed(words, passed), null, words);
  }
  assert.equal(wordNotPassed("Submit the Stripe application", passed), "stripe");
  assert.equal(wordNotPassed("Submit the senior software engineer application", passed), "senior");
  assert.equal(wordNotPassed("Submit jobs 2 and 3", passed), "3");
  assert.equal(wordNotPassed("Submit the nursing application", passed), "nursing");
});

test("a company is said whole and an id after job or # is an id, while a title may be said short", () => {
  assert.equal(wordNotPassed("Submit the Datadog application", [job(4, "Data Engineer", "Databricks")]), "datadog");
  assert.equal(wordNotPassed("Submit the Databricks application", [job(4, "Data Engineer", "Databricks")]), null);
  const one = [job(3, "Machine Learning Engineer", "Acme")];
  for (const words of ["Submit job 1", "Submit number 1", "Submit #1"]) assert.equal(wordNotPassed(words, one), "1", words);
  assert.equal(wordNotPassed("Submit the 1 application", one), null);
  assert.equal(wordNotPassed("Submit the machine engineer one", one), null);
  assert.equal(wordNotPassed("Submit the Software Engineer 2 application", [job(5, "Software Engineer 2", "Beta")]), null);
  assert.equal(wordNotPassed("Submit these 2 applications", [job(5, "Designer", "Beta"), job(6, "Writer", "Beta")]), null);
  // "both" and "all" lead a name; they do not end the order.
  const two = [job(2, "Software Engineer", "Beta Labs"), job(3, "Designer", "Acme")];
  for (const words of ["Submit all the Stripe applications", "Submit both Stripe applications", "Submit both of the Stripe ones"]) assert.equal(wordNotPassed(words, two), "stripe", words);
  assert.equal(wordNotPassed("Submit both", two), null);
});

test("employer and role are read apart: every passed job must be at a named company and have a named role", () => {
  const acmeEngineer = job(1, "Backend Engineer", "Acme");
  const acmeAnalyst = job(2, "Data Analyst", "Acme");
  const betaEngineer = job(3, "Backend Engineer", "Beta Labs");
  const betaAnalyst = job(4, "Data Analyst", "Beta Labs");
  // A 2 by 2 grid: the message names Acme engineers; any other pair leaves one out, in either order.
  const words = "Submit both Acme engineer applications";
  for (const pair of [[acmeEngineer, betaEngineer], [betaEngineer, acmeEngineer], [acmeEngineer, acmeAnalyst], [acmeAnalyst, acmeEngineer], [acmeEngineer, betaAnalyst]]) {
    assert.notEqual(passedNotNamed(words, pair), null, pair.map((j) => `${j.title} at ${j.company}`).join(", "));
  }
  assert.equal(passedNotNamed("Submit the applications to Acme", [acmeEngineer, betaAnalyst])?.id, 4);
  assert.equal(passedNotNamed("Submit both Acme applications", [acmeEngineer, betaAnalyst])?.id, 4);
  assert.equal(passedNotNamed("Submit both Acme applications", [acmeEngineer, acmeAnalyst]), null);
  assert.equal(passedNotNamed("Submit both engineer applications", [acmeEngineer, betaEngineer]), null);
  assert.equal(passedNotNamed("Submit the Beta Labs and Acme applications", [acmeEngineer, betaAnalyst]), null);
  assert.equal(passedNotNamed("Submit both", [acmeEngineer, betaAnalyst]), null);
  assert.equal(wordNotPassed("Submit both immediately", [acmeEngineer, betaAnalyst]), null);
  assert.equal(wordNotPassed("Submit all 3", [acmeEngineer, acmeAnalyst, betaAnalyst]), null);
});

test("a list that pairs employers and roles is refused by the words, since the name checks alone would let a crossed pair go", () => {
  // passedNotNamed reads employer and role apart, so "Acme analyst and Beta engineer" fits an Acme engineer and a Beta
  // analyst. The words grammar refuses such a list; widening it must keep this case refused, or pair the names per job.
  for (const words of ["Submit the Acme analyst and Beta engineer applications", "Submit both the Acme analyst and Beta engineer applications", "Submit Acme analyst and Beta engineer"]) {
    assert.equal(saysSubmit(words, [], ["Acme", "Beta"]).ok, false, words);
  }
  assert.equal(saysSubmit("Submit both applications", [], ["Acme", "Beta"]).ok, true);
});

test("names after several leading words are read, and every word of a name must be the job's", () => {
  const gm = job(1, "Software Engineer", "General Motors");
  const gd = job(2, "Software Engineer", "General Dynamics");
  const gmAnalyst = job(3, "Data Analyst", "General Motors");
  const c1 = job(4, "Software Engineer", "Capital One");
  const cg = job(5, "Software Engineer", "Capital Group");
  const scaleAi = job(6, "Software Engineer", "Scale AI");
  const scale = job(7, "Software Engineer", "Scale");
  const pm = job(8, "Product Manager", "Acme");
  const pd = job(9, "Product Designer", "Beta Labs");
  const da = job(10, "Data Analyst", "Acme");
  const dbe = job(11, "Database Engineer", "Acme");
  const known = [gm, gd, gmAnalyst, c1, cg, scaleAi, scale, pm, pd, da, dbe];
  const left = (words: string, passed: StoredJob[]): number | undefined => passedNotNamed(words, passed, passed, known.map((j) => j.company))?.id;
  assert.equal(left("Submit both of the General Motors applications", [gm, gd]), 2);
  assert.equal(left("Submit all of my General Motors ones", [gm, gmAnalyst, gd]), 2);
  assert.equal(left("Submit both of the General Motors applications", [gm, gmAnalyst]), undefined);
  assert.equal(left("Submit the Capital One application", [cg]), 5);
  assert.equal(left("Submit the application at Capital One", [cg]), 5);
  assert.equal(left("Submit the Capital One application", [c1]), undefined);
  assert.equal(left("Submit the Scale application", [scaleAi]), 6);
  assert.equal(left("Submit the Scale AI application", [scale]), 7);
  assert.equal(left("Submit both Scale applications", [scale, scaleAi]), undefined);
  assert.equal(left("Submit both Product Manager applications", [pm, pd]), 9);
  assert.equal(left("Submit both Data applications", [da, dbe]), 11);
  assert.equal(left("Submit both General applications", [gm, gd]), undefined);
  assert.equal(left("Submit the Acme analyst application and the Capital One one", [da, c1]), undefined);
  assert.equal(left("Submit job 4", [c1]), undefined);
  // A company named only by words of the job's own title does not take the job away.
  assert.equal(passedNotNamed("Submit the Data Analyst application", [da], [da], ["Data", "Acme"]), null);
});

test("a company written with & or an apostrophe, and a name that begins with all, are read as one name", () => {
  const jj = job(1, "Software Engineer", "Johnson & Johnson");
  const jc = job(2, "Software Engineer", "Johnson Controls");
  const adk = job(3, "Software Engineer", "All Day Kitchens");
  const dk = job(4, "Software Engineer", "Day Kitchens Co");
  const moodys = job(5, "Data Analyst", "Moody's");
  assert.equal(passedNotNamed("Submit the Johnson & Johnson application", [jc])?.id, 2);
  assert.equal(passedNotNamed("Submit the Johnson & Johnson application", [jj]), null);
  assert.equal(passedNotNamed("Submit the Johnson and Johnson application", [jc], [jc], ["Johnson & Johnson"])?.id, 2);
  assert.equal(passedNotNamed("Submit the All Day Kitchens application", [dk])?.id, 4);
  assert.equal(passedNotNamed("Submit the All Day Kitchens application", [adk]), null);
  assert.equal(passedNotNamed("Submit all the Day Kitchens applications", [dk]), null);
  assert.equal(wordNotPassed("Submit the Moodys application", [moodys]), null);
  assert.equal(passedNotNamed("Submit the Moodys application", [moodys]), null);
});

test("a company named with an everyday word is that company only where a name stands", () => {
  const stripe = job(1, "Software Engineer", "Stripe");
  const sure = job(2, "Software Engineer", "Sure");
  const folder = ["Stripe", "Sure", "Now", "Away", "Just", "One"];
  const left = (words: string, passed: StoredJob[]): number | undefined => passedNotNamed(words, passed, passed, folder)?.id;
  for (const words of ["Submit the Sure application", "Submit the Now application", "Submit the Just application", "Submit it to Away", "Submit the application at Sure"]) {
    assert.equal(left(words, [stripe]), 1, words);
  }
  assert.equal(left("Submit the Sure application", [sure]), undefined);
  for (const words of ["Sure, submit it", "Submit it now", "Submit this one", "Just submit it", "Submit the one application", "Submit the Stripe application now"]) {
    assert.equal(left(words, [stripe]), undefined, words);
  }
});
