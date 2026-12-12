import { checkAddress, NotReadable } from "../../safety/addresses.ts";
import { pinnedFetch, type PinnedInit } from "../../web/connect.ts";
import { decodeEntities, htmlToText } from "../text.ts";
import type { FeedJob, JobText } from "./types.ts";
import { escapeRegExp } from "../../strings.ts";

/**
 * The plumbing every feed reader shares: polite requests with a time limit and
 * backoff, and small helpers for reading JSON, XML and the structured data a
 * posting page carries. Text from a feed is data, never instructions.
 */

export const USER_AGENT = "TukoleMCP (open source job search)";
export const TIMEOUT_MS = 25_000;
/** One try and two retries, for a busy (429) or failing (5xx) server, or a dropped connection. */
const MAX_ATTEMPTS = 3;
const FIRST_WAIT_MS = 1_500;
const MAX_WAIT_MS = 30_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
/** The most a page asked for as HTML may hold, counted once unpacked. A posting is far smaller. */
export const MAX_PAGE_BYTES = 3 * 1024 * 1024;
/**
 * The most a board's feed (JSON or XML) may hold, counted once unpacked. A Greenhouse board of up to 1,000 jobs is
 * read with every posting's text in one answer, which can pass 15 MB.
 */
export const MAX_FEED_BYTES = 25 * 1024 * 1024;

export type Json = Record<string, unknown>;

/** Every wait (pacing and backoff) is multiplied by this. Tests set it to 0. */
export const timing = { scale: 1 };

export interface Fetched {
  status: number;
  text: string;
  /** Where the request ended up after redirects. */
  url: string;
  /** The site's firewall answered with a "are you a browser?" check instead of the data. */
  challenged: boolean;
}

export interface RequestOptions {
  method?: "GET" | "POST";
  /** Sent as JSON. */
  body?: unknown;
  accept?: string;
  /** The least time between two requests to the same host, for systems that throttle quickly. */
  gapMs?: number;
  /** The first wait after a busy answer; it doubles each time. */
  firstWaitMs?: number;
  /**
   * For systems that turn quick readers away (Workday): a busy answer (429) is not asked again. It is returned, and
   * the host is left alone for a while, as after a browser check.
   */
  stopWhenBusy?: boolean;
  /**
   * Check the address with checkAddress before asking for it, and each address a redirect leads to before following
   * it, then connect only to the public address its name resolves to (web/connect.ts). For links that may lead
   * anywhere: ones the user gives, and ones found on the web. allowLocal is passed on.
   */
  checkAddresses?: { allowLocal: boolean };
  /**
   * The most the answer may hold once unpacked; a larger one is refused. MAX_PAGE_BYTES when HTML is asked for,
   * MAX_FEED_BYTES otherwise.
   */
  maxBytes?: number;
}

/** How a checked request reaches the network. Tests put recorded answers in its place, as they do for fetch. */
export const checkedNetwork = { fetch: pinnedFetch };

/** When each paced host may next be asked. Shared by every reader. */
const nextTurn = new Map<string, number>();

/** Waits for this host's next turn, so paced hosts get one request per gap whatever the concurrency. */
async function waitTurn(url: string, gapMs: number, signal: AbortSignal): Promise<void> {
  if (gapMs <= 0 || timing.scale === 0) return;
  const host = new URL(url).host;
  const now = Date.now();
  const turn = Math.max(now, nextTurn.get(host) ?? 0);
  nextTurn.set(host, turn + gapMs);
  if (turn > now) await sleep(turn - now, signal);
}

/** A board read stopped part way. Thrown, not returned, because a partial list would close the jobs it missed. */
export class PartialBoardError extends Error {}

/**
 * The site's firewall asked for a browser check. Tukole does not try to pass
 * such checks; the board is read again later, when the site lets it.
 */
export class ChallengedError extends Error {}

/** A host said it was busy, to a request that stops when told so (stopWhenBusy); it is left alone for now. */
export class BusyError extends Error {}

/**
 * After a browser check the whole site (the address's last two parts, so every
 * Workday tenant at once) is left alone this long: asking again will not pass it.
 * A host that said it was busy, to a request that stops when told so, is left alone as long.
 */
const COOL_DOWN_MS = 15 * 60_000;
const challengedUntil = new Map<string, number>();
const busyUntil = new Map<string, number>();
const siteOf = (url: string): string => new URL(url).hostname.toLowerCase().split(".").slice(-2).join(".");

/** A firewall's "enable JavaScript and cookies" page, sent in place of the data. */
function isChallenge(response: Response, body: string): boolean {
  if (![403, 429, 503].includes(response.status)) return false;
  return response.headers.get("cf-mitigated") === "challenge" || /_cf_chl_opt|challenge-platform|Enable JavaScript and cookies to continue/i.test(body);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  ms *= timing.scale;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    if (ms <= 0) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** How long the server asked us to wait, from its Retry-After header. */
function retryAfterMs(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(header);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

/**
 * fetch, following redirects. With checks, each redirect is followed by hand and its address checked first, so a
 * link that leads to a site Tukole never visits, or into this machine's own network, is never asked for.
 */
async function fetchFollowing(url: string, init: PinnedInit, checks: { allowLocal: boolean } | undefined): Promise<{ response: Response; url: string }> {
  if (!checks) {
    const response = await fetch(url, { ...init, redirect: "follow" });
    return { response, url: response.url || url };
  }
  let at = url;
  let current = init;
  for (let hops = 0; ; hops++) {
    const response = await checkedNetwork.fetch(at, current, checks.allowLocal);
    const location = response.headers.get("location");
    if (!REDIRECT_STATUS.has(response.status) || location === null) return { response, url: at };
    await response.body?.cancel();
    if (hops >= MAX_REDIRECTS) throw new NotReadable(`${url} redirected more than ${MAX_REDIRECTS} times`);
    at = checkAddress(new URL(location, at).href, checks.allowLocal).href;
    // A "see other" answer is followed with a plain GET, as a browser does.
    if (response.status === 303) current = { ...current, method: "GET", body: null };
  }
}

/**
 * An answer's text, counted as it arrives, after gzip or brotli is unpacked. Past the limit reading stops and the
 * answer is refused, so a small packed answer that unpacks to gigabytes is stopped early too.
 */
async function bodyText(response: Response, limit: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new NotReadable("that page is too large to read");
    }
    chunks.push(part.value);
  }
  // Read as UTF-8, as response.text() reads it.
  return new TextDecoder().decode(Buffer.concat(chunks, size));
}

/**
 * One request, retried when the server is busy or failing. Each attempt has
 * its own time limit; the caller's signal stops everything at once.
 */
export async function request(url: string, signal: AbortSignal, options: RequestOptions = {}): Promise<Fetched> {
  if (options.checkAddresses) checkAddress(url, options.checkAddresses.allowLocal);
  const headers: Record<string, string> = { accept: options.accept ?? "application/json", "user-agent": USER_AGENT };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const site = siteOf(url);
  if ((challengedUntil.get(site) ?? 0) > Date.now()) {
    throw new ChallengedError(`${site} asked for a browser check a short while ago; it is left alone for now`);
  }
  const host = new URL(url).host;
  if ((busyUntil.get(host) ?? 0) > Date.now()) throw new BusyError(`${host} said it was busy a short while ago; it is left alone for now`);
  for (let attempt = 1; ; attempt++) {
    const backoff = Math.min((options.firstWaitMs ?? FIRST_WAIT_MS) * 2 ** (attempt - 1), MAX_WAIT_MS);
    await waitTurn(url, options.gapMs ?? 0, signal);
    let response: Response;
    let finalUrl: string;
    try {
      ({ response, url: finalUrl } = await fetchFollowing(
        url,
        {
          method: options.method ?? (options.body !== undefined ? "POST" : "GET"),
          headers,
          body: options.body !== undefined ? JSON.stringify(options.body) : null,
          signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        },
        options.checkAddresses,
      ));
    } catch (err) {
      // An address Tukole will not open stays refused: asking again changes nothing.
      if (err instanceof NotReadable || signal.aborted || attempt >= MAX_ATTEMPTS) throw err;
      await sleep(backoff, signal);
      continue;
    }
    const text = await bodyText(response, options.maxBytes ?? (/html/i.test(headers["accept"] ?? "") ? MAX_PAGE_BYTES : MAX_FEED_BYTES));
    const challenged = isChallenge(response, text);
    // A browser check will not pass by asking again: stop at once rather than add to the load.
    if (challenged) challengedUntil.set(site, Date.now() + COOL_DOWN_MS * timing.scale);
    const busy = response.status === 429 && !challenged;
    if (busy && options.stopWhenBusy) busyUntil.set(host, Date.now() + COOL_DOWN_MS * timing.scale);
    else if ((busy || response.status >= 500) && !challenged && attempt < MAX_ATTEMPTS) {
      const asked = retryAfterMs(response);
      // A server that asks for a longer wait than we keep is not asked again early: its answer is returned instead.
      if (asked === null || asked <= MAX_WAIT_MS) {
        await sleep(asked ?? backoff, signal);
        continue;
      }
    }
    return { status: response.status, text, url: finalUrl, challenged };
  }
}

/** A JSON request. A body that is not JSON comes back as null, the same as "no such board". */
export async function getJson(
  url: string,
  signal: AbortSignal,
  options: RequestOptions = {},
): Promise<{ status: number; body: unknown; challenged: boolean }> {
  const { status, text, challenged } = await request(url, signal, options);
  try {
    return { status, body: JSON.parse(text) as unknown, challenged };
  } catch {
    return { status, body: null, challenged };
  }
}

export const str = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
export const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
export const list = (value: unknown): Json[] => (Array.isArray(value) ? (value.filter((v) => v && typeof v === "object") as Json[]) : []);
export const date = (value: unknown): Date | null => {
  const d = typeof value === "string" || typeof value === "number" ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
/** A few days remote in a week ("4 days in clinic, 1 day remote"): a job in one place, not a remote one. */
const SOME_DAYS_REMOTE = /\b\d\s*days?\s+(?:a\s+week\s+|per\s+week\s+)?remote(?:ly)?\b|\bremote\s+\d\s*days?\b/i;
export const mentionsRemote = (...texts: string[]): boolean => texts.some((t) => /\bremote\b/i.test(t) && !SOME_DAYS_REMOTE.test(t));
/** Short text from a feed (a title, a place): tags dropped, entities decoded, spaces tidied. */
export const plain = (value: string): string => htmlToText(value).text.replace(/\s+/g, " ").trim();
/** Joins the parts of a place, each once. */
export const place = (...parts: string[]): string =>
  parts.map((p) => p.trim()).filter((p, i, all) => p !== "" && all.indexOf(p) === i).join(", ");

/**
 * Pay as the feed states it, kept only when it is a yearly range, like the
 * other readers. A single figure counts as a range of one.
 */
export function yearlyPay(min: unknown, max: unknown, currency: unknown, period: unknown): FeedJob["pay"] {
  if (!/year|annual/i.test(str(period))) return null;
  const low = Number(min);
  const high = max === null || max === undefined || max === "" || Number(max) === 0 ? low : Number(max);
  if (!Number.isFinite(low) || !Number.isFinite(high) || low <= 0 || high < low) return null;
  return { min: Math.round(low), max: Math.round(high), currency: str(currency).toUpperCase() || "USD" };
}

// ------------------------------------------------------------------- XML

/**
 * The inside of every <tag>…</tag> in a piece of XML. Tags of the same name must not nest. Each closing tag is
 * looked for once, from its opening tag, and the search stops when there is none, so a feed of tags that never
 * close is read in one pass.
 */
export function xmlAll(xml: string, tag: string): string[] {
  const opens = new RegExp(`<${escapeRegExp(tag)}(?=[\\s>])`, "g");
  const close = `</${tag}>`;
  const found: string[] = [];
  for (let open = opens.exec(xml); open; open = opens.exec(xml)) {
    const inside = xml.indexOf(">", open.index) + 1;
    const end = inside > 0 ? xml.indexOf(close, inside) : -1;
    if (end < 0) break;
    found.push(xml.slice(inside, end));
    opens.lastIndex = end + close.length;
  }
  return found;
}

/**
 * The value of the first <tag>: a CDATA section as written (it is HTML), or
 * plain XML text with its entities decoded. Empty when the tag is missing.
 */
export function xmlText(xml: string, tag: string): string {
  const inner = xmlAll(xml, tag)[0];
  if (inner === undefined) return "";
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(inner);
  return cdata ? (cdata[1] ?? "") : decodeEntities(inner.trim());
}

// ------------------------------------------------------- structured data

/** The schema.org JobPosting a page carries in a JSON-LD block, when it has one. */
export function jobPostingData(html: string): Json | null {
  // Each script's closing tag is looked for once, from its opening tag; the search stops when there is none.
  const opens = /<script\b/gi;
  const closes = /<\/script\s*>/gi;
  for (let open = opens.exec(html); open; open = opens.exec(html)) {
    const inside = html.indexOf(">", open.index) + 1;
    if (inside <= 0) break;
    closes.lastIndex = inside;
    const close = closes.exec(html);
    if (!close) break;
    opens.lastIndex = close.index + close[0].length;
    if (!/\btype\s*=\s*["']?application\/ld\+json\b/i.test(html.slice(open.index, inside))) continue;
    let data: unknown;
    try {
      data = JSON.parse(html.slice(inside, close.index));
    } catch {
      continue;
    }
    const candidates = Array.isArray(data) ? data : [data, ...list(obj(data)["@graph"])];
    for (const item of candidates) {
      if (obj(item)["@type"] === "JobPosting") return obj(item);
    }
  }
  return null;
}

/** The text of one job from the schema.org data on its page. Null when the page has none. */
export function postingText(html: string): JobText | null {
  const posting = jobPostingData(html);
  const description = str(posting?.["description"]);
  if (!posting || description.trim() === "") return null;
  const { text, hadHiddenText } = htmlToText(description);
  const category = posting["industry"] ?? posting["occupationalCategory"];
  return { description: text, hadHiddenText, department: plain(str(category)) || null, postedAt: date(posting["datePosted"]) };
}

/** The hiring company a JobPosting names, and the website it gives for it. */
export function postingOwner(posting: Json | null): { name: string | null; website: string | null } {
  const org = posting?.["hiringOrganization"];
  const name = typeof org === "string" ? org : str(obj(org)["name"]);
  let website = str(obj(org)["sameAs"]) || str(obj(org)["url"]);
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;
  return { name: plain(name) || null, website: /^https?:\/\/[^/\s]+\.[a-z]{2,}/i.test(website) ? website : null };
}

/** A careers page's title without its careers words: "CAREERS AT NVIDIA" → "NVIDIA"; "Acme Careers" → "Acme". */
export function ownerFromTitle(title: string): string | null {
  const name = plain(title)
    .replace(/^\s*(?:careers?|jobs?|work|opportunities)\s+(?:at|with|@)\s+/i, "")
    .replace(/\s*[-|:–]?\s*(?:careers?|jobs?|job board|career site|opportunities)\s*$/i, "")
    .trim();
  return name !== "" && name.length <= 120 ? name : null;
}

/** The whole element that starts at a marker (an attribute inside its opening tag), nested tags of its kind included. */
export function elementAt(html: string, marker: RegExp): string | null {
  const m = marker.exec(html);
  if (!m) return null;
  const start = html.lastIndexOf("<", m.index);
  const name = /^<([a-z0-9]+)/i.exec(html.slice(start))?.[1]?.toLowerCase();
  if (start < 0 || !name) return null;
  // Each tag's end is found with indexOf, and the search stops at a tag that never ends, so this is one pass.
  const tags = new RegExp(`<(/?)${name}\\b`, "gi");
  tags.lastIndex = start;
  let depth = 0;
  for (let t = tags.exec(html); t; t = tags.exec(html)) {
    const end = html.indexOf(">", t.index);
    if (end < 0) return null;
    depth += t[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, end + 1);
    tags.lastIndex = end + 1;
  }
  return null;
}

/** An HTML attribute's value from a tag's text. */
export function attr(tag: string, name: string): string {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return decodeEntities(m?.[1] ?? m?.[2] ?? "");
}

/**
 * The JSON object that follows a marker in a page's script ("pageData = {…}"),
 * read to its matching brace so text inside strings cannot end it early.
 */
export function jsonAfter(text: string, marker: string | RegExp): unknown {
  let index = -1;
  let length = 0;
  if (typeof marker === "string") {
    index = text.indexOf(marker);
    length = marker.length;
  } else {
    const found = marker.exec(text);
    if (found) {
      index = found.index;
      length = found[0].length;
    }
  }
  if (index < 0) return undefined;
  const start = text.indexOf("{", index + length);
  if (start < 0 || /\S/.test(text.slice(index + length, start).replace(/[=:(\s]/g, ""))) return undefined;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}
