import { request } from "../jobs/feeds/http.ts";
import { htmlToText } from "../jobs/text.ts";
import { companyDomain, emailsAt, guessEmail, inferPattern, isRoleAddress, linksInText, nameNear, type PatternFinding } from "./email-pattern.ts";
import { mentionsCompany, profileHits, type ProfileHit } from "./profiles.ts";
import type { SearchResult, WebSearchFn } from "../web/search.ts";
import { FORBIDDEN_HOST, hostOf } from "../safety/addresses.ts";

/**
 * Finding the people behind a job: recruiters and hiring managers, through
 * public web search (Exa or Tavily, with the user's own key), read by code.
 * LinkedIn is never opened and never logged in to: a public profile address
 * that a search result shows is passed on as a link, and nothing more. The
 * company's email pattern is read from addresses it shows on its own public
 * pages; an address made from the pattern for a person is only ever a guess,
 * and says so. Nothing is sent to anyone.
 */

export type FetchText = (url: string, signal: AbortSignal) => Promise<string | null>;

export interface PeopleDeps {
  /** Null when no search key is set. */
  webSearch: WebSearchFn | null;
  /** Reads a public page of the company's own site as text. */
  fetchText: FetchText;
}

export interface Person {
  name: string;
  headline: string;
  kind: "recruiter" | "hiring manager" | "other";
  /** A public profile address from a search result. A link only: Tukole never opens it. */
  profile: string;
  email_guess?: { address: string; note: string };
}

export interface PeopleResult {
  people: Person[];
  /** Other public pages the searches returned, as title and link. */
  pages: { title: string; url: string }[];
  domain: string | null;
  email_pattern: { pattern: string; confidence: PatternFinding["confidence"]; seen_on: string[] } | null;
  /** Team addresses the company shows in public, such as careers@: real, not guesses. */
  public_addresses: string[];
  searches: { query: string; provider: string | null; results: number }[];
  notes: string[];
}

const RECRUITER = /\b(recruit\w*|talent|sourc\w+|people partner|hiring partner|ta (lead|partner|manager))\b/i;
const MANAGER = /\b(engineering manager|head of|director|vp|vice president|cto|chief|founder|co-?founder|lead|manager)\b/i;
const FORMER = /\b(former|ex-|previously|retired|formerly)\b/i;

/** Reads a public page politely, as plain text. Never a site Tukole does not visit. */
export function politeFetchText(allowLocal = false): FetchText {
  return async (url, signal) => {
    try {
      // Public https pages only, redirects included: never LinkedIn and the like, never Workday, never this machine
      // or its network.
      const got = await request(url, signal, { accept: "text/html", checkAddresses: { allowLocal } });
      if (got.status >= 400 || got.challenged) return null;
      return htmlToText(got.text).text;
    } catch {
      return null;
    }
  };
}

/** The searches to run for a company and role. A few, so the user's search allowance lasts. */
export function peopleQueries(company: string, role: string | null): string[] {
  const field = role ? role.replace(/\b(senior|staff|principal|junior|lead|sr\.?|jr\.?|ii|iii|iv)\b/gi, "").replace(/\s+/g, " ").trim() : "";
  return [
    `"${company}" technical recruiter OR "talent acquisition"`,
    field ? `"${company}" ${field} engineering manager OR "head of"` : `"${company}" engineering manager OR "head of engineering"`,
  ];
}

/**
 * A text as the link and address patterns read it: its first 100 KB, without any unbroken run longer than an address
 * or a link can be. A page with one long run of letters cannot then hold the search up.
 */
export function scannable(text: string): string {
  return text
    .slice(0, 100_000)
    .split(/(\s+)/)
    .filter((piece) => piece.length <= 320 || /^\s+$/.test(piece))
    .join("");
}

/**
 * The recruiters and hiring managers at a company, from public search results. `blocked` is the user's current
 * employer and their "Do not contact" list (Profile.blocked): its people and its customers are never contacted, so a
 * person whose headline names one of them is left out, whatever else it says.
 */
export async function findPeople(
  company: string,
  role: string | null,
  options: { domain?: string | null; hints?: readonly string[]; blocked: readonly string[] },
  deps: PeopleDeps,
  signal: AbortSignal,
): Promise<PeopleResult> {
  const notes: string[] = [];
  const searches: PeopleResult["searches"] = [];
  const results: SearchResult[] = [];
  if (!deps.webSearch) {
    notes.push("No web search key is set, so no people were looked up. Set EXA_API_KEY or TAVILY_API_KEY in the server's env (both have free allowances) to find recruiters and hiring managers.");
  } else {
    for (const query of peopleQueries(company, role)) {
      const got = await deps.webSearch(query, signal).catch(() => null);
      searches.push({ query, provider: got?.provider ?? null, results: got?.results.length ?? 0 });
      if (got) results.push(...got.results);
      else notes.push(`the search "${query}" could not be run: every search service is out of searches or failed`);
    }
  }

  // Profile links from the results, read by code. The page behind each is never opened.
  const hits: ProfileHit[] = profileHits(results.map((r) => ({ href: r.url, text: r.title })));
  const people: Person[] = [];
  let atBlocked = 0;
  for (const hit of hits) {
    if (!mentionsCompany(hit, company) || FORMER.test(hit.headline)) continue;
    if (options.blocked.some((name) => mentionsCompany(hit, name))) {
      atBlocked++;
      continue;
    }
    const kind: Person["kind"] = RECRUITER.test(hit.headline) ? "recruiter" : MANAGER.test(hit.headline) ? "hiring manager" : "other";
    people.push({ name: hit.name, headline: hit.headline, kind, profile: hit.url });
  }
  if (atBlocked > 0) notes.push(`${atBlocked} ${atBlocked === 1 ? "person was" : "people were"} left out: their headline names the user's current employer or a company on their "Do not contact" list.`);
  people.sort((a, b) => ["recruiter", "hiring manager", "other"].indexOf(a.kind) - ["recruiter", "hiring manager", "other"].indexOf(b.kind));
  const pages = results
    .filter((r) => {
      try {
        return !FORBIDDEN_HOST.test(hostOf(r.url));
      } catch {
        return false;
      }
    })
    .slice(0, 8)
    .map((r) => ({ title: r.title.slice(0, 160), url: r.url }));

  // The company's own domain, then the addresses its own public pages show. Every text is cut first (scannable).
  const hints = (options.hints ?? []).map(scannable);
  const domain = options.domain?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "") || companyDomain(company, [...hints.flatMap(linksInText), ...results.map((r) => r.url)]);
  let pattern: PeopleResult["email_pattern"] = null;
  const publicAddresses = new Set<string>();
  if (!domain) {
    notes.push("The company's own web address was not found, so no email pattern was read. Give company_domain (such as acme.com) to read it.");
  } else {
    const samples: { email: string; name: string | null }[] = [];
    const seenOn = new Map<string, string>();
    const texts: [string, string][] = hints.map((h, i) => [`the job posting${i ? ` ${i + 1}` : ""}`, h]);
    for (const path of ["", "/about", "/contact", "/team", "/careers"]) {
      const url = `https://${domain}${path}`;
      const text = await deps.fetchText(url, signal);
      if (text) texts.push([url, scannable(text)]);
    }
    for (const [where, text] of texts) {
      for (const email of emailsAt(text, domain)) {
        if (isRoleAddress(email)) {
          publicAddresses.add(email);
          continue;
        }
        samples.push({ email, name: nameNear(text, email) });
        seenOn.set(email, where);
      }
    }
    const found = inferPattern(samples);
    if (found) {
      pattern = { pattern: `${found.pattern}@${domain}`, confidence: found.confidence, seen_on: [...new Set(found.evidence.map((e) => seenOn.get(e.email) ?? "a public page"))] };
      for (const person of people) {
        const address = guessEmail(person.name, found.pattern, domain);
        if (address) person.email_guess = { address, note: `a GUESS from the pattern ${found.pattern}@${domain} (${found.confidence} confidence), never checked; the user decides whether to use it` };
      }
    } else {
      notes.push(`No personal addresses were found on ${domain}'s own public pages, so its email pattern is not known. No address is guessed without one.`);
    }
  }
  if (deps.webSearch && people.length === 0) notes.push("The searches returned no public profile that names this company with a recruiting or hiring role.");
  return { people: people.slice(0, 10), pages, domain, email_pattern: pattern, public_addresses: [...publicAddresses], searches, notes };
}
