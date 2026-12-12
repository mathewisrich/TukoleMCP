import assert from "node:assert/strict";
import dns from "node:dns";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { request } from "../jobs/feeds/http.ts";
import { NotReadable } from "../safety/addresses.ts";
import { isPublicAddress, pinnedFetch, type PinnedInit } from "./connect.ts";

/*
 * The checked connection, against a small server on this machine. DNS is replaced in each test, so no name is
 * looked up for real and nothing leaves the machine.
 */

const init = (): PinnedInit => ({ method: "GET", headers: { "user-agent": "test" }, body: null, signal: AbortSignal.timeout(5_000) });

/** Answers every name with these addresses, and notes each name asked for. */
function resolveTo(t: TestContext, ...addresses: string[]): string[] {
  const asked: string[] = [];
  const lookup = (hostname: string, _options: unknown, callback: (err: Error | null, found: dns.LookupAddress[]) => void): void => {
    asked.push(hostname);
    callback(null, addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
  };
  t.mock.method(dns, "lookup", lookup as unknown as typeof dns.lookup);
  return asked;
}

/** A server on 127.0.0.1 that counts the connections it is given. */
async function local(t: TestContext, handle: Parameters<typeof createServer>[1]): Promise<{ port: number; connections: () => number }> {
  let connections = 0;
  const server: Server = createServer(handle);
  server.on("connection", () => connections++);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port, connections: () => connections };
}

test("only addresses on the public internet count as public", () => {
  for (const address of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) assert.ok(isPublicAddress(address), address);
  for (const address of [
    "127.0.0.1", "10.1.2.3", "172.16.5.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "not an address",
  ]) assert.ok(!isPublicAddress(address), address);
});

test("a public name that resolves into this machine's network is refused before any connection is made", async (t) => {
  const server = await local(t, (_req, res) => res.end("private"));
  const asked = resolveTo(t, "127.0.0.1");
  await assert.rejects(pinnedFetch(`http://jobs.rebind.test:${server.port}/`, init(), false), (err: Error) => err instanceof NotReadable && /jobs\.rebind\.test leads to a private or local address/.test(err.message));
  // One public answer next to a private one is refused too.
  resolveTo(t, "93.184.216.34", "10.0.0.5");
  await assert.rejects(pinnedFetch(`http://jobs.rebind.test:${server.port}/`, init(), false), NotReadable);
  assert.deepEqual(asked, ["jobs.rebind.test"]);
  assert.equal(server.connections(), 0);
});

test("an address written as an IP is checked as it is, without a lookup", async (t) => {
  const server = await local(t, (_req, res) => res.end("private"));
  const asked = resolveTo(t, "93.184.216.34");
  await assert.rejects(pinnedFetch("https://100.64.0.1/", init(), false), NotReadable);
  await assert.rejects(pinnedFetch(`http://127.0.0.1:${server.port}/`, init(), false), NotReadable);
  assert.deepEqual(asked, []);
  assert.equal(server.connections(), 0);
});

test("the connection goes to the address the checked lookup gave, and answers as fetch would", async (t) => {
  const server = await local(t, (req, res) => {
    if (req.url === "/moved") {
      res.writeHead(302, { location: "/elsewhere" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip", "x-host": req.headers.host ?? "" });
    res.end(gzipSync("the posting"));
  });
  // The name does not exist; only the replaced lookup knows it. Local addresses are allowed here, as only tests do.
  const asked = resolveTo(t, "127.0.0.1");
  const answer = await pinnedFetch(`http://pinned.example.test:${server.port}/job`, init(), true);
  assert.equal(answer.status, 200);
  assert.equal(await answer.text(), "the posting");
  assert.equal(answer.headers.get("x-host"), `pinned.example.test:${server.port}`);
  const moved = await pinnedFetch(`http://pinned.example.test:${server.port}/moved`, init(), true);
  assert.equal(moved.status, 302, "a redirect is returned for the caller to check, not followed");
  assert.equal(moved.headers.get("location"), "/elsewhere");
  assert.deepEqual(asked, ["pinned.example.test", "pinned.example.test"]);
});

test("a checked request is refused at the lookup and not tried again", async (t) => {
  const asked = resolveTo(t, "192.168.1.20");
  // A .test name is refused by its name before any lookup, so this one ends in .example.
  await assert.rejects(request("https://careers.rebind.example/job/1", AbortSignal.timeout(5_000), { checkAddresses: { allowLocal: false } }), /only public https pages/);
  assert.deepEqual(asked, ["careers.rebind.example"]);
});
