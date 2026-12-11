/**
 * Which web addresses Tukole may open. A link it is given or finds on the web is checked here before it is read,
 * and again at each redirect; so is each page its browser opens, and the browser refuses every request to the
 * sites below and to this machine's network. Job boards are read at their own fixed addresses.
 */

/** Sites Tukole never visits, not even to read a posting: it never logs in to or scrapes job aggregators. */
export const FORBIDDEN_HOST = /(^|\.)(linkedin\.com|licdn\.com|indeed\.com|indeed\.net|glassdoor\.com|ziprecruiter\.com)$/i;
/** Workday's firewall turns automated visits away, so Workday is left alone entirely. */
export const WORKDAY_HOST = /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|workday\.com)$/i;

/** A page Tukole will not open, or could not read. Its message is said to the user as it is. */
export class NotReadable extends Error {}

/**
 * Whether a host is this machine or on its local network: loopback, private and link-local addresses, any IPv6
 * address, and names that only resolve locally (no dot, .local, .internal, .localhost).
 */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || !host.includes(".") || host.includes(":") ||
    /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host)
  );
}

/**
 * Whether Tukole may open an address: public https pages only; a page on this machine (127.0.0.1) only when
 * local pages are allowed, which only the tests do. Never LinkedIn, Indeed, Glassdoor or ZipRecruiter, never Workday.
 */
export function checkAddress(url: string, allowLocal: boolean): URL {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    throw new NotReadable(`"${url}" is not a web address`);
  }
  const host = u.hostname.toLowerCase();
  if (FORBIDDEN_HOST.test(host)) throw new NotReadable(`Tukole never opens ${host}. Find the job on the company's own job board instead.`);
  if (WORKDAY_HOST.test(host)) throw new NotReadable("Tukole does not open Workday pages: Workday's firewall turns automated visits away. Apply on the company's Workday page yourself.");
  const loopback = host === "127.0.0.1" || host === "localhost";
  if (loopback && allowLocal && (u.protocol === "http:" || u.protocol === "https:")) return u;
  if (u.protocol !== "https:" || isLocalHost(host)) throw new NotReadable("Tukole opens only public https pages");
  return u;
}
