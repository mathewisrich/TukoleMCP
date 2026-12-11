/**
 * Which web addresses Tukole may open. A link it is given or finds on the web is checked here before it is read,
 * and again at each redirect; so is each page its browser opens, and the browser refuses every request to the
 * sites below and to this machine's network. Job boards are read at their own fixed addresses.
 */

/** Sites Tukole never visits, not even to read a posting: it never logs in to or scrapes job aggregators. */
export const FORBIDDEN_HOST = /(^|\.)(linkedin\.com|licdn\.com|indeed\.com|indeed\.net|glassdoor\.com|ziprecruiter\.com)$/i;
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

/**
 * The site a host belongs to: its last two labels ("api.kula.ai" is kula.ai's), or three under a country's own
 * second level ("jobs.acme.co.uk" is acme.co.uk's). An IP address, or a name with no dot, is its own site.
 */
export function siteOf(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.includes(":") || /^[\d.]+$/.test(host)) return host;
  const labels = host.split(".");
  const [second, top] = labels.slice(-2) as [string, string];
  const keep = labels.length >= 3 && top.length === 2 && /^(?:co|com|org|net|ac|gov|edu)$/.test(second) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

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
