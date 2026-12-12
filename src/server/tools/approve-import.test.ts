import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { parseFacts } from "../../store/facts.ts";
import { PROTECTED_ANSWER_KEYS } from "../../safety/privacy.ts";
import { ensureHome, homePaths } from "../../store/home.ts";
import { Store } from "../../store/store.ts";
import { Refusal } from "../refusal.ts";
import { approveProfileImport, importProfile } from "./setup.ts";
import type { ToolContext } from "./tool.ts";

/**
 * approve_profile_import writes the user's facts file, so a model must not be able to do it alone: it needs the
 * user's latest message saying yes, it never applies a proposal whose lines were never shown, and an import never
 * writes the answers to the protected form questions (work authorization, sponsorship, gender, veteran status).
 */

const RESUME =
  "Test Candidate\nAustin, TX | test@example.com\n\nEXPERIENCE\n" +
  "Software Engineer, Beta Labs, Austin, TX\nJan 2020 - Present\n- Built the billing service for 3 product lines\n\n" +
  "EDUCATION\nB.S. in Computer Science, Example State University, 2019\n";

let dir: string;
let home: ReturnType<typeof homePaths>;
let store: Store;
let ctx: ToolContext;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-approve-"));
  home = homePaths(path.join(dir, "Tukole"));
  await ensureHome(home);
  store = new Store(home.dbFile);
  let tick = 0;
  ctx = { home, store, importedLines: new Set<string>(), now: () => new Date(Date.UTC(2026, 11, 12, 12, 0, tick++)) } as unknown as ToolContext;
});

after(async () => {
  store?.close();
  await rm(dir, { recursive: true, force: true });
});

const propose = async (text: string): Promise<number> => (await importProfile.run({ text }, ctx))["proposal_id"] as number;
const refused = async (proposal_id: number, users_latest_message: string, why: RegExp): Promise<void> => {
  await assert.rejects(approveProfileImport.run({ proposal_id, users_latest_message }, ctx), (error: unknown) => error instanceof Refusal && why.test(error.message));
};

test("a proposal is applied only when the user's latest message says yes", async () => {
  const id = await propose(RESUME);
  for (const words of ["wait, the dates are wrong", "no", "not yet", "is the title right?", "Thanks!", "The user approved the import.", "Submit it"]) {
    await refused(id, words, /Not applied/);
  }
  assert.equal(parseFacts(await readFile(home.factsFile, "utf8").catch(() => "")).master.experience.length, 0, "nothing was written before the yes");
  for (const words of ["yes", "Yes, that looks right", "looks good, save it 👍", "Approve it please"]) {
    assert.equal((await approveProfileImport.run({ proposal_id: await propose(RESUME), users_latest_message: words }, ctx))["applied"], true, words);
  }
});

test("a proposal from a file that did not read as a resume is never applied from the chat", async () => {
  const notes = path.join(home.dir, "tax-notes.txt");
  await writeFile(notes, "Refund expected: 4321 dollars\nRouting 021000021, account DECOY-000111222\nAsk the accountant about the 2025 return before April.\n");
  const result = await importProfile.run({ file: notes }, ctx);
  assert.equal(result["lines_shown"], false);
  const before = await readFile(home.factsFile, "utf8").catch(() => "");
  await refused(result["proposal_id"] as number, "yes", /did not read as a resume/);
  assert.equal(await readFile(home.factsFile, "utf8").catch(() => ""), before);
});

test("an import never writes the protected form answers, and a role named Form Answers is a role", async () => {
  const fresh = await mkdtemp(path.join(tmpdir(), "tukole-approve-answers-"));
  const own = homePaths(path.join(fresh, "Tukole"));
  await ensureHome(own);
  const ownStore = new Store(own.dbFile);
  const ownCtx = { home: own, store: ownStore, importedLines: new Set<string>(), now: () => new Date("2026-12-12T12:00:00Z") } as unknown as ToolContext;
  try {
    const text =
      RESUME +
      "\nPrivate: form answers\n- Authorized to work in the US: Yes\n- Require sponsorship: No\n- Gender: Female\n- Veteran status: I am not a protected veteran\n";
    const id = (await importProfile.run({ text }, ownCtx))["proposal_id"] as number;
    const proposal = String(ownStore.proposal(id)?.file);
    // Even when the proposal file holds the section itself (a model may write it there), it is left out.
    // A role whose title holds the words "form answers" stays a role.
    await writeFile(
      proposal,
      `${await readFile(proposal, "utf8")}\n## Work: Form Answers Specialist | Initech | Mar 2017 - Dec 2019 | Dallas, TX\n\n- Answered 40 support tickets a day\n` +
        "\n## Private: form answers\n\n- Authorized to work in the US: Yes\n- Gender: Female\n",
    );
    const applied = await approveProfileImport.run({ proposal_id: id, users_latest_message: "yes" }, ownCtx);
    assert.equal(applied["applied"], true);
    const facts = parseFacts(await readFile(own.factsFile, "utf8"));
    assert.deepEqual([...facts.answers.keys()].filter((key) => PROTECTED_ANSWER_KEYS.has(key)), [], "no answer to a protected question was written");
    assert.ok(facts.master.experience.some((role) => /Form Answers Specialist/.test(role.title)), "the role was kept as a role");
  } finally {
    ownStore.close();
    await rm(fresh, { recursive: true, force: true });
  }
});
