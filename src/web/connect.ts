import dns, { type LookupAddress, type LookupOptions } from "node:dns";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { pipeline, Readable } from "node:stream";
import zlib from "node:zlib";
import { hostOf, isPublicAddress, NotReadable } from "../safety/addresses.ts";

export { isPublicAddress };

/**
 * Requests to addresses that may lead anywhere (a link the user gives, a page found on the web) connect only to
 * public addresses. A name is checked by what it resolves to, not by how it is spelled, so a public name that
 * points into this machine's network (DNS rebinding) is refused. The check runs inside the connection's own
 * lookup, so the connection goes to the very address that was checked and a second answer from DNS cannot swap it.
 *
 * Tukole's browser is not covered here: Chromium resolves names itself, so its pages are checked by name only
 * (see the browser's request blocking). Pinning its connections would need a proxy of its own.
 *
 * The private ranges are kept in one list, with the checks on names (safety/addresses.ts), so the two agree.
 */

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

const familyOf = (address: string): "ipv4" | "ipv6" => (isIP(address) === 6 ? "ipv6" : "ipv4");

/** A public address, or this machine's own when local pages are allowed (only the tests allow them). */
function allowed(address: string, allowLocal: boolean): boolean {
  return isPublicAddress(address) || (allowLocal && LOOPBACK.check(address, familyOf(address)));
}

const refused = (host: string): NotReadable => new NotReadable(`Tukole opens only public https pages, and ${host} leads to a private or local address`);

/** A DNS lookup for a connection: the name's addresses, refused when any of them is not public. */
export function checkedLookup(allowLocal: boolean): LookupFunction {
  return (hostname, options: LookupOptions, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses: LookupAddress[]) => {
      if (err) return callback(err, "", 0);
      if (addresses.length === 0 || addresses.some((a) => !allowed(a.address, allowLocal))) return callback(refused(hostname), "", 0);
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
}

/** What pinnedFetch takes: the parts of fetch's options Tukole's requests use. */
export interface PinnedInit {
  method: string;
  headers: Record<string, string>;
  body: string | null;
  signal: AbortSignal;
}

/** Statuses whose answer has no body, which a Response refuses to be given one. */
const NO_BODY = new Set([204, 205, 304]);

/** The answer's body, unpacked when it came compressed. */
function bodyOf(answer: IncomingMessage): Readable {
  const encoding = String(answer.headers["content-encoding"] ?? "").trim().toLowerCase();
  const unpack = encoding === "gzip" || encoding === "x-gzip" ? zlib.createGunzip() : encoding === "br" ? zlib.createBrotliDecompress() : null;
  // A failure on either side ends both, so the body's reader sees it.
  return unpack ? pipeline(answer, unpack, () => undefined) : answer;
}

function toResponse(answer: IncomingMessage): Response {
  const headers = new Headers();
  for (let i = 0; i + 1 < answer.rawHeaders.length; i += 2) {
    try {
      headers.append(answer.rawHeaders[i]!, answer.rawHeaders[i + 1]!);
    } catch {
      // A header that fetch would refuse is left out.
    }
  }
  const status = answer.statusCode ?? 0;
  if (NO_BODY.has(status)) answer.resume();
  const body = NO_BODY.has(status) ? null : (Readable.toWeb(bodyOf(answer)) as ReadableStream<Uint8Array>);
  return new Response(body, { status, statusText: answer.statusMessage ?? "", headers });
}

/**
 * One request over a connection to a checked address, answered as fetch would answer it. Redirects are not
 * followed: the caller checks each one first. An address written as an IP is checked as it is.
 */
export function pinnedFetch(url: string, init: PinnedInit, allowLocal: boolean): Promise<Response> {
  const target = new URL(url);
  const host = hostOf(target).replace(/^\[|\]$/g, "");
  if (isIP(host) && !allowed(host, allowLocal)) return Promise.reject(refused(host));
  const client = target.protocol === "http:" ? http : https;
  return new Promise((resolve, reject) => {
    const sent = client.request(
      target,
      {
        method: init.method,
        headers: { ...init.headers, "accept-encoding": "gzip, br" },
        signal: init.signal,
        lookup: checkedLookup(allowLocal),
        // A connection of its own, never one pooled from a lookup that was not checked.
        agent: false,
      },
      (answer) => {
        try {
          resolve(toResponse(answer));
        } catch (err) {
          answer.destroy();
          reject(err);
        }
      },
    );
    sent.on("error", reject);
    sent.end(init.body ?? undefined);
  });
}
