import { withoutAccents } from "../strings.ts";

/**
 * A company's public email pattern, read by code from addresses the company itself shows in public (its own
 * pages, public search results). An address made from the pattern for a named person is only ever a guess and
 * is labelled as one: Tukole never sends to it, never checks it by sending mail, and never looks for private
 * addresses.
 */

export const PATTERNS = ["first.last", "first", "flast", "firstlast", "f.last", "first_last", "first-last", "firstl", "last", "last.first", "lastf"] as const;
export type EmailPattern = (typeof PATTERNS)[number];

/** Addresses that belong to a team or a role, not to a person. */
const ROLE_ADDRESS =
  /^(careers?|jobs?|recruit(?:ing|ers?|ment)?|talent|hiring|apply|applications?|people|hr|hello|hi|hey|info|contact|press|media|news|pr|support|help|team|sales|admin|office|privacy|security|legal|compliance|billing|accounts?|finance|partners?|partnerships|marketing|founders?|ceo|cto|noreply|no-reply|donotreply|invest(?:ors)?|ir|events?|community|feedback|abuse|webmaster|dev|developers?|engineering|ops|operations|all|general|enquiries|inquiries)$/i;

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/** The addresses at a domain (or one of its subdomains) in a text, lowercased, each once. */
export function emailsAt(text: string, domain: string): string[] {
  const wanted = domain.toLowerCase().replace(/^www\./, "");
  const out = new Set<string>();
  for (const found of text.match(EMAIL) ?? []) {
    const email = found.toLowerCase().replace(/^mailto:/, "").replace(/[.]+$/, "");
    const host = email.split("@")[1] ?? "";
    if (host === wanted || host.endsWith(`.${wanted}`)) out.add(email);
  }
  return [...out];
}

export function isRoleAddress(email: string): boolean {
  const local = (email.split("@")[0] ?? "").replace(/\+.*$/, "");
  return ROLE_ADDRESS.test(local);
}

const nameLetters = (text: string): string => withoutAccents(text).toLowerCase().replace(/[^a-z]/g, "");

/** A person's first and last name, as letters only. Null for a name of one word. */
export function nameParts(name: string): { first: string; last: string } | null {
  const words = name
    .replace(/\(.*?\)|,.*$/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/[.'’]/g, ""))
    .filter((w) => w.length > 1 && !/^(dr|mr|mrs|ms|jr|sr|ii|iii|phd|mba)$/i.test(w));
  if (words.length < 2) return null;
  const first = nameLetters(words[0]!);
  const last = nameLetters(words.at(-1)!);
  return first.length >= 2 && last.length >= 2 ? { first, last } : null;
}

/** The part before the @ that a pattern makes for a person. */
export function localFor(pattern: EmailPattern, first: string, last: string): string {
  switch (pattern) {
    case "first.last": return `${first}.${last}`;
    case "first": return first;
    case "flast": return `${first[0]}${last}`;
    case "firstlast": return `${first}${last}`;
    case "f.last": return `${first[0]}.${last}`;
    case "first_last": return `${first}_${last}`;
    case "first-last": return `${first}-${last}`;
    case "firstl": return `${first}${last[0]}`;
    case "last": return last;
    case "last.first": return `${last}.${first}`;
    case "lastf": return `${last}${first[0]}`;
  }
}

/** Which pattern an address follows for a named person, or null when none fits. */
export function patternOf(email: string, name: string): EmailPattern | null {
  const parts = nameParts(name);
  if (!parts) return null;
  const local = (email.split("@")[0] ?? "").toLowerCase().replace(/\+.*$/, "");
  return PATTERNS.find((p) => localFor(p, parts.first, parts.last) === local) ?? null;
}

/** A name written just before an address on a page ("Jane Doe, jane@acme.com"), when the address fits it. */
export function nameNear(text: string, email: string): string | null {
  const at = text.toLowerCase().indexOf(email.toLowerCase());
  if (at < 0) return null;
  const before = text.slice(Math.max(0, at - 90), at);
  const candidates = before.match(/\b[A-Z][a-zA-Z'’-]+(?:\s+[A-Z]\.?)?\s+[A-Z][a-zA-Z'’-]+\b/g) ?? [];
  for (const name of candidates.reverse()) if (patternOf(email, name)) return name;
  return null;
}

export interface PatternFinding {
  pattern: EmailPattern;
  /** The public addresses it was read from, each with the name it fits when one was known. */
  evidence: { email: string; name: string | null }[];
  /** high: two or more named addresses agree. medium: one named address. low: the shape of an address alone. */
  confidence: "high" | "medium" | "low";
}

/** The pattern most of a company's public personal addresses follow, or null when there are none. */
export function inferPattern(samples: readonly { email: string; name: string | null }[]): PatternFinding | null {
  const named = new Map<EmailPattern, { email: string; name: string }[]>();
  const shaped = new Map<EmailPattern, { email: string; name: null }[]>();
  for (const s of samples) {
    if (isRoleAddress(s.email)) continue;
    const pattern = s.name ? patternOf(s.email, s.name) : null;
    if (pattern && s.name) {
      named.set(pattern, [...(named.get(pattern) ?? []), { email: s.email, name: s.name }]);
      continue;
    }
    // With no name, only an address with a dot, an underscore or a dash between two words shows its shape.
    const local = s.email.split("@")[0] ?? "";
    const shape: EmailPattern | null = /^[a-z]{2,}\.[a-z]{2,}$/.test(local) ? "first.last" : /^[a-z]{2,}_[a-z]{2,}$/.test(local) ? "first_last" : /^[a-z]{2,}-[a-z]{2,}$/.test(local) ? "first-last" : /^[a-z]\.[a-z]{2,}$/.test(local) ? "f.last" : null;
    if (shape) shaped.set(shape, [...(shaped.get(shape) ?? []), { email: s.email, name: null }]);
  }
  const top = <T>(map: Map<EmailPattern, T[]>): [EmailPattern, T[]] | null => [...map].sort((a, b) => b[1].length - a[1].length)[0] ?? null;
  const best = top(named);
  if (best) return { pattern: best[0], evidence: best[1], confidence: best[1].length >= 2 ? "high" : "medium" };
  const shape = top(shaped);
  return shape ? { pattern: shape[0], evidence: shape[1], confidence: "low" } : null;
}

/** An address made from the pattern for a person. Only ever a guess. Null when the name has no first and last part. */
export function guessEmail(name: string, pattern: EmailPattern, domain: string): string | null {
  const parts = nameParts(name);
  return parts ? `${localFor(pattern, parts.first, parts.last)}@${domain}` : null;
}

/** Sites that are never a company's own. */
const NOT_THE_COMPANY =
  /(^|\.)(linkedin|glassdoor|indeed|ziprecruiter|crunchbase|wikipedia|greenhouse|lever|ashbyhq|workable|myworkdayjobs|workday|smartrecruiters|bamboohr|rippling|twitter|x|facebook|instagram|youtube|tiktok|github|medium|substack|bloomberg|pitchbook|zoominfo|rocketreach|apollo|signalhire|contactout|lusha|hunter|leadiq|builtin|wellfound|angel|ycombinator|techcrunch|forbes|reuters|cnbc|businessinsider|google|apple|microsoft|amazon|reddit|quora|yelp|bbb|dnb|owler|craft|cbinsights|tracxn|levels|comparably|theorg|clearbit|producthunt|g2|capterra|trustpilot)\.[a-z.]+$/i;

/** The part of a host that is registered: "acme.com" from "www.jobs.acme.com", "acme.co.uk" from "www.acme.co.uk". */
export function registrable(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  if (labels.length <= 2) return labels.join(".");
  const second = labels.at(-2)!;
  const take = labels.at(-1)!.length === 2 && /^(co|com|org|net|ac|gov|ltd)$/.test(second) ? 3 : 2;
  return labels.slice(-take).join(".");
}

const companyWords = (company: string): string[] => {
  const words = company
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^(inc|llc|ltd|the|labs?|technologies|technology|hq|corp|corporation|company|group|holdings)$/.test(w));
  return [...new Set([words.join(""), ...words])].filter((w) => w.length >= 3);
};

/** True when a host's own name carries the company's name ("acme.com", "getacme.com", "acmehq.io" for Acme). */
export function hostFits(host: string, company: string): boolean {
  const name = registrable(host).split(".")[0] ?? "";
  return companyWords(company).some((w) => name.includes(w));
}

/** The company's own domain among a list of links (search results, or addresses in its posting), or null. */
export function companyDomain(company: string, urls: readonly string[]): string | null {
  for (const url of urls) {
    let host: string;
    try {
      host = new URL(url.trim()).hostname.toLowerCase();
    } catch {
      continue;
    }
    const domain = registrable(host);
    if (NOT_THE_COMPANY.test(domain) || !hostFits(host, company)) continue;
    return domain;
  }
  return null;
}

/** Web addresses and bare domains written in a text ("Visit acme.com", "https://www.acme.com/about"), as links. */
export function linksInText(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.match(/\bhttps?:\/\/[^\s)"'<>]+/gi) ?? []) out.add(m);
  for (const m of text.match(/\b(?:www\.)?[a-z0-9-]{2,}\.(?:com|io|ai|co|org|net|dev|app|tech|so|xyz|us|co\.uk)\b/gi) ?? []) out.add(`https://${m}`);
  for (const m of text.match(EMAIL) ?? []) out.add(`https://${m.split("@")[1]}`);
  return [...out];
}
