import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { ToolContext } from "../server/tools/tool.ts";
import { approveProfileImport, importProfile } from "../server/tools/setup.ts";
import { parseFacts } from "./facts.ts";
import { ensureHome, homePaths } from "./home.ts";
import { Store } from "./store.ts";

/**
 * The import as the chat app uses it: a resume passed as text, the way a file the user attached in the chat reaches
 * Tukole, then approved. What Tukole could not read for sure is shown before the user says yes.
 */

const CORPUS = path.join(import.meta.dirname, "../resume/fixtures/import");
let dir: string;
let store: Store;
let ctx: ToolContext;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-import-"));
  const home = homePaths(path.join(dir, "Tukole"));
  await ensureHome(home);
  store = new Store(home.dbFile);
  // Only what the two tools use: the folder, the database, the lines read this session and the clock.
  ctx = { home, store, importedLines: new Set<string>(), now: () => new Date("2026-12-11T12:00:00Z") } as unknown as ToolContext;
});

after(async () => {
  store?.close();
  await rm(dir, { recursive: true, force: true });
});

test("an import shows what to check before the user approves, and the facts file reads those words as written", async () => {
  const text = await readFile(path.join(CORPUS, "sales-uk-dashes.txt"), "utf8");
  const proposed = await importProfile.run({ text }, ctx);
  assert.equal(proposed["facts_file_changed"], false);
  assert.deepEqual(proposed["to_check"], [
    'Work: Tukole could not tell which part of "Harbor Timber, Wetherby" is the company and which is the place or team, so it kept them together as the company.',
  ]);
  assert.match(String(proposed["next"]), /each line of to_check/);
  // The proposal file says it too, under the heading, where the user edits it.
  const file = await readFile(String(proposed["saved_to"]), "utf8");
  assert.match(file, /## Work: Sales Representative \| Harbor Timber, Wetherby \| 2015 to 2019 \| \n<!-- Check: Tukole could not tell/);

  const applied = await approveProfileImport.run({ proposal_id: proposed["proposal_id"] as number, users_latest_message: "looks good, save it" }, ctx);
  assert.equal(applied["applied"], true);
  // The note is a comment: it is not a fact and not a line to fix. The words stay as the resume wrote them.
  const facts = parseFacts(await readFile(ctx.home.factsFile, "utf8"));
  assert.deepEqual(facts.notes, []);
  assert.ok(!facts.facts.some((f) => f.text.includes("Tukole could not tell")));
  assert.deepEqual(
    facts.master.experience.map((e) => [e.org, e.location]),
    [
      ["Example Building Supplies Ltd", "Leeds"],
      ["Harbor Timber, Wetherby", ""],
    ],
  );
});

test("an import with nothing to check says nothing about checking", async () => {
  const text = await readFile(path.join(CORPUS, "retail-chat.txt"), "utf8");
  const proposed = await importProfile.run({ text }, ctx);
  assert.equal("to_check" in proposed, false);
  assert.doesNotMatch(String(proposed["next"]), /to_check/);
  const preview = proposed["preview"] as { resume: { experience: { org: string; location: string }[] } };
  assert.deepEqual(
    preview.resume.experience.map((e) => [e.org, e.location]),
    [
      ["Example Outfitters", "Phoenix, AZ"],
      ["Desert Example Goods, Inc.", "Mesa, AZ"],
    ],
  );
});

test("a resume copied out of a PDF viewer is imported with each job's bullets, its projects and its certifications", async (t) => {
  // A folder of its own, so the facts file holds only this import.
  const own = await mkdtemp(path.join(tmpdir(), "tukole-import-pdf-"));
  const home = homePaths(path.join(own, "Tukole"));
  await ensureHome(home);
  const ownStore = new Store(home.dbFile);
  t.after(async () => {
    ownStore.close();
    await rm(own, { recursive: true, force: true });
  });
  const ctx = { home, store: ownStore, importedLines: new Set<string>(), now: () => new Date("2026-12-11T12:00:00Z") } as unknown as ToolContext;
  const text = await readFile(path.join(CORPUS, "software-pdf-paste.txt"), "utf8");
  const proposed = await importProfile.run({ text }, ctx);
  assert.deepEqual(proposed["found"], { work: 3, projects: 2, education: 1, skills: 3, other: 1, markedPrivate: 0 });
  // The one heading whose title and company could not be told apart is asked about, not guessed.
  assert.deepEqual(proposed["to_check"], [
    'Work: Tukole could not tell where the job title ends and the company begins in "Software Engineer, Platform Team Sample Data Systems", so it kept them together as the company.',
  ]);
  const applied = await approveProfileImport.run({ proposal_id: proposed["proposal_id"] as number, users_latest_message: "yes, save it" }, ctx);
  assert.equal(applied["applied"], true);
  const { master } = parseFacts(await readFile(ctx.home.factsFile, "utf8"));
  assert.deepEqual(
    master.experience.map((e) => [e.org, e.bullets.length]),
    [
      ["Example Payments LLC", 4],
      ["Northwind Example Labs", 3],
      ["Software Engineer, Platform Team Sample Data Systems", 2],
    ],
  );
  // A bullet that ran over two lines is one line again.
  assert.equal(master.experience[1]!.bullets[0]!.text, "Wrote the event pipeline in TypeScript and Kafka that feeds billing, about 900 events a second, with no lost messages in two Kubernetes clusters.");
  assert.deepEqual(master.projects.map((p) => [p.name, p.bullets.length]), [["ledger-lens", 2], ["queue-pilot", 1]]);
  assert.deepEqual(master.skills.map((s) => s.label), ["Languages", "Cloud and tools", "Practices"]);
  assert.deepEqual(master.additional.map((a) => a.label), ["Certifications"]);
});
