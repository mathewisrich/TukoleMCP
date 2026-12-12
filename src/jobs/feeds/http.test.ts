import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { NotReadable } from "../../safety/addresses.ts";
import { elementAt, jobPostingData, MAX_FEED_BYTES, MAX_PAGE_BYTES, request, timing, xmlAll } from "./http.ts";

/**
 * How much of an answer is read, and that the helpers which look for a closing tag take one pass over a page
 * however it is built. No test goes online: answers come from a stand-in fetch or a listener on this machine.
 */

timing.scale = 0;

const signal = (): AbortSignal => AbortSignal.timeout(10_000);
const MB = 1024 * 1024;

/** An answer of `size` bytes in 64 KB parts, made as it is read. Says how much was read, and whether reading stopped early. */
function streamed(t: TestContext, size: number): { read: () => number; cancelled: () => boolean } {
  let sent = 0;
  let cancelled = false;
  const part = new Uint8Array(64 * 1024).fill(0x61);
  t.mock.method(globalThis, "fetch", async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= size) return controller.close();
          const chunk = part.subarray(0, Math.min(part.length, size - sent));
          sent += chunk.length;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      }),
    ),
  );
  return { read: () => sent, cancelled: () => cancelled };
}

test("a page asked for as HTML is read up to its limit; past it reading stops and the page is refused in plain words", async (t) => {
  const under = streamed(t, MAX_PAGE_BYTES);
  assert.equal((await request("https://jobs.example.com/a", signal(), { accept: "text/html" })).text.length, MAX_PAGE_BYTES);
  assert.equal(under.cancelled(), false);
  t.mock.restoreAll();

  const over = streamed(t, 50 * MB);
  await assert.rejects(request("https://jobs.example.com/b", signal(), { accept: "text/html" }), (err) => err instanceof NotReadable && err.message === "that page is too large to read");
  assert.equal(over.cancelled(), true, "the rest of the answer is not read");
  assert.ok(over.read() < MAX_PAGE_BYTES + MB, `read ${over.read()} bytes`);
});

test("a board's feed may be larger than a page, up to its own limit", async (t) => {
  streamed(t, 5 * MB);
  assert.equal((await request("https://boards.example.com/feed", signal())).text.length, 5 * MB);
  t.mock.restoreAll();
  const over = streamed(t, MAX_FEED_BYTES + MB);
  await assert.rejects(request("https://boards.example.com/feed", signal()), /that page is too large to read/);
  assert.equal(over.cancelled(), true);
  t.mock.restoreAll();
  // A caller can set its own limit.
  streamed(t, 2 * MB);
  await assert.rejects(request("https://boards.example.com/feed", signal(), { maxBytes: MB }), /too large/);
});

test("a small packed answer that unpacks to far more than a page is stopped as it unpacks", async (t) => {
  // 64 MB of zeros packs to about 64 KB.
  const packed = gzipSync(Buffer.alloc(64 * MB));
  assert.ok(packed.length < MB);
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end(packed));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/job`;
  await assert.rejects(request(url, signal(), { accept: "text/html" }), /that page is too large to read/);
});

test("an answer within its limit reads as before: UTF-8, its byte-order mark left out", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("Café · 120 000 €")])));
  assert.equal((await request("https://jobs.example.com/a", signal(), { accept: "text/html" })).text, "Café · 120 000 €");
});

test("structured data, XML and nested elements are found as before", () => {
  const page = `<script>var s = '<script type="application/ld+json">{"@type":"JobPosting","title":"Fake"}<\\/script>';</script>
    <script id="ld" type="application/ld+json">{"@type":"JobPosting","title":"Analyst"}</script>`;
  assert.equal(jobPostingData(page)?.["title"], "Analyst");
  assert.equal(jobPostingData(`<SCRIPT type='application/ld+json'>[{"@type":"JobPosting","title":"Upper"}]</SCRIPT >`)?.["title"], "Upper");
  assert.deepEqual(xmlAll(`<item>a</item><items>x</items><item id="2">b</item><item/><item>c`, "item"), ["a", "b"]);
  assert.equal(elementAt(`<div><div id="job"><div>a</div><div title="x">b</div></div><div>c</div></div>`, /id="job"/), `<div id="job"><div>a</div><div title="x">b</div></div>`);
  assert.equal(elementAt(`<div id="job"><div>a</div>`, /id="job"/), null);
});

test("structured data, XML and elements are looked for in one pass on a 2 MB page of tags that never close", () => {
  const fill = (piece: string): string => piece.repeat(Math.ceil((2 * MB) / piece.length));
  const timed = (what: string, run: () => unknown): void => {
    const started = performance.now();
    run();
    const ms = performance.now() - started;
    assert.ok(ms < 1000, `${what}: ${Math.round(ms)} ms`);
  };
  timed("JSON-LD scripts never closed", () => assert.equal(jobPostingData(fill('<script type="application/ld+json">')), null));
  timed("script tags never ended", () => assert.equal(jobPostingData(fill("<script ")), null));
  timed("XML items never closed", () => assert.deepEqual(xmlAll(fill("<item>"), "item"), []));
  timed("XML items never ended", () => assert.deepEqual(xmlAll(fill("<item "), "item"), []));
  timed("an element whose tags never end", () => assert.equal(elementAt(`<div id="job">${fill("<div")}`, /id="job"/), null));
  timed("an element never closed", () => assert.equal(elementAt(`<div id="job">${fill("<div>")}`, /id="job"/), null));
});
