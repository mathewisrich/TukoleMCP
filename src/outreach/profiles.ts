import { withoutAccents } from "../strings.ts";

/**
 * Finding people's public profile pages in web search results. The matching
 * is done by code, by rule: LinkedIn itself is never opened, only the search
 * results are read.
 */

export interface PageLink {
  href: string;
  text: string;
}

export interface ProfileHit {
  /** The profile's address, without tracking parts. */
  url: string;
  /** The person's name, as the search result shows it. */
  name: string;
  /** The rest of the result's headline: usually their title and company. */
  headline: string;
}

const PROFILE = /^https:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([A-Za-z0-9%_-]+)\/?(?:[?#].*)?$/i;

/** Reads the LinkedIn profile results out of a search page's links. Each profile once, in the order shown. */
export function profileHits(links: readonly PageLink[]): ProfileHit[] {
  const hits = new Map<string, ProfileHit>();
  for (const link of links) {
    const match = PROFILE.exec(link.href.trim());
    if (!match) continue;
    const url = `https://www.linkedin.com/in/${match[1]}`;
    // The link's text starts with the site's breadcrumb ("LinkedIn linkedin.com › in › slug"), then the headline.
    const headline = link.text
      .replace(/\s+/g, " ")
      .replace(/^.*?linkedin\.com\s*›\s*in\s*›\s*\S+\s*/i, "")
      .replace(/\s*[|·-]\s*LinkedIn\s*$/i, "")
      .trim();
    if (headline.length < 3) continue;
    const [name, ...rest] = headline.split(/\s+[-–—|]\s+/);
    const hit = { url, name: (name ?? "").trim(), headline: rest.join(" - ").trim() };
    const before = hits.get(url);
    if (!before || hit.headline.length > before.headline.length) hits.set(url, hit);
  }
  return [...hits.values()].filter((h) => /^[\p{L}][\p{L}.'’ -]{2,60}$/u.test(h.name));
}

const norm = (text: string): string => withoutAccents(text).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/** True when a result's headline names the company. */
export function mentionsCompany(hit: ProfileHit, company: string): boolean {
  const wanted = norm(company).replace(/\b(inc|llc|ltd|labs|technologies|hq)\b/g, "").trim();
  return wanted.length >= 2 && new RegExp(`(?<![a-z0-9])${wanted.replace(/ /g, "\\s*")}(?![a-z0-9])`).test(norm(hit.headline));
}

/**
 * The profile that belongs to a named person at a company: the result's name
 * must be that person's name and its headline must name the company. When no
 * result, or more than one, fits, nothing is returned: a wrong profile is
 * worse than none.
 */
export function profileFor(person: string, company: string, hits: readonly ProfileHit[]): ProfileHit | null {
  const wanted = norm(person).split(" ").filter((part) => part.length > 1);
  if (wanted.length < 2) return null;
  const fits = hits.filter((hit) => {
    const got = norm(hit.name).split(" ");
    return wanted.every((part) => got.includes(part)) && mentionsCompany(hit, company);
  });
  return fits.length === 1 ? fits[0]! : null;
}
