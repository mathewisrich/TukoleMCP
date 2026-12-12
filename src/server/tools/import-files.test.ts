import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { parseFacts } from "../../store/facts.ts";
import { ensureHome, homePaths } from "../../store/home.ts";
import { Store } from "../../store/store.ts";
import { Refusal } from "../refusal.ts";
import { approveProfileImport, importProfile } from "./setup.ts";
import { claimFile } from "./shared.ts";
import type { ToolContext } from "./tool.ts";

/**
 * import_profile and approve_profile_import with the files a person has. Proposal files are named from the time to
 * the second, and a chat app can call import_profile twice in one second (the pasted text and the file, side by
 * side): each proposal must keep its own file, so approving one applies only its words, never the other's. A PDF
 * that cannot be opened is said plainly, with what to do instead.
 */

const resume = (town: string): string =>
  "Test Candidate\nChicago, IL | test@example.com | 555-555-0100\n\nEXPERIENCE\n" +
  `Financial Analyst, Midwest Grain Cooperative, ${town}, IL\nJune 2011 - February 2017\n- Prepared month-end reports for 3 business units\n\n` +
  "EDUCATION\nB.S. in Accounting, Illinois State University, 2008\n";

let dir: string;
let store: Store;
let ctx: ToolContext;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-proposals-"));
  const home = homePaths(path.join(dir, "Tukole"));
  await ensureHome(home);
  store = new Store(home.dbFile);
  // One fixed moment, so every call below happens "in the same second".
  ctx = { home, store, importedLines: new Set<string>(), now: () => new Date("2026-12-11T12:00:00Z") } as unknown as ToolContext;
});

after(async () => {
  store?.close();
  await rm(dir, { recursive: true, force: true });
});

test("two imports in the same second each keep their own file, and approving the first applies the first", async () => {
  const [first, second] = await Promise.all([importProfile.run({ text: resume("Peoria") }, ctx), importProfile.run({ text: resume("Morton") }, ctx)]);
  assert.notEqual(first["saved_to"], second["saved_to"]);
  assert.match(await readFile(String(first["saved_to"]), "utf8"), /Peoria, IL/);
  assert.match(await readFile(String(second["saved_to"]), "utf8"), /Morton, IL/);

  await approveProfileImport.run({ proposal_id: first["proposal_id"] as number, users_latest_message: "yes" }, ctx);
  const facts = parseFacts(await readFile(ctx.home.factsFile, "utf8"));
  assert.deepEqual(
    facts.master.experience.map((e) => e.location),
    ["Peoria, IL"],
  );
});

test("a second approval in the same second keeps the first copy of the facts file", async () => {
  const before = await readFile(ctx.home.factsFile, "utf8");
  const third = await importProfile.run({ text: resume("Normal") }, ctx);
  const fourth = await importProfile.run({ text: resume("Bloomington") }, ctx);
  const a = await approveProfileImport.run({ proposal_id: third["proposal_id"] as number, users_latest_message: "yes" }, ctx);
  const b = await approveProfileImport.run({ proposal_id: fourth["proposal_id"] as number, users_latest_message: "yes" }, ctx);
  assert.notEqual(a["copy_of_the_file_before"], b["copy_of_the_file_before"]);
  // The first copy still holds the file as it was before either approval.
  assert.equal(await readFile(String(a["copy_of_the_file_before"]), "utf8"), before);
});

test("claimFile adds -2, -3 to a name that is taken", async () => {
  const at = path.join(dir, "claims");
  await mkdir(at);
  const names = await Promise.all([claimFile(at, "x", "md"), claimFile(at, "x", "md"), claimFile(at, "x", "md")]);
  assert.deepEqual(names.map((n) => path.basename(n)).sort(), ["x-2.md", "x-3.md", "x.md"]);
});

/** A one-page PDF whose trailer says it is locked with a password. */
function lockedPdf(): string {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
    `<< /Filter /Standard /V 1 /R 2 /O <${"ab".repeat(32)}> /U <${"ab".repeat(32)}> /P -4 >>`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  const id = "<0123456789abcdef0123456789abcdef>";
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return `${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 4 0 R /ID [${id} ${id}] >>\nstartxref\n${xref}\n%%EOF\n`;
}

test("a damaged PDF or one locked with a password is said plainly, and the text is asked for instead", async () => {
  const damaged = path.join(ctx.home.dir, "resume-damaged.pdf");
  await writeFile(damaged, "%PDF-1.4\nnot really a PDF, only a few words\n");
  await assert.rejects(importProfile.run({ file: damaged }, ctx), (error: Error) => {
    assert.ok(error instanceof Refusal);
    assert.match(error.message, /could not read resume-damaged\.pdf: the file looks damaged.*Paste the resume's text/);
    return true;
  });
  const locked = path.join(ctx.home.dir, "resume-locked.pdf");
  await writeFile(locked, lockedPdf());
  await assert.rejects(importProfile.run({ file: locked }, ctx), (error: Error) => {
    assert.ok(error instanceof Refusal);
    assert.match(error.message, /resume-locked\.pdf is locked with a password.*Paste the resume's text/);
    return true;
  });
});

test("a line to check can be put right in the chat: the user's words for it, imported again, need no more checking", async () => {
  const text = resume("Peoria").replace("Peoria, IL", "Morton");
  const asked = await importProfile.run({ text }, ctx);
  assert.equal((asked["to_check"] as string[]).length, 1);
  // The chat app has no way to edit the proposal file, so it is told how to apply what the user says.
  assert.match(String(asked["next"]), /call import_profile again with the same text, changing only that line to the words they give you/);
  const corrected = await importProfile.run({ text: text.replace("Cooperative, Morton", "Cooperative, Morton, Illinois") }, ctx);
  assert.equal("to_check" in corrected, false);
  const preview = corrected["preview"] as { resume: { experience: { org: string; location: string }[] } };
  assert.deepEqual(
    preview.resume.experience.map((e) => [e.org, e.location]),
    [["Midwest Grain Cooperative", "Morton, Illinois"]],
  );
});

test("a file that does not read as a resume is saved for the user to open, and none of its lines reach the chat", async () => {
  const note = path.join(ctx.home.dir, "tax-notes.txt");
  await writeFile(note, "Notes for this year\nPaid the quarterly estimate of 4,200 to the county office in March\nAsk about the home office deduction before April\n");
  const hidden = await importProfile.run({ file: note }, ctx);
  assert.equal(hidden["lines_shown"], false);
  assert.equal("preview" in hidden, false);
  assert.doesNotMatch(JSON.stringify(hidden), /quarterly estimate|home office|Notes for this year/);
  // Still saved, so the user can open it and check it themselves.
  assert.match(await readFile(String(hidden["saved_to"]), "utf8"), /quarterly estimate/);

  // A resume file is shown as usual.
  const cv = path.join(ctx.home.dir, "resume.txt");
  await writeFile(cv, resume("Peoria"));
  const shown = await importProfile.run({ file: cv }, ctx);
  assert.equal("lines_shown" in shown, false);
  const preview = shown["preview"] as { resume: { experience: { org: string }[] } };
  assert.deepEqual(preview.resume.experience.map((e) => e.org), ["Midwest Grain Cooperative"]);
});
