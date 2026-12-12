import { BlockList, isIP } from "node:net";

/**
 * Which web addresses Tukole may open. A link it is given or finds on the web is checked here before it is read,
 * and again at each redirect; so is each page its browser opens, and the browser refuses every request to the
 * sites below and to this machine's network. Job boards are read at their own fixed addresses. Every check reads
 * the host through hostOf, so "www.linkedin.com." (a trailing dot reaches the same site) is www.linkedin.com.
 */

/**
 * Sites Tukole never visits, not even to read a posting: it never logs in to or scrapes job aggregators. Each is
 * known on any country's ending (indeed.co.uk, glassdoor.ca), with LinkedIn's image host and its short links.
 */
export const FORBIDDEN_HOST = /(^|\.)((linkedin|indeed|glassdoor|ziprecruiter)\.[a-z.]{2,6}|licdn\.com|lnkd\.in)$/i;
/** Workday's firewall turns automated visits away, so Workday is left alone entirely. */
export const WORKDAY_HOST = /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|workday\.com)$/i;

/**
 * Services that record what a visitor types or does on a page and send it to a third party: session replay
 * (LogRocket, FullStory, Hotjar, Clarity, Mouseflow, Smartlook and others) and form capture (ZoomInfo FormComplete,
 * Marketo, HubSpot's collected forms, Clearbit). Careers pages do run them next to an application form. Tukole's
 * browser loads none of them, scripts included, so nothing typed into a form can reach them. None is needed to
 * fill a form.
 */
export const RECORDER_HOST = new RegExp(
  `(^|\\.)(${[
    // LogRocket: every host its own security-policy guide names
    "logrocket\\.io", "logrocket\\.com", "lr-ingest\\.io", "lr-ingest\\.com", "lr-in\\.com", "lr-in-prod\\.com", "ingest-lr\\.com", "lr-intake\\.com",
    "intake-lr\\.com", "logr-ingest\\.com", "lrkt-in\\.com", "lgrckt-in\\.com", "logr-in\\.com",
    // ZoomInfo (FormComplete, WebSights, Chat) and its script hosts
    "zoominfo\\.com", "zi-scripts\\.com", "zoominfo-cdn\\.com",
    // Marketo (Munchkin tracking and forms)
    "marketo\\.net", "marketo\\.com", "mktoresp\\.com", "mktoweb\\.com", "mktoutil\\.com",
    // FullStory
    "fullstory\\.com",
    // Hotjar, and Contentsquare, which owns it
    "hotjar\\.com", "hotjar\\.io", "contentsquare\\.net", "contentsquare\\.com",
    // Heap
    "heapanalytics\\.com", "heap\\.io", "heap-api\\.com",
    // Microsoft Clarity
    "clarity\\.ms",
    // Other session-replay and heat-map services
    "mouseflow\\.com", "smartlook\\.com", "smartlook\\.cloud", "luckyorange\\.com", "luckyorange\\.net", "crazyegg\\.com", "inspectlet\\.com",
    "quantummetric\\.com", "glassboxdigital\\.io", "glassboxcdn\\.com", "decibelinsight\\.net", "sessioncam\\.com", "userzoom\\.com", "posthog\\.com",
    // Datadog's browser intake, which carries its session replay
    "browser-intake-(?:[a-z0-9]+-)?datadoghq\\.(?:com|eu)",
    // Error trackers and analytics that also record sessions: Sentry's intake, New Relic's browser agent, Amplitude's
    // replay intake, Highlight, OpenReplay, Pendo, Yandex Metrica's Webvisor
    "ingest(?:\\.[a-z0-9-]+)?\\.sentry\\.io", "nr-data\\.net", "api-sr\\.amplitude\\.com", "api-sr\\.eu\\.amplitude\\.com",
    "highlight\\.io", "openreplay\\.com", "pendo\\.io", "mc\\.yandex\\.(?:ru|com)",
    // Form capture: HubSpot collected forms, Clearbit Reveal and forms, 6sense
    "hscollectedforms\\.net", "clearbitjs\\.com", "clearbit\\.com", "6sc\\.co",
  ].join("|")})$`,
  "i",
);

/** A host name in lower case with its trailing dots dropped. */
const tidy = (hostname: string): string => hostname.toLowerCase().replace(/\.+$/, "");

/** The host of an address as every check here reads it: lower case, with no trailing dot. */
export function hostOf(url: URL | string): string {
  return tidy((typeof url === "string" ? new URL(url) : url).hostname);
}

/**
 * The site a host belongs to: its last two labels ("api.kula.ai" is kula.ai's), or three under a country's own
 * second level ("jobs.acme.co.uk" is acme.co.uk's). An IP address, or a name with no dot, is its own site.
 */
export function siteOf(hostname: string): string {
  const host = tidy(hostname);
  if (!host.includes(".") || host.includes(":") || /^[\d.]+$/.test(host)) return host;
  const labels = host.split(".");
  const [second, top] = labels.slice(-2) as [string, string];
  const keep = labels.length >= 3 && top.length === 2 && /^(?:co|com|org|net|ac|gov|edu)$/.test(second) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

/** A page Tukole will not open, or could not read. Its message is said to the user as it is. */
export class NotReadable extends Error {}

/** Addresses that are not on the public internet: this machine, private networks, and ranges set aside. */
const NOT_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) NOT_PUBLIC.addSubnet(network, prefix, "ipv4");
// IPv6: unspecified and loopback (::/96 holds both), NAT64 and 6to4 (they carry an IPv4 address inside), the IETF
// and documentation ranges, unique local, link-local and site-local, and multicast. An IPv4 address written as
// IPv6 (::ffff:10.0.0.1) is checked against the IPv4 ranges by BlockList itself.
for (const [network, prefix] of [
  ["::", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 23], ["2001:db8::", 32], ["2002::", 16],
  ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
] as const) NOT_PUBLIC.addSubnet(network, prefix, "ipv6");

/**
 * Whether an IP address is on the public internet. The one list of private ranges: a link written as an IP is
 * checked against it here, and a name by the addresses it resolves to (web/connect.ts).
 */
export function isPublicAddress(address: string): boolean {
  return isIP(address) !== 0 && !NOT_PUBLIC.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

/**
 * Names that only lead to this machine or a local network: the endings set aside for that (.localhost, .local,
 * .internal, .home.arpa, .test) and the ones home routers and offices use (.lan, .home, .intranet, .corp,
 * .localdomain).
 */
const LOCAL_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|home\.arpa|corp|test)$/;

/**
 * Public names made to lead to any address, this machine's included (127.0.0.1.nip.io, localtest.me). Names are not
 * looked up here, so these are known by name.
 */
const ANY_ADDRESS_NAME = /(^|\.)(nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me|vcap\.me|localhost\.direct|traefik\.me)$/;

/**
 * Whether a host is this machine or on its local network: an IPv4 address that is not public, any address written
 * as IPv6, a name with no dot, a local ending, and the public names that lead to any address.
 */
export function isLocalHost(hostname: string): boolean {
  const host = tidy(hostname);
  const ip = host.replace(/^\[|\]$/g, "");
  if (isIP(ip) === 6) return true;
  if (isIP(ip) === 4) return !isPublicAddress(ip);
  // Digits and dots that are not an address (127.1 before a URL tidies it) are not a public name either.
  if (/^[\d.]+$/.test(host)) return true;
  return !host.includes(".") || host.includes(":") || LOCAL_NAME.test(host) || ANY_ADDRESS_NAME.test(host);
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
  const host = hostOf(u);
  if (FORBIDDEN_HOST.test(host)) throw new NotReadable(`Tukole never opens ${host}. Find the job on the company's own job board instead.`);
  if (WORKDAY_HOST.test(host)) throw new NotReadable("Tukole does not open Workday pages: Workday's firewall turns automated visits away. Apply on the company's Workday page yourself.");
  const loopback = host === "127.0.0.1" || host === "localhost";
  if (loopback && allowLocal && (u.protocol === "http:" || u.protocol === "https:")) return u;
  if (u.protocol !== "https:" || isLocalHost(host)) throw new NotReadable("Tukole opens only public https pages");
  return u;
}
