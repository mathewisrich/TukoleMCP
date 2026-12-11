import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createServer } from "../server/server.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS } from "../testing/fixtures.ts";
import { homePaths } from "./home.ts";
import { checkImportFile, MAX_PDF_BYTES, MAX_TEXT_BYTES, type ImportPlaces } from "./import-file.ts";

/** A made-up home folder, with the usual folders, a Tukole folder kept elsewhere, and places a resume never is. */
let root: string;
let home: string;
let places: ImportPlaces;

const put = async (file: string, text = "Test Candidate\nSenior Engineer, Acme Pay"): Promise<string> => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
};

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "tukole-import-"));
  home = path.join(root, "home");
  places = { homeDir: home, tukoleDir: path.join(root, "TukoleHome") };
  for (const dir of ["Documents", "Desktop", "Downloads"]) await mkdir(path.join(home, dir), { recursive: true });
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("a resume in the Tukole folder, Documents, Desktop or Downloads is read", async () => {
  for (const file of [
    await put(path.join(home, "Documents", "resume.pdf"), "%PDF-1.4 made up"),
    await put(path.join(home, "Desktop", "cv", "resume.md")),
    await put(path.join(home, "Downloads", "Test Candidate resume.txt")),
    await put(path.join(places.tukoleDir, "resumes", "resume.md")),
  ]) {
    const check = checkImportFile(file, places);
    assert.equal(check.ok, true, `${file}: ${check.ok ? "" : check.why}`);
  }
  const short = checkImportFile("~/Documents/resume.pdf", places);
  assert.deepEqual(short.ok && short.kind, "pdf");
});

test("hidden files, ~/.ssh, ~/.aws, ~/.config and ~/Library are refused, even when the user names them", async () => {
  for (const file of [
    await put(path.join(home, ".ssh", "notes.txt")),
    await put(path.join(home, ".aws", "resume.md")),
    await put(path.join(home, ".config", "app", "readme.md")),
    await put(path.join(home, "Documents", ".hidden", "resume.pdf")),
    await put(path.join(home, "Documents", ".resume.txt")),
    await put(path.join(home, "Library", "Keychains", "resume.txt")),
    await put(path.join(home, "AppData", "Roaming", "resume.txt")),
  ]) {
    const check = checkImportFile(file, places, `please import ${file}`);
    assert.equal(check.ok, false, file);
    assert.match(check.ok ? "" : check.why, /was not read: it is (a hidden file|in ~\/Library|in AppData)/, file);
  }
});

test("a folder named in other letters is judged as the folder the disk opens: ~/LIBRARY is ~/Library on a Mac", async () => {
  await put(path.join(home, "Library", "Messages", "note.txt"));
  const shouted = path.join(home, "LIBRARY", "Messages", "note.txt");
  // Where names are told apart by case there is no such file; either way it is not read.
  const check = checkImportFile(shouted, places, `please import ${shouted}`);
  assert.equal(check.ok, false, shouted);
  assert.match(check.ok ? "" : check.why, /in ~\/Library|There is no file/);
});

test("the user's facts file, and Tukole's drafts and copies of it, are never read: they hold the user's private lines", async () => {
  const facts = await put(homePaths(places.tukoleDir).factsFile, SAMPLE_FACTS);
  const before = await put(path.join(homePaths(places.tukoleDir).proposalsDir, "facts-before-2026-12-11.md"), SAMPLE_FACTS);
  const link = path.join(home, "Desktop", "my facts.md");
  await symlink(facts, link);
  for (const file of [facts, before, link]) {
    const check = checkImportFile(file, places, `please import ${file}`);
    assert.equal(check.ok, false, file);
    assert.match(check.ok ? "" : check.why, /the user's facts file, or Tukole's copy of it/, file);
  }
});

test("a link is judged by where it leads", async () => {
  const key = await put(path.join(home, ".ssh", "id.txt"), "made-up key");
  const link = path.join(home, "Desktop", "resume.txt");
  await symlink(key, link);
  const check = checkImportFile(link, places, "import resume.txt from my Desktop");
  assert.equal(check.ok, false);
  assert.match(check.ok ? "" : check.why, /hidden/);
});

test("a file elsewhere is read only when the user's own words name it", async () => {
  const file = await put(path.join(home, "Projects", "Test Candidate CV.md"));
  const unnamed = checkImportFile(file, places);
  assert.equal(unnamed.ok, false);
  assert.match(unnamed.ok ? "" : unnamed.why, /outside the user's Tukole folder, Documents, Desktop and Downloads, and the user's own words do not name it/);
  assert.equal(checkImportFile(file, places, "my resume is not on this list").ok, false);
  assert.equal(checkImportFile(file, places, "Use Test Candidate CV.md from my Projects folder").ok, true);
  assert.equal(checkImportFile(file, places, `import ${file}`).ok, true);
  // iCloud Drive, under ~/Library, is the user's own documents when they name the file.
  const cloud = await put(path.join(home, "Library", "Mobile Documents", "com~apple~CloudDocs", "resume.pdf"), "%PDF-1.4");
  assert.equal(checkImportFile(cloud, places).ok, false);
  assert.equal(checkImportFile(cloud, places, "it's resume.pdf in iCloud Drive").ok, true);
});

test("only a resume's kind of file, of a resume's size, whose name does not say it holds secrets", async () => {
  for (const [name, why] of [
    ["id_rsa", /only from a \.pdf, \.md or \.txt file/],
    ["resume.docx", /only from a \.pdf, \.md or \.txt file/],
    ["passwords.txt", /holds passwords or keys/],
    ["API keys.md", /holds passwords or keys/],
    ["recovery-codes.txt", /holds passwords or keys/],
  ] as const) {
    const file = await put(path.join(home, "Documents", name));
    const check = checkImportFile(file, places, `import ${name}`);
    assert.equal(check.ok, false, name);
    assert.match(check.ok ? "" : check.why, why, name);
  }
  const big = await put(path.join(home, "Documents", "long.txt"));
  await truncate(big, MAX_TEXT_BYTES + 1);
  assert.match((checkImportFile(big, places) as { why: string }).why, /up to 1 MB/);
  const bigPdf = await put(path.join(home, "Documents", "scan.pdf"), "%PDF-1.4");
  await truncate(bigPdf, MAX_PDF_BYTES + 1);
  assert.match((checkImportFile(bigPdf, places) as { why: string }).why, /up to 15 MB/);
  await mkdir(path.join(home, "Documents", "folder.pdf"));
  assert.match((checkImportFile(path.join(home, "Documents", "folder.pdf"), places) as { why: string }).why, /is not a file/);
  assert.match((checkImportFile(path.join(home, "Documents", "missing.pdf"), places) as { why: string }).why, /There is no file/);
});

test("import_profile reads a file only as the check allows, and says what it refused", async () => {
  const made = await createServer({ home: homePaths(places.tukoleDir), env: {} });
  const client = await connectClient(made, "import-test");
  const resume = "Test Candidate\ntest@example.com\n\nEXPERIENCE\nSenior Engineer, Acme Pay, Jan 2023 - Present, Remote\n- Built a retry service in Go.";
  const call = async (args: Record<string, unknown>): Promise<{ ok: boolean; text: string }> => {
    const result = await client.callTool({ name: "import_profile", arguments: args });
    return { ok: result.isError !== true, text: (result.content as { text: string }[]).map((c) => c.text).join("\n") };
  };
  try {
    const own = await put(path.join(places.tukoleDir, "resume.md"), resume);
    assert.equal((await call({ file: own })).ok, true);
    // This test's folders are not the real Documents, Desktop or Downloads: a file there is elsewhere.
    const elsewhere = await put(path.join(root, "elsewhere", "Test Candidate resume.md"), resume);
    const refused = await call({ file: elsewhere });
    assert.equal(refused.ok, false);
    assert.match(refused.text, /was not read: it is outside the user's Tukole folder, Documents, Desktop and Downloads/);
    assert.doesNotMatch(refused.text, /Acme Pay/);
    assert.equal((await call({ file: elsewhere, users_message: "Import Test Candidate resume.md please" })).ok, true);
    const hiddenOne = await put(path.join(root, "elsewhere", ".config", "resume.md"), resume);
    const hiddenTry = await call({ file: hiddenOne, users_message: `import ${hiddenOne}` });
    assert.equal(hiddenTry.ok, false);
    assert.match(hiddenTry.text, /hidden/);
    assert.doesNotMatch(hiddenTry.text, /Acme Pay/);
    // The facts file itself: its private lines never reach the chat.
    await writeFile(homePaths(places.tukoleDir).factsFile, SAMPLE_FACTS);
    const factsTry = await call({ file: homePaths(places.tukoleDir).factsFile });
    assert.equal(factsTry.ok, false);
    assert.doesNotMatch(factsTry.text, /SENTINEL/);
  } finally {
    await client.close();
    await made.close();
  }
});
