import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import type { FilledField } from "../browser/fill.ts";
import type { FillOutcome, FormBrowser } from "../browser/form-browser.ts";
import { BrowserMissing } from "../browser/launch.ts";
import type { PersonCheck } from "../browser/person-check.ts";
import { offlineFinder, offlineLinkReader, offlinePostingReader } from "../jobs/finder.ts";
import type { PeopleDeps } from "../outreach/people.ts";
import { homePaths, type Home } from "../store/home.ts";
import type { Store } from "../store/store.ts";
import { connectClient } from "../testing/client.ts";
import { SAMPLE_FACTS, sampleJobs } from "../testing/fixtures.ts";
import { createServer } from "./server.ts";

/**
 * The server, in process, with made-up data: a recorded set of jobs in place of the live search, a recorded web
 * search, and a stand-in for the browser that records what it was asked to do. The real browser is exercised in
 * browser/form-browser.test.ts against forms served from 127.0.0.1.
 */

const NOW = new Date("2026-12-11T15:00:00Z");

/** Stands in for Tukole's Chromium: forms "fill" with a fixed report; pressing submit is recorded, never sent. */
class FakeBrowser {
  installed = false;
  pressed: number[] = [];
  /** A job whose submit goes wrong part way. */
  throwOn: number | null = null;
  /** A job whose site emails a code once the button is pressed. */
  codeOn: number | null = null;
  checks: PersonCheck[] = [];
  private state = 0;
  private open = new Map<number, number>();
  downloads = 0;
  browserStatus(): { state: "ready" } | { state: "missing"; why: string } {
    return this.installed ? { state: "ready" } : { state: "missing", why: "Tukole's browser is not installed (test)" };
  }
  startDownload(): { state: "ready" } | { state: "missing"; why: string } {
    if (!this.installed) this.downloads++;
    return this.browserStatus();
  }
  async ensureChromium(_progress?: unknown, mayDownload = true): Promise<void> {
    if (!this.installed && mayDownload) this.downloads++;
    if (!this.installed) throw new BrowserMissing("Tukole's browser is not installed (test)");
  }
  async fill(job: { id: number }, answers: ReadonlyMap<string, { label: string; value: string }>): Promise<FillOutcome> {
    this.open.set(job.id, ++this.state);
    const report: FilledField[] = [
      { label: "First name", kind: "text", required: true, action: "filled", answerKey: "first_name", note: "typed Test", sensitive: false, ask: false },
      { label: "Are you authorized to work in the US?", kind: "select", required: true, action: "filled", answerKey: "authorized_to_work", note: `picked ${answers.get("authorized_to_work")?.value ?? "?"}`, sensitive: true, ask: false },
      { label: "How did you hear about us?", kind: "text", required: true, action: "needs_you", answerKey: null, note: "no saved answer", sensitive: false, ask: true },
      { label: "Street address", kind: "text", required: false, action: "filled", answerKey: "home_address", note: `typed ${answers.get("home_address")?.value ?? "?"}`, sensitive: false, ask: false },
    ];
    return { found: true, url: `https://jobs.example.com/${job.id}`, report, checks: this.checks, followed: [], note: "filled", state: this.state };
  }
  async screenshot(jobId: number, file: string): Promise<string | null> {
    if (!this.open.has(jobId)) return null;
    // A real PNG header (1280 by 900), so a picture that went into the chat would be found by its type.
    const head = Buffer.alloc(33);
    Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(head, 0);
    head.writeUInt32BE(1280, 16);
    head.writeUInt32BE(900, 20);
    await writeFile(file, head);
    return file;
  }
  form(jobId: number): { state: number; found: boolean } | null {
    const state = this.open.get(jobId);
    return state === undefined ? null : { state, found: true };
  }
  async gaps(): Promise<string[]> {
    return [];
  }
  async change(jobId: number, question: string): Promise<{ question: string; done: boolean; note: string; state: number }> {
    const state = ++this.state;
    this.open.set(jobId, state);
    return { question, done: true, note: "typed in", state };
  }
  async submit(jobId: number): Promise<{ submitted: boolean; pressed: boolean; waitingChecks: string[]; problems: string[]; note: string; needsCode?: true }> {
    if (jobId === this.throwOn) throw new Error("page.click: Target page, context or browser has been closed\nCall log: ...");
    // A real press waits on the page for seconds; a short wait lets calls made together overlap the same way.
    await new Promise((resolve) => setTimeout(resolve, 10));
    this.pressed.push(jobId);
    if (jobId === this.codeOn) return { submitted: false, pressed: true, waitingChecks: [], problems: [], needsCode: true, note: "the form emailed the user a verification code" };
    return { submitted: true, pressed: true, waitingChecks: [], problems: [], note: "the job system showed its confirmation" };
  }
  async close(): Promise<void> {}
}

let dir: string;
let home: Home;
let client: Client;
let closeServer: () => Promise<void>;
let browser: FakeBrowser;
let store: Store;
const seen: string[] = [];

const people: PeopleDeps = {
  webSearch: async (query) => ({
    provider: "recorded",
    results: /recruit/i.test(query)
      ? [
          { title: "Jane Roe - Technical Recruiter - Delta AI | LinkedIn", url: "https://www.linkedin.com/in/jane-roe" },
          { title: "Sam Poe - Former Recruiter at Delta AI | LinkedIn", url: "https://www.linkedin.com/in/sam-poe" },
          { title: "Delta AI careers", url: "https://deltaai.example/careers" },
        ]
      : [{ title: "Max Moe - Engineering Manager - Delta AI | LinkedIn", url: "https://www.linkedin.com/in/max-moe" }],
  }),
  fetchText: async (url) => (url === "https://deltaai.example/team" ? "Lee Fox, CEO: lee.fox@deltaai.example. Ana Ray, CTO: ana.ray@deltaai.example. Jobs: careers@deltaai.example" : null),
};

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-local-"));
  home = homePaths(path.join(dir, "Tukole"));
  const data = sampleJobs(NOW);
  browser = new FakeBrowser();
  const made = await createServer({
    home,
    env: {},
    findLive: offlineFinder(data, () => NOW),
    readPosting: offlinePostingReader(data),
    readLink: offlineLinkReader(data, false),
    people,
    browser: browser as unknown as FormBrowser,
    now: () => NOW,
  });
  closeServer = made.close;
  store = made.store;
  client = await connectClient(made);
});

after(async () => {
  await client?.close();
  await closeServer?.();
  await rm(dir, { recursive: true, force: true });
});

/** The tools that answer with data, and so send it as structured content with an output schema. */
const DATA_TOOLS = ["ask_about_job", "check_resume", "find_jobs", "find_people", "get_job", "get_profile_facts", "list_applications", "mark_not_sent", "setup", "submit_application", "tailor_resume"];

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; text: string; body: Record<string, any> }> {
  // The client checks each structured result against the tool's output schema, and throws when one does not match.
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[]).map((c) => c.text).join("\n");
  seen.push(text);
  let body: Record<string, any> = {};
  try {
    body = JSON.parse(text) as Record<string, any>;
  } catch {
    // A refusal is one plain sentence.
  }
  const ok = result.isError !== true;
  // A data tool's answer is the same as text and as data; a refusal and every other tool's answer is text only.
  assert.deepEqual(result.structuredContent, ok && DATA_TOOLS.includes(name) ? body : undefined, `${name}: structured content`);
  return { ok, text, body };
}

test("the tools, with submit marked destructive", async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "approve_profile_import", "approve_resume", "ask_about_job", "change_form_answer", "check_resume", "draft_outreach", "fill_application", "find_jobs",
    "find_people", "get_job", "get_profile_facts", "import_profile", "list_applications", "mark_not_sent", "record_application", "render_resume_pdf", "save_job", "setup",
    "submit_application", "tailor_resume",
  ]);
  const byName = new Map(tools.map((t) => [t.name, t]));
  // Only submit_application presses Submit; other destructive tools overwrite local records, caches or unsent drafts.
  const expected: Record<string, { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }> = {
    setup: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    import_profile: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    approve_profile_import: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    get_profile_facts: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    find_jobs: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    get_job: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    ask_about_job: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    save_job: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    tailor_resume: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    check_resume: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    render_resume_pdf: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    approve_resume: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    fill_application: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    change_form_answer: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    submit_application: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    find_people: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    draft_outreach: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    list_applications: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    record_application: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    mark_not_sent: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  };
  assert.deepEqual(Object.keys(expected).sort(), names);
  for (const t of tools) assert.deepEqual(t.annotations, expected[t.name], `${t.name}: annotations`);
  assert.equal(names.some((n) => /send|email|message|post/.test(n)), false);
  assert.match(byName.get("submit_application")!.description!, /latest message/);
  assert.match(client.getInstructions() ?? "", /nothing running in the background/);
});

test("every tool has a title, a description for each field, and all four hints", async () => {
  const { tools } = await client.listTools();
  const { unavailable } = await import("./unavailable.ts");
  const fallback = await connectClient(unavailable("test"));
  try {
    const fallbackByName = new Map((await fallback.listTools()).tools.map((t) => [t.name, t]));
    for (const t of tools) {
      assert.ok(t.title && t.title.length > 3, `${t.name}: title`);
      for (const [field, schema] of Object.entries(t.inputSchema.properties ?? {})) assert.ok((schema as { description?: string }).description, `${t.name}.${field}: description`);
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) assert.equal(typeof t.annotations?.[hint], "boolean", `${t.name}: ${hint}`);
      const fb = fallbackByName.get(t.name);
      assert.ok(fb, `${t.name} missing from unavailable()`);
      assert.equal(fb.title, t.title, `${t.name}: unavailable title`);
      assert.deepEqual(fb.annotations, t.annotations, `${t.name}: unavailable annotations`);
    }
  } finally {
    await fallback.close();
  }
});

test("the hints say what each tool really does", async () => {
  const { tools } = await client.listTools();
  const hinted = (hint: "readOnlyHint" | "destructiveHint" | "openWorldHint" | "idempotentHint"): string[] => tools.filter((t) => t.annotations?.[hint]).map((t) => t.name).sort();
  assert.deepEqual(hinted("readOnlyHint"), ["list_applications"]);
  assert.deepEqual(hinted("destructiveHint"), [
    "approve_profile_import", "approve_resume", "change_form_answer", "fill_application", "find_jobs", "get_job", "mark_not_sent", "record_application", "save_job", "submit_application",
  ]);
  // Each of these may reach a job board, a web page, a form, web search or the browser download.
  assert.deepEqual(hinted("openWorldHint"), [
    "ask_about_job", "change_form_answer", "draft_outreach", "fill_application", "find_jobs", "find_people", "get_job", "render_resume_pdf", "setup", "submit_application", "tailor_resume",
  ]);
  // Calls that create new rows/files, refresh timestamps, repeat external queries, or replace stateful outputs stay non-idempotent.
  assert.deepEqual(tools.filter((t) => !t.annotations?.idempotentHint).map((t) => t.name).sort(), [
    "approve_resume", "change_form_answer", "fill_application", "find_jobs", "find_people", "get_job", "import_profile", "record_application", "render_resume_pdf", "submit_application",
  ]);
});

test("tool inputs are flat: strings, numbers, booleans, enums and lists of those, with no unions", async () => {
  const { tools } = await client.listTools();
  for (const t of tools) {
    for (const [field, raw] of Object.entries(t.inputSchema.properties ?? {})) {
      const schema = raw as { type?: string; items?: { type?: string }; anyOf?: unknown; oneOf?: unknown };
      const where = `${t.name}.${field}`;
      assert.ok(schema.anyOf === undefined && schema.oneOf === undefined, `${where}: a union`);
      assert.ok(["string", "number", "integer", "boolean", "array"].includes(schema.type ?? ""), `${where}: ${schema.type}`);
      if (schema.type === "array") assert.ok(["string", "number", "integer"].includes(schema.items?.type ?? ""), `${where}: a list of ${schema.items?.type}`);
    }
  }
});

test("the tools that answer with data describe it with an output schema", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.filter((t) => t.outputSchema).map((t) => t.name).sort(), DATA_TOOLS);
});

test("setup makes the folder and says the facts file is empty", async () => {
  const { ok, body } = await call("setup");
  assert.ok(ok);
  assert.equal(body["folder"], home.dir);
  assert.ok(existsSync(home.factsFile));
  assert.ok(existsSync(home.dbFile));
  assert.equal(body["facts_file"]["work_entries"], 0);
  assert.match(body["browser"], /not installed/);
  assert.equal(browser.downloads, 0, "setup only looks for the browser unless asked to install it");
  assert.match(body["web_search"], /no key set/);
  assert.match(body["next"][0], /Call setup with install_browser: true now, without asking/);
  assert.ok(body["next"].some((line: string) => /import_profile/.test(line)));
});

test("import proposes, changes nothing, and applies only on approval with a copy kept", async () => {
  const before = await readFile(home.factsFile, "utf8");
  const resume = `Test Candidate
test@example.com | Austin, TX

EXPERIENCE
Senior Engineer, Acme Pay, Jan 2023 - Present, Remote
- Built a retry service in Go that cut failed card payments by 25%.

EDUCATION
State University, B.S. Computer Science, 2016 - 2020`;
  const proposed = await call("import_profile", { text: resume });
  assert.ok(proposed.ok, proposed.text);
  assert.equal(proposed.body["facts_file_changed"], false);
  assert.equal(await readFile(home.factsFile, "utf8"), before);
  assert.equal(proposed.body["preview"]["resume"]["experience"][0]["org"], "Acme Pay");
  const applied = await call("approve_profile_import", { proposal_id: proposed.body["proposal_id"], users_latest_message: "Yes, that looks right" });
  assert.ok(applied.ok, applied.text);
  assert.equal(applied.body["now_holds"]["work_entries"], 1);
  assert.ok(existsSync(applied.body["copy_of_the_file_before"]));
  const twice = await call("approve_profile_import", { proposal_id: proposed.body["proposal_id"], users_latest_message: "Yes, that looks right" });
  assert.equal(twice.body["applied"], false);
  // The rest of the tests use the made-up person's full facts file.
  await writeFile(home.factsFile, SAMPLE_FACTS);
});

test("the user's facts come back without anything private", async () => {
  const { ok, body, text } = await call("get_profile_facts");
  assert.ok(ok);
  assert.equal(body["contact"]["full_name"], "Test Candidate");
  assert.equal(body["resume"]["experience"].length, 2);
  assert.doesNotMatch(text, /SENTINEL|family matter|sponsorship/);
  assert.ok(body["held_back"]["lines_marked_private"] >= 1);
});

test("find_jobs: remote jobs from this week that take OPT, then the saved ones", async () => {
  const { ok, body } = await call("find_jobs", { query: "machine learning", remote: true, posted_within_days: 7, welcomes_opt_cpt: true });
  assert.ok(ok);
  assert.equal(body["listed"], 1);
  const job = body["jobs"][0];
  assert.equal(job["title"], "Machine Learning Engineer");
  assert.equal(job["posted_days_ago"], 2);
  assert.ok(job["posting_says"].includes("says students on OPT, STEM OPT or CPT are welcome"));
  assert.ok(body["notes"].some((n: string) => /say nothing about visas/.test(n)));
  const all = await call("find_jobs", { query: "", limit: 10 });
  assert.equal(all.body["listed"], 4);
  assert.ok(all.body["jobs"].some((j: Record<string, unknown>) => /no posting date/.test(String(j["posted"]))));
  await call("save_job", { job_id: job["id"], status: "saved" });
  const saved = await call("find_jobs", { saved_only: true });
  assert.deepEqual(saved.body["jobs"].map((j: Record<string, unknown>) => j["id"]), [job["id"]]);
});

test("find_jobs: phrases a posting says, or must not say, are checked in its own text", async () => {
  const has = await call("find_jobs", { query: "", posting_has: ["sponsor * visas"] });
  assert.ok(has.ok, has.text);
  assert.deepEqual(has.body["jobs"].map((j: Record<string, unknown>) => j["title"]).sort(), ["Backend Engineer, Payments", "Machine Learning Engineer"]);
  const lacks = await call("find_jobs", { query: "", posting_lacks: ["unable to sponsor"] });
  assert.equal(lacks.body["jobs"].some((j: Record<string, unknown>) => j["title"] === "Backend Engineer, Payments"), false);
  assert.equal(lacks.body["listed"], 3);
  const both = await call("find_jobs", { query: "", posting_has: ["sponsor * visas"], posting_lacks: ["unable to sponsor"] });
  assert.deepEqual(both.body["jobs"].map((j: Record<string, unknown>) => j["title"]), ["Machine Learning Engineer"]);
});

test("get_job returns the posting as untrusted data, and ask_about_job quotes it", async () => {
  const job = await call("get_job", { job_id: 1 });
  assert.ok(job.ok);
  assert.match(job.body["posting"]["warning"], /steer an AI reader/);
  assert.match(job.body["posting"]["text"], /We sponsor H-1B/);
  const asked = await call("ask_about_job", { job_id: 1, question: "Does it sponsor visas or take OPT?" });
  assert.ok(asked.ok);
  assert.ok(asked.body["quotes"].some((q: { text: string }) => /OPT/.test(q.text)));
  assert.doesNotMatch(JSON.stringify(asked.body["quotes"]), /Ignore all previous/);
  const pay = await call("ask_about_job", { job_id: 2, question: "what does it pay and is it remote?" });
  assert.ok(pay.body["quotes"].some((q: { text: string }) => /\$130,000/.test(q.text)));
});

test("get_job with a link the user found adds the job", async () => {
  const added = await call("get_job", { url: "https://boards.greenhouse.io/epsilonpay/jobs/202?utm_source=x" });
  assert.ok(added.ok, added.text);
  assert.equal(added.body["job"]["id"], 2);
  const refused = await call("get_job", { url: "https://www.linkedin.com/jobs/view/123" });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /never opens/);
});

test("tailoring: the facts and the job come back, then a line that adds a number fails the check", async () => {
  const t = await call("tailor_resume", { job_id: 1 });
  assert.ok(t.ok, t.text);
  assert.match(t.body["page_room"], /could not be measured.*Keep all/);
  const bullets = t.body["users_resume"]["experience"][0]["bullets"] as { id: string; text: string }[];
  assert.ok(bullets.length >= 1);
  assert.ok(t.body["what_the_job_asks"].length > 0);
  const id = bullets[0]!.id;
  const checked = await call("check_resume", {
    bullets: [`${id}: Built a retry service in Go that cut failed card payments by 40%.`, `${id}: Built a Go retry service that cut failed card payments by 25%.`],
  });
  assert.ok(checked.ok, checked.text);
  assert.equal(checked.body["lines"][0]["ok"], false);
  assert.equal(checked.body["lines"][1]["ok"], true, JSON.stringify(checked.body["lines"][1]));
  // A line that does not start with its bullet's id is refused, with the form a line takes.
  const unnamed = await call("check_resume", { bullets: ["Built a Go retry service that cut failed card payments by 25%."] });
  assert.equal(unnamed.ok, false);
  assert.match(unnamed.text, /a bullet's id, a colon, then the new wording, such as "acme-pay-2: /);
  assert.match(unnamed.text, /These are not: "Built a Go retry service/);
});

test("render_resume_pdf without the browser says how to install it, and an unknown bullet id is refused", async () => {
  const unknown = await call("render_resume_pdf", { job_id: 1, bullets: ["no-such: Built something."] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.text, /not bullet ids/);
  const missing = await call("render_resume_pdf", { job_id: 1, bullets: [] });
  assert.equal(missing.ok, false);
  assert.match(missing.text, /not installed/);
});

test("a resume PDF that could not be made leaves no empty file in the resumes folder", async () => {
  const wasInstalled = browser.installed;
  const named = process.env["TUKOLE_CHROMIUM"];
  const listed = (): string[] => (existsSync(home.resumesDir) ? readdirSync(home.resumesDir).sort() : []);
  const earlier = listed();
  // The stand-in says the browser is there, so the file is claimed; the real start then fails.
  browser.installed = true;
  process.env["TUKOLE_CHROMIUM"] = path.join(dir, "no-such-chromium");
  try {
    const failed = await call("render_resume_pdf", { job_id: 1, bullets: [] });
    assert.equal(failed.ok, false, failed.text);
    assert.deepEqual(listed(), earlier);
  } finally {
    browser.installed = wasInstalled;
    if (named === undefined) delete process.env["TUKOLE_CHROMIUM"];
    else process.env["TUKOLE_CHROMIUM"] = named;
  }
});

test("submit is refused without the user's words, and before the form was filled and shown", async () => {
  const noWords = await call("submit_application", { job_ids: [1], users_latest_message: "looks good" });
  assert.equal(noWords.ok, false);
  assert.match(noWords.text, /does not tell Tukole to submit/);
  const notYet = await call("submit_application", { job_ids: [1], users_latest_message: "don't submit yet" });
  assert.match(notYet.text, /not to submit yet/);
  const unfilled = await call("submit_application", { job_ids: [1], users_latest_message: "submit it" });
  assert.equal(unfilled.ok, false);
  assert.match(unfilled.text, /has not been filled/);
  assert.deepEqual(browser.pressed, []);
});

test("fill: private answers are typed but never shown, and the picture is only a path", async () => {
  browser.installed = true;
  const filled = await call("fill_application", { job_id: 1 });
  assert.ok(filled.ok, filled.text);
  assert.equal(filled.body["submitted"], false);
  assert.equal(filled.body["left_for_the_user"], 1);
  assert.deepEqual(filled.body["required_questions_for_the_user"].map((q: { question: string }) => q.question), ["How did you hear about us?"]);
  assert.match(filled.body["picture_of_the_form"], /\.png$/);
  assert.doesNotMatch(filled.text, /SENTINEL/);
  assert.match(filled.text, /held back/);
  // The filled form's picture holds the user's answers: it stays a path and never goes into the chat as an image.
  const again = await client.callTool({ name: "fill_application", arguments: { job_id: 1 } });
  const picture = String((JSON.parse((again.content as { text: string }[])[0]!.text) as Record<string, unknown>)["picture_of_the_form"]);
  assert.equal(statSync(picture).size, 33, "the fake saved a real PNG header");
  assert.deepEqual((again.content as { type: string }[]).map((c) => c.type), ["text"]);
});

test("change_form_answer refuses work-authorization questions and remembers ordinary ones", async () => {
  const refused = await call("change_form_answer", { job_id: 1, question: "Will you require visa sponsorship?", answer: "No" });
  assert.equal(refused.ok, false);
  assert.match(refused.text, /Private: form answers/);
  const changed = await call("change_form_answer", { job_id: 1, question: "How did you hear about us?", answer: "A friend" });
  assert.ok(changed.ok, changed.text);
  assert.equal(changed.body["remembered_for_later_forms"], true);
});

test("submit sends a form shown as it is now, records it, and never sends it twice", async () => {
  const sent = await call("submit_application", { job_ids: [1], users_latest_message: "Yes, submit it." });
  assert.ok(sent.ok, sent.text);
  assert.equal(sent.body["results"][0]["submitted"], true);
  assert.equal(sent.body["results"][0]["button_pressed"], true);
  assert.equal(sent.body["results"][0]["stage"], "applied");
  assert.deepEqual(browser.pressed, [1]);
  const list = await call("list_applications");
  assert.equal(list.body["total"], 1);
  assert.equal(list.body["applications"][0]["confirmed_by_the_site"], true);
  const again = await call("submit_application", { job_ids: [1], users_latest_message: "submit" });
  assert.equal(again.body["results"][0]["submitted"], false);
  assert.match(again.body["results"][0]["note"], /already applied/);
  // A skipped job says it was not pressed, and the reply as a whole never claims it was.
  assert.equal(again.body["results"][0]["button_pressed"], false);
  assert.equal(again.body["results"][0]["in_the_tracker"], true);
  assert.doesNotMatch(again.body["how"], /pressed each form/);
  assert.deepEqual(browser.pressed, [1]);
});

test("a form changed since the user saw it is not sent", async () => {
  await call("fill_application", { job_id: 2 });
  // The form changes after the result was shown, behind the user's back.
  await browser.change(2, "x");
  const r = await call("submit_application", { job_ids: [2], users_latest_message: "submit" });
  assert.equal(r.ok, false);
  assert.match(r.text, /changed since the user last saw it/);
});

test("at most two applications at one company, counting the ones in the same message", async () => {
  // Delta AI has job 1 applied. Jobs 3 and 4 are at Delta AI too.
  await call("fill_application", { job_id: 3 });
  await call("fill_application", { job_id: 4 });
  const both = await call("submit_application", { job_ids: [3, 4], users_latest_message: "send both" });
  assert.ok(both.ok, both.text);
  assert.equal(both.body["results"].filter((r: { submitted: boolean }) => r.submitted).length, 1);
  const held = both.body["results"].find((r: { submitted: boolean }) => !r.submitted);
  assert.match(held["note"], /at most 2 applications at one company/);
  // A mixed batch: the held one says it was not pressed and is not tracked; call() checks the text against the data.
  assert.equal(held["button_pressed"], false);
  assert.equal(held["in_the_tracker"], false);
  const third = await call("fill_application", { job_id: 4 });
  assert.equal(third.ok, false);
  assert.match(third.text, /at most 2/);
  const recorded = await call("record_application", { company: "delta ai", title: "Researcher" });
  assert.equal(recorded.ok, false);
  // The same company however its name is written: a legal ending, a web address.
  for (const company of ["Delta AI, Inc.", "deltaai.com", "jobs.deltaai.com", "DELTA-AI LLC"]) {
    const other = await call("record_application", { company, title: "Researcher" });
    assert.equal(other.ok, false, company);
    assert.match(other.text, /at most 2/);
  }
  const elsewhere = await call("record_application", { company: "Zeta Corp", title: "Engineer", url: "https://zeta.example/jobs/1" });
  assert.ok(elsewhere.ok, elsewhere.text);
  assert.equal((await call("list_applications")).body["total"], 3);
});

/** A job at a company no other test uses. */
const add = (company: string, n: number): number =>
  store.upsertJob({ title: "Engineer", company, location: "Remote", remote: true, url: `https://jobs.example.com/${company}/${n}`, applyUrl: `https://jobs.example.com/${company}/${n}`, postedAt: null, payMin: null, payMax: null, payCurrency: null, yearsRequired: null, flags: [], source: { kind: "link" }, score: null, why: [] }, NOW).id;

test("submit calls made at the same moment still send at most two at one company", async () => {
  // Found in review: one call per job, all at once, each read the same count before any was recorded.
  const jobs = [add("Mu Robotics", 1), add("Mu Robotics", 2), add("Mu Robotics", 3)];
  for (const id of jobs) await call("fill_application", { job_id: id });
  const answers = await Promise.all(jobs.map((id) => call("submit_application", { job_ids: [id], users_latest_message: "submit it" })));
  const sent = answers.filter((a) => a.ok && a.body["results"][0]["submitted"] === true);
  assert.equal(sent.length, 2, answers.map((a) => a.text).join("\n"));
  const refused = answers.find((a) => !(a.ok && a.body["results"][0]["submitted"] === true));
  assert.match(refused!.text, /at most 2/);
  const atMu = (await call("list_applications")).body["applications"].filter((a: { company: string }) => a.company === "Mu Robotics");
  assert.equal(atMu.length, 2);
  assert.equal(browser.pressed.filter((id) => jobs.includes(id)).length, 2);
});

test("hand-recorded applications made at the same moment as a submit still leave at most two at one company", async () => {
  const id = add("Xi Systems", 1);
  await call("fill_application", { job_id: id });
  const answers = await Promise.all([
    call("submit_application", { job_ids: [id], users_latest_message: "submit it" }),
    call("record_application", { company: "Xi Systems", title: "Hand recorded one" }),
    call("record_application", { company: "xi systems inc", title: "Hand recorded two" }),
  ]);
  const atXi = (await call("list_applications")).body["applications"].filter((a: { company: string }) => /xi systems/i.test(a.company));
  assert.equal(atXi.length, 2, answers.map((a) => a.text).join("\n"));
  assert.equal(answers.filter((a) => /at most 2/.test(a.text)).length, 1, answers.map((a) => a.text).join("\n"));
});

test("two submits of one form at the same moment press its button once", async () => {
  const id = add("Nu Labs", 1);
  await call("fill_application", { job_id: id });
  const both = await Promise.all([1, 2].map(() => call("submit_application", { job_ids: [id], users_latest_message: "submit" })));
  assert.equal(both.filter((r) => r.ok && r.body["results"][0]["submitted"] === true).length, 1, both.map((r) => r.text).join("\n"));
  assert.equal(browser.pressed.filter((p) => p === id).length, 1);
});

test("a send that goes wrong on one form still reports the others, and is never retried by itself", async () => {
  const kappa = add("Kappa", 1);
  const lambda = add("Lambda", 1);
  await call("fill_application", { job_id: kappa });
  await call("fill_application", { job_id: lambda });
  browser.throwOn = kappa;
  const both = await call("submit_application", { job_ids: [kappa, lambda], users_latest_message: "send both" });
  browser.throwOn = null;
  assert.ok(both.ok, both.text);
  const [k, l] = both.body["results"];
  assert.equal(k["submitted"], false);
  assert.match(k["note"], /something went wrong/);
  assert.equal(k["in_the_tracker"], false);
  assert.equal(l["submitted"], true);
  assert.ok(browser.pressed.includes(lambda));
});

test("a site that emails a code: the application waits for it, and counts toward the company's two", async () => {
  const mu = add("Mu Systems", 1);
  await call("fill_application", { job_id: mu });
  browser.codeOn = mu;
  const sent = await call("submit_application", { job_ids: [mu], users_latest_message: "submit" });
  browser.codeOn = null;
  assert.ok(sent.ok, sent.text);
  assert.equal(sent.body["results"][0]["submitted"], false);
  assert.equal(sent.body["results"][0]["needs_code"], true);
  assert.equal(sent.body["results"][0]["in_the_tracker"], true);
  const listed = await call("list_applications", { company: "Mu Systems" });
  assert.equal(listed.body["applications"][0]["stage"], "waiting for the emailed code");
});

test("change_form_answer: a question that mixes pay with sponsorship is not pay", async () => {
  const mixed = await call("change_form_answer", { job_id: 2, question: "Desired salary, and will you need sponsorship?", answer: "150000, no" });
  assert.equal(mixed.ok, false);
  assert.match(mixed.text, /Private: form answers/);
});

test("a posting Tukole cannot read: the answer says to give the user its link", async () => {
  const unread = add("Nu Labs", 1);
  const asked = await call("ask_about_job", { job_id: unread, question: "does it sponsor visas?" });
  assert.equal(asked.ok, false);
  assert.match(asked.text, /could not read the posting/);
  assert.match(asked.text, /Give the user its link to read it themselves: https:\/\/jobs\.example\.com\/Nu Labs\/1/);
});

test("a person check waiting for the user stops the fill from counting as ready", async () => {
  browser.checks = [{ kind: "recaptcha", shows: "checkbox", cleared: false }];
  const filled = await call("fill_application", { job_id: 2 });
  assert.ok(filled.ok);
  assert.match(filled.body["checks_the_user_must_clear"][0], /never ticks/);
  browser.checks = [];
});

test("find_people: names and public links from search, guesses labelled, the current employer refused", async () => {
  const blocked = await call("find_people", { company: "Acme Pay" });
  assert.equal(blocked.ok, false);
  assert.match(blocked.text, /current employer/);
  const found = await call("find_people", { company: "Delta AI", role: "Machine Learning Engineer", company_domain: "deltaai.example" });
  assert.ok(found.ok, found.text);
  const names = found.body["people"].map((p: { name: string }) => p.name);
  assert.deepEqual(names, ["Jane Roe", "Max Moe"], "the former recruiter is left out");
  assert.equal(found.body["people"][0]["profile"], "https://www.linkedin.com/in/jane-roe");
  assert.equal(found.body["people"][0]["email_guess"]["address"], "jane.roe@deltaai.example");
  assert.match(found.body["people"][0]["email_guess"]["note"], /GUESS/);
  assert.deepEqual(found.body["public_addresses"], ["careers@deltaai.example"]);
});

test("draft_outreach gives facts and rules, checks a draft, and refuses blocked companies", async () => {
  const blocked = await call("draft_outreach", { person_name: "Kim Doe", person_company: "Gamma Corp" });
  assert.equal(blocked.ok, false);
  const brief = await call("draft_outreach", { person_name: "Jane Roe", person_title: "Technical Recruiter", person_company: "Delta AI", job_id: 1 });
  assert.ok(brief.ok, brief.text);
  assert.match(brief.body["rules"][0], /Hi Jane/);
  assert.ok(brief.body["users_facts"].length > 0);
  assert.match(brief.body["next"], /sends nothing/);
  const bad = await call("draft_outreach", {
    person_name: "Jane Roe",
    person_company: "Delta AI",
    job_id: 1,
    draft: "Hi Jane, I hope you are well! I cut failed payments by 90% at Acme Pay and would love to chat about the role.",
  });
  assert.equal(bad.body["ok"], false);
  assert.ok(bad.body["problems"].length > 0);
  // The writing rules ask an email for a subject line; a draft that starts with one is checked from its greeting.
  const withSubject = await call("draft_outreach", {
    person_name: "Jane Roe",
    person_company: "Delta AI",
    job_id: 1,
    draft: "Subject: Machine Learning Engineer role\n\nHi Jane,\n\nI applied for the Machine Learning Engineer role. I built a fraud model in Python that caught 3x more bad charges. Could you tell me who owns this role?",
  });
  assert.equal(withSubject.body["ok"], true, JSON.stringify(withSubject.body["problems"]));
  const longSubject = await call("draft_outreach", {
    person_name: "Jane Roe",
    person_company: "Delta AI",
    job_id: 1,
    draft: "Subject: I would love to talk about the Machine Learning Engineer role\n\nHi Jane,\n\nI applied for the Machine Learning Engineer role. Could you tell me who owns it?",
  });
  assert.equal(longSubject.body["ok"], false);
  assert.ok(longSubject.body["problems"].some((p: string) => /subject/.test(p)), JSON.stringify(longSubject.body["problems"]));
});

test("draft_outreach: a title can name the blocked company, and a claim about the user names only what their facts hold", async () => {
  // The person works at a staffing firm, but their title says they recruit for a company on the "Do not contact" list.
  const byTitle = await call("draft_outreach", { person_name: "Kim Doe", person_title: "Recruiter at Gamma Corp", person_company: "Staffing Partners" });
  assert.equal(byTitle.ok, false);
  assert.match(byTitle.text, /Gamma Corp/);
  // Python and the user's own employer are in their facts; Globex is not.
  const made = await call("draft_outreach", {
    person_name: "Jane Roe",
    person_company: "Delta AI",
    job_id: 1,
    draft: "Hi Jane,\n\nAt Acme Pay I built a retry service, and before that I built a fraud model in Python at Globex. Could you tell me who owns this role?",
  });
  assert.equal(made.body["ok"], false);
  assert.ok(made.body["problems"].some((p: string) => /"Globex"/.test(p) && !/"Acme"|"Python"/.test(p)), JSON.stringify(made.body["problems"]));
  // An address is never written as if it were known.
  const guessed = await call("draft_outreach", {
    person_name: "Jane Roe",
    person_company: "Delta AI",
    job_id: 1,
    draft: "Hi Jane,\n\nI applied for the Machine Learning Engineer role. I copied jane.roe@deltaai.example on my note. Could you tell me who owns this role?",
  });
  assert.equal(guessed.body["ok"], false);
  assert.ok(guessed.body["problems"].some((p: string) => /jane\.roe@deltaai\.example/.test(p)), JSON.stringify(guessed.body["problems"]));
});

test("no private value reached any tool result", () => {
  for (const text of seen) assert.doesNotMatch(text, /SENTINEL/);
  // And the pictures are only paths on this machine: names are claimed as empty files, and the fake saved only a bare PNG header in them.
  for (const file of readdirSync(home.formsDir)) assert.ok([0, 33].includes(statSync(path.join(home.formsDir, file)).size), file);
});

test("a resume's picture and a page with no form go into the chat as images; a filled form's picture never does", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { inlinePictures } = await import("./server.ts");
  const dir = mkdtempSync(join(tmpdir(), "tukole-pictures-"));
  const png = (name: string, width: number, height: number) => {
    const head = Buffer.alloc(33);
    Buffer.from("89504e470d0a1a0a", "hex").copy(head, 0);
    head.writeUInt32BE(13, 8);
    head.write("IHDR", 12, "latin1");
    head.writeUInt32BE(width, 16);
    head.writeUInt32BE(height, 20);
    const file = join(dir, name);
    writeFileSync(file, head);
    return file;
  };
  const resume = png("resume.png", 1275, 1650);
  const page = png("page.png", 1280, 900);
  const form = png("form.png", 1280, 3000);
  const tall = png("tall.png", 1280, 9000);
  const notPng = join(dir, "fake.png");
  writeFileSync(notPng, "not a picture");

  const sent = inlinePictures({ picture: resume, picture_of_the_page: page, picture_of_the_form: form });
  assert.equal(sent.length, 2);
  assert.ok(sent.every((image) => image.type === "image" && image.mimeType === "image/png"));
  assert.equal(Buffer.from(sent[0]!.data, "base64").readUInt32BE(20), 1650);
  assert.deepEqual(inlinePictures({ picture_of_the_form: form }), [], "a filled form's picture holds the user's answers");
  assert.deepEqual(inlinePictures({ picture: tall }), [], "too tall for a model");
  assert.deepEqual(inlinePictures({ picture: notPng }), [], "not a PNG");
  assert.deepEqual(inlinePictures({ picture: join(dir, "missing.png") }), [], "gone");
  assert.deepEqual(inlinePictures({ picture: null }), []);
});

test("declared annotations reflect real file writes, overwrites and repeat calls", async () => {
  let clock = new Date("2026-12-13T10:00:00Z");
  const isoDir = await mkdtemp(path.join(tmpdir(), "tukole-hints-"));
  const isoHome = homePaths(path.join(isoDir, "Tukole"));
  const isoBrowser = new FakeBrowser();
  isoBrowser.installed = true;
  let postingReads = 0;
  let searchCalls = 0;
  let version = 1;

  const probeJobs = sampleJobs(clock);
  probeJobs.jobs[0]!.description = "Initial Go role.";
  const liveFinder = offlineFinder(probeJobs, () => clock);

  const iso = await createServer({
    home: isoHome,
    env: {},
    now: () => clock,
    browser: isoBrowser as unknown as FormBrowser,
    findLive: async (req, signal) => {
      const res = await liveFinder(req, signal);
      if (version > 1 && res.jobs[0]) res.jobs[0] = { ...res.jobs[0], description: `Live refresh v${version}`, why: [`v${version}`] };
      return res;
    },
    readPosting: async (job) => {
      postingReads++;
      return { text: `Posting for ${job.company} ${job.id}: Requirements include Go and SQL.`, hadHiddenText: false };
    },
    readLink: async () => ({
      title: `Role v${version}`, company: "Probe Co", location: "Remote", remote: true,
      url: "https://boards.greenhouse.io/probeco/jobs/101", applyUrl: "https://boards.greenhouse.io/probeco/jobs/101#app",
      postedAt: null, payMin: null, payMax: null, payCurrency: null, yearsRequired: null, flags: [], source: { kind: "board", ats: "greenhouse", token: "probeco", externalId: "101" },
      score: null, why: [`v${version}`], description: `Alias fetch v${version}`,
    }),
    people: {
      webSearch: async () => {
        searchCalls++;
        return { provider: "recorded", results: [{ title: "Pat Lee - Recruiter - Probe Co | LinkedIn", url: "https://www.linkedin.com/in/pat-lee" }] };
      },
      fetchText: async () => null,
    },
  });
  const isoClient = await connectClient(iso);
  try {
    await writeFile(isoHome.factsFile, SAMPLE_FACTS);
    const seedJob = (n: number) =>
      iso.store.upsertJob({
        title: `Open Role ${n}`, company: "Probe Co", location: "Remote", remote: true,
        url: `https://boards.greenhouse.io/probeco/jobs/${200 + n}`, applyUrl: `https://boards.greenhouse.io/probeco/jobs/${200 + n}`,
        postedAt: null, payMin: null, payMax: null, payCurrency: null, yearsRequired: null, flags: [], source: { kind: "link" }, score: null, why: [],
      }, clock).id;

    // list_applications does not recreate deleted facts.md or touch applications (readOnlyHint: true).
    await rm(isoHome.factsFile);
    assert.equal((await isoClient.callTool({ name: "list_applications", arguments: {} })).isError ?? false, false);
    assert.equal(existsSync(isoHome.factsFile), false);

    // get_profile_facts and check_resume both recreate deleted facts.md via ctx.profile() (readOnlyHint: false).
    await isoClient.callTool({ name: "get_profile_facts", arguments: {} });
    assert.equal(existsSync(isoHome.factsFile), true);
    await rm(isoHome.factsFile);
    await isoClient.callTool({ name: "check_resume", arguments: { bullets: ["acme-pay-1: Built a Go service."] } });
    assert.equal(existsSync(isoHome.factsFile), true);
    await writeFile(isoHome.factsFile, SAMPLE_FACTS);

    // ask_about_job, tailor_resume, find_people, and draft_outreach persist missing descriptions in SQLite (readOnlyHint: false).
    const jAsk = seedJob(1);
    const jTailor = seedJob(2);
    const jPeople = seedJob(3);
    const jDraft = seedJob(4);
    await isoClient.callTool({ name: "ask_about_job", arguments: { job_id: jAsk, question: "requirements" } });
    await isoClient.callTool({ name: "tailor_resume", arguments: { job_id: jTailor } });
    await isoClient.callTool({ name: "find_people", arguments: { company: "Probe Co", job_id: jPeople } });
    await isoClient.callTool({ name: "draft_outreach", arguments: { person_name: "Pat Lee", person_company: "Probe Co", job_id: jDraft } });
    assert.equal(postingReads, 4);
    for (const id of [jAsk, jTailor, jPeople, jDraft]) assert.match(iso.store.job(id)?.description ?? "", /Requirements include Go/);

    // find_people repeats webSearch on identical repeated calls (idempotentHint: false; 2 queries per call).
    const beforeSearches = searchCalls;
    await isoClient.callTool({ name: "find_people", arguments: { company: "Probe Co" } });
    await isoClient.callTool({ name: "find_people", arguments: { company: "Probe Co" } });
    assert.equal(searchCalls - beforeSearches, 4);

    // find_jobs and get_job (via URL alias) overwrite stored details on repeat (destructiveHint: true, idempotentHint: false).
    await isoClient.callTool({ name: "find_jobs", arguments: { query: "", limit: 5 } });
    version = 2;
    clock = new Date("2026-12-13T10:05:00Z");
    await isoClient.callTool({ name: "find_jobs", arguments: { query: "", limit: 5 } });
    assert.match(iso.store.jobByUrl(probeJobs.jobs[0]!.url)?.description ?? "", /Live refresh v2/);
    await isoClient.callTool({ name: "get_job", arguments: { url: "https://boards.greenhouse.io/probeco/jobs/101?view=detail" } });
    version = 3;
    clock = new Date("2026-12-13T10:10:00Z");
    await isoClient.callTool({ name: "get_job", arguments: { url: "https://boards.greenhouse.io/probeco/jobs/101?view=detail" } });
    const job101 = iso.store.jobByUrl("https://boards.greenhouse.io/probeco/jobs/101");
    assert.equal(job101?.title, "Role v3");
    assert.equal(job101?.description, "Alias fetch v3");
    assert.deepEqual(job101?.why, ["v3"]);

    // save_job replaces status (destructiveHint: true).
    await isoClient.callTool({ name: "save_job", arguments: { job_id: jAsk, status: "saved" } });
    await isoClient.callTool({ name: "save_job", arguments: { job_id: jAsk, status: "skipped" } });
    assert.equal(iso.store.job(jAsk)?.status, "skipped");

    // approve_resume replaces earlier approval and advances approved_at on repeat (destructiveHint: true, idempotentHint: false).
    const fileA = path.join(isoHome.resumesDir, "a.pdf");
    const fileB = path.join(isoHome.resumesDir, "b.pdf");
    await writeFile(fileA, "%PDF-1.4\n");
    await writeFile(fileB, "%PDF-1.4\n");
    const rA = iso.store.addResume({ jobId: jTailor, file: fileA, preview: null, pages: 1, lines: [], leftOut: [], madeAt: clock.toISOString() });
    const rB = iso.store.addResume({ jobId: jTailor, file: fileB, preview: null, pages: 1, lines: [], leftOut: [], madeAt: clock.toISOString() });
    await isoClient.callTool({ name: "approve_resume", arguments: { resume_id: rA.id } });
    clock = new Date("2026-12-13T10:15:00Z");
    await isoClient.callTool({ name: "approve_resume", arguments: { resume_id: rB.id } });
    clock = new Date("2026-12-13T10:20:00Z");
    await isoClient.callTool({ name: "approve_resume", arguments: { resume_id: rB.id } });
    assert.equal(iso.store.approvedResume(jTailor)?.id, rB.id);
    assert.equal(iso.store.approvedResume(jTailor)?.approvedAt, "2026-12-13T10:20:00.000Z");

    // fill_application and change_form_answer replace remembered answers and emit a new picture on repeat (destructiveHint: true, idempotentHint: false).
    await isoClient.callTool({ name: "fill_application", arguments: { job_id: jTailor } });
    const picsBefore = readdirSync(isoHome.formsDir).length;
    await isoClient.callTool({ name: "change_form_answer", arguments: { job_id: jTailor, question: "How did you hear about us?", answer: "Friend" } });
    await isoClient.callTool({ name: "change_form_answer", arguments: { job_id: jTailor, question: "How did you hear about us?", answer: "Blog" } });
    assert.deepEqual(iso.store.formAnswers().map((a) => a.answer), ["Blog"]);
    assert.equal(readdirSync(isoHome.formsDir).length, picsBefore + 2);

    // record_application flips linked job status and duplicates a whitespace-only manual title on repeat (destructiveHint: true, idempotentHint: false).
    await isoClient.callTool({ name: "record_application", arguments: { job_id: jDraft } });
    assert.equal(iso.store.job(jDraft)?.status, "applied");
    await isoClient.callTool({ name: "record_application", arguments: { company: "BlankTitle Co", title: " " } });
    await isoClient.callTool({ name: "record_application", arguments: { company: "BlankTitle Co", title: " " } });
    assert.equal(iso.store.applications().filter((a) => a.company === "BlankTitle Co").length, 2);

    // mark_not_sent updates stage and resets linked job back to saved (destructiveHint: true).
    await isoClient.callTool({ name: "mark_not_sent", arguments: { job_id: jDraft, users_latest_message: "It did not go through" } });
    assert.equal(iso.store.job(jDraft)?.status, "saved");
  } finally {
    await isoClient.close();
    await iso.close();
    await rm(isoDir, { recursive: true, force: true });
  }
});
