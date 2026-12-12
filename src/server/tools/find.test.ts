import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import type { FormBrowser } from "../../browser/form-browser.ts";
import { makePlan } from "../../jobs/live/query.ts";
import type { LiveRequest, LiveResult } from "../../jobs/live/types.ts";
import { homePaths } from "../../store/home.ts";
import { connectClient } from "../../testing/client.ts";
import { createServer } from "../server.ts";

/* find_jobs's own notes, over a search answered here: nothing goes over the network. */

const UNREAD = "Could not read the BusyCo job board on Workday just now: it asked Tukole to slow down, so Tukole left it alone. Asking again in a few minutes may work.";
const NONE_MATCHED = /No open jobs matched this search/;

/** Every request the tool made, newest last. */
const asked: LiveRequest[] = [];

/** A search that finds nothing: for BusyCo because its board turned Tukole away, for anything else because nothing matched. */
async function search(request: LiveRequest): Promise<LiveResult> {
  asked.push(request);
  const askedBusyCo = request.companies?.includes("BusyCo") ?? false;
  return {
    jobs: [],
    understood: makePlan(request).understood,
    stats: {
      ms: 1, deadlineMs: 25_000, boards: { planned: 1, read: askedBusyCo ? 0 : 1, empty: 0, failed: askedBusyCo ? 1 : 0, timedOut: 0, notReached: 0, skipped: 0 },
      listings: { read: 0, failed: 0, timedOut: 0 }, jobsSeen: 0, postings: { read: 0, failed: 0, timedOut: 0 }, matched: 0, searches: [], cacheHits: 0,
    },
    notes: askedBusyCo ? [UNREAD] : [],
    ...(askedBusyCo ? { askedUnread: true as const } : {}),
  };
}

let dir = "";
let client: Client;
let close: (() => Promise<void>) | undefined;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-find-"));
  const tukole = await createServer({ home: homePaths(path.join(dir, "Tukole")), env: {}, browser: { async close() {} } as unknown as FormBrowser, findLive: search });
  close = tukole.close;
  client = await connectClient(tukole);
});

after(async () => {
  await client?.close();
  await close?.();
  await rm(dir, { recursive: true, force: true });
});

const notesOf = async (args: Record<string, unknown>): Promise<string[]> => {
  const result = await client.callTool({ name: "find_jobs", arguments: args });
  return (result.structuredContent as { notes?: string[] } | undefined)?.notes ?? [];
};

test("find_jobs names a company whose board could not be read, once, and does not say nothing matched", async () => {
  const notes = await notesOf({ query: "software engineer", companies: ["BusyCo"] });
  assert.deepEqual(notes.filter((n) => n.includes("BusyCo")), [UNREAD]);
  assert.ok(!notes.some((n) => NONE_MATCHED.test(n) || /deadline/i.test(n)), notes.join("\n"));
});

test("find_jobs says nothing matched when the boards were read and had nothing", async () => {
  const notes = await notesOf({ query: "underwater basket weaver" });
  assert.ok(notes.some((n) => NONE_MATCHED.test(n)), notes.join("\n"));
});

test("find_jobs passes the place in the user's facts file to the search, so a remote search keeps jobs open to their country", async () => {
  await notesOf({ query: "registered nurse", remote: true });
  assert.equal(asked.at(-1)?.home, undefined, "no place in the facts file yet");
  const facts = path.join(dir, "Tukole", "facts.md");
  await writeFile(facts, (await readFile(facts, "utf8")).replace("- Location:", "- Location: Chicago, IL"));
  await notesOf({ query: "registered nurse", remote: true });
  assert.equal(asked.at(-1)?.home, "Chicago, IL");
});
