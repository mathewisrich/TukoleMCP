import type { Page, Route } from "playwright-core";
import { siteOf } from "../safety/addresses.ts";
import { showsPrivate } from "../safety/privacy.ts";

/**
 * The network half of the hold Tukole keeps on a form while it fills it (holdingSubmits, forms.ts, is the other
 * half: it stops the browser's own ways to send a form). A page script can send what a form holds without any of
 * those, with fetch, XMLHttpRequest or sendBeacon, when a click lands: Kula's "Apply for this position" is a
 * type="button" that does. So while a hold is on, every request from the page that is not a GET, HEAD or OPTIONS
 * and goes to the form's own site is stopped, unless it only reads, saves one answer, or uploads a file on its own
 * (heldBack, below). Each one stopped is kept, for the fill to report.
 *
 * What it does not stop: a request to another site (a captcha's check, an analytics beacon, a file going to cloud
 * storage), since a form's own send goes to its own site; a WebSocket message; and a send a script makes more than
 * HOLD_AFTER_MS after the last press. A service worker's requests go round it, so Tukole's browser blocks service
 * workers; a dedicated worker's go through it. What it may stop that it need not: a job system other than Ashby
 * that saves each answer to its server as it is typed. Its save is stopped and listed in the fill's report; the
 * page still shows the answer, but whether that system's own send at submit carries it is up to the system.
 */

/** How long a hold stays on after its last step: a send a press starts reaches the guard a moment after the press returns. */
export const HOLD_AFTER_MS = 500;

/** What is looked at in one request. */
export interface RequestFacts {
  method: string;
  url: string;
  /** The content-type header, or "". */
  contentType: string;
  /** The start of the body as text (a file's bytes are not in it), or "". */
  body: string;
}

/** One request a hold stopped. */
export interface HeldSend {
  method: string;
  /** Where it was going, without its query, which can carry answers. */
  url: string;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** How much of a body is read: a form's fields come first, before any file. */
const BODY_CHARS = 64 * 1024;
/** Content types of a file on its own: a resume as a document, or an image. */
const FILE_TYPE = /^(?:application\/(?:pdf|octet-stream|msword|rtf|zip|vnd\.openxmlformats|vnd\.ms-|vnd\.oasis)|image\/)/i;
/**
 * The last part of an address that loads a list's choices: Kula's and SmartRecruiters' search boxes load theirs by
 * POST. Only the last part is read: "/careers/search/apply" sends, whatever comes before it.
 */
const LOADS_CHOICES = /(?:^|[_-])(?:autocomplete|typeahead|suggest\w*|search\w*|lookup|options|choices|locations?|places)(?:$|[_.-])/i;
/** Words in a GraphQL operation's name that say it writes. */
const WRITE_WORDS = new Set(["submit", "save", "set", "create", "update", "upload", "apply", "delete", "send", "finish", "complete"]);

/** The name a GraphQL body gives the operation it runs ("operationName"), or null. */
const bodyOperation = (body: string): string | null => /"operationName"\s*:\s*"([^"]{1,160})"/.exec(body)?.[1] ?? null;

/** Every name a GraphQL request gives its operation: in its address (?op=) and in its body. They need not agree. */
function operationNames(url: URL, body: string): string[] {
  return [url.searchParams.get("op"), bodyOperation(body)].filter((name) => name !== null);
}

/** Whether a GraphQL operation's name says it writes, word by word: "ApiSetFormValue" does, "ApiApplicationFormDefinition" does not. */
function writesByName(name: string): boolean {
  const words = name
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return words.some((w) => WRITE_WORDS.has(w));
}

/** A GraphQL body that only reads: a query, never a mutation, under a name that does not say it writes. */
function readsGraphql(url: URL, body: string): boolean {
  if (!/"query"\s*:\s*"\s*(?:query\b|\{)/.test(body) || /\bmutation\b/.test(body)) return false;
  return !operationNames(url, body).some(writesByName);
}

/**
 * Ashby saves each answer to its server as it is put in, one request per field, while the form is open: the
 * operation ApiSetFormValue on its GraphQL address. It saves the answer the page shows; it does not send the
 * application, which is a separate operation at submit. Stopping it would leave Ashby's copy of the form behind
 * the page. The body must name that operation, since the body's name is the one the server runs; a different
 * name in the address does not pass for it.
 */
function ashbySavesAnswer(url: URL, body: string): boolean {
  return (
    /(^|\.)ashbyhq\.com$/i.test(url.hostname) &&
    url.pathname === "/api/non-user-graphql" &&
    bodyOperation(body) === "ApiSetFormValue" &&
    operationNames(url, body).every((name) => name === "ApiSetFormValue")
  );
}

/**
 * A file sent on its own: a body that is the file, or a multipart body whose every part is a document or an image.
 * Attaching the resume uploads it at once on some job systems (Lever and Rippling read it to fill the form). A form
 * sent whole has its answers as text parts beside the file, so it is not one of these.
 */
function fileOnItsOwn(contentType: string, body: string): boolean {
  if (FILE_TYPE.test(contentType) || body.startsWith("%PDF-")) return true;
  if (!/^multipart\/form-data/i.test(contentType)) return false;
  const parts = body.split(/\r\n(?=content-disposition:)/i).slice(1);
  // A Blob put in a form with no name of its own is called "blob": that is data packed as a file, not a file.
  const isFile = (part: string): boolean =>
    /^content-disposition:[^\r\n]*\bfilename="(?!blob")[^"]/i.test(part) && FILE_TYPE.test(/\r\ncontent-type:\s*([^\r\n]+)/i.exec(part)?.[1] ?? "");
  return parts.length > 0 && parts.every(isFile);
}

/**
 * Why a request made while a hold is on is stopped, or null when it may go. `formSites` are the sites of the form's
 * frame and of the page around it.
 */
export function heldBack(request: RequestFacts, formSites: ReadonlySet<string>): string | null {
  const method = request.method.toUpperCase();
  if (SAFE_METHODS.has(method)) return null;
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return `a ${method} to an address that cannot be read`;
  }
  // A blob: or data: address never leaves the page.
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!formSites.has(siteOf(url.hostname))) return null;
  const { body, contentType } = request;
  if (ashbySavesAnswer(url, body) || readsGraphql(url, body) || fileOnItsOwn(contentType, body)) return null;
  const lastPart = url.pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  if (LOADS_CHOICES.test(lastPart) && !/^multipart\//i.test(contentType) && !/\bmutation\b/.test(body)) return null;
  return `a ${method} to the form's own site while Tukole was filling it`;
}

interface Hold {
  depth: number;
  sites: Set<string>;
  held: HeldSend[];
}

const holds = new WeakMap<Page, Hold>();
/** Pages the guard is installed on. It stays for the page's life and does nothing while no hold is on. */
const guarded = new WeakSet<Page>();

const siteOfUrl = (url: string): string | null => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? siteOf(u.hostname) : null;
  } catch {
    return null;
  }
};

async function decide(page: Page, route: Route): Promise<void> {
  const hold = holds.get(page);
  if (!hold || hold.depth === 0) return route.fallback();
  const request = route.request();
  const facts: RequestFacts = {
    method: request.method(),
    url: request.url(),
    contentType: request.headers()["content-type"] ?? "",
    body: request.postDataBuffer()?.subarray(0, BODY_CHARS).toString("latin1") ?? "",
  };
  if (heldBack(facts, hold.sites) === null) return route.fallback();
  hold.held.push({ method: facts.method.toUpperCase(), url: facts.url.split(/[?#]/)[0] ?? "" });
  return route.abort("blockedbyclient");
}

/** Starts holding the page's sends to the site of the form at `formUrl`, and to the page's own. Holds nest. */
export async function holdSends(page: Page, formUrl: string): Promise<void> {
  if (!guarded.has(page)) {
    guarded.add(page);
    // A request is never left waiting: if deciding fails, it goes on to the browser's other rules.
    await page.route("**/*", (route) => decide(page, route).catch(() => route.fallback().catch(() => undefined))).catch(() => guarded.delete(page));
  }
  const hold = holds.get(page) ?? { depth: 0, sites: new Set<string>(), held: [] };
  hold.depth++;
  for (const url of [formUrl, page.mainFrame().url()]) {
    const site = siteOfUrl(url);
    if (site) hold.sites.add(site);
  }
  holds.set(page, hold);
}

/** Whether the hold about to end is the last one on the page. */
export function lastHold(page: Page): boolean {
  return (holds.get(page)?.depth ?? 0) <= 1;
}

/** Ends one hold. When the last one ends, the page sends as it likes again. */
export function letSendsGo(page: Page): void {
  const hold = holds.get(page);
  if (!hold || hold.depth === 0) return;
  hold.depth--;
  if (hold.depth === 0) hold.sites.clear();
}

/** Every send stopped on the page so far, oldest first. */
export function heldSends(page: Page): HeldSend[] {
  return [...(holds.get(page)?.held ?? [])];
}

/**
 * A stopped send as the fill reports it to the chat: its method and address, or its method alone when the address
 * carries one of the user's answers (a page that saves "/answers/gender/Female" as it is picked). Answers are kept
 * out of the address with its query already; a page can put them in its path or its host name too.
 */
export function describeSend(send: HeldSend, answers: readonly string[]): string {
  let address = send.url;
  try {
    address = decodeURIComponent(send.url);
  } catch {
    // Not encoded, or badly encoded: looked at as it is.
  }
  const values = answers.map((answer) => answer.trim()).filter((answer) => answer.length >= 3);
  return showsPrivate(address, values) ? `${send.method} (its address carries one of the user's answers, so it is not shown)` : `${send.method} ${send.url}`;
}
