import { htmlToText } from "../text.ts";
import { date, mentionsRemote, PartialBoardError, place, plain, request, xmlAll, xmlText } from "./http.ts";
import type { Board, FeedJob } from "./types.ts";

/**
 * Teamtailor's public RSS feed: {slug}.teamtailor.com/jobs.rss. Each item has
 * the job's text, its places, its department and whether it is remote. A
 * company on its own domain still answers on its Teamtailor address.
 */

export function teamtailorJob(item: string): FeedJob {
  const link = xmlText(item, "link");
  const places = xmlAll(item, "tt:location").map(
    (where) => plain(xmlText(where, "tt:name")) || place(plain(xmlText(where, "tt:city")), plain(xmlText(where, "tt:country"))),
  );
  const location = places.filter((p, i, all) => p !== "" && all.indexOf(p) === i).join("; ");
  const title = plain(xmlText(item, "title"));
  // The description is HTML written as escaped XML text; xmlText has already undone the escaping.
  const { text, hadHiddenText } = htmlToText(xmlText(item, "description"));
  const remoteStatus = xmlText(item, "remoteStatus").toLowerCase();
  return {
    externalId: xmlText(item, "guid") || /\/jobs\/(\d+)/.exec(link)?.[1] || link,
    title,
    url: link,
    location,
    remote: remoteStatus === "fully" || remoteStatus === "remote" || mentionsRemote(location, title),
    department: plain(xmlText(item, "tt:department")) || null,
    postedAt: date(xmlText(item, "pubDate")),
    description: text,
    hadHiddenText,
    pay: null,
  };
}

export function parseTeamtailor(xml: string): Board | null {
  if (!/<rss\b/.test(xml)) return null;
  const channel = xmlAll(xml, "channel")[0] ?? "";
  const items = xmlAll(xml, "item");
  // The channel's own title comes before the first item.
  const head = channel.split("<item")[0] ?? "";
  return {
    companyName: plain(xmlText(items[0] ?? "", "company_name")) || plain(xmlText(head, "title")) || null,
    jobs: items.map(teamtailorJob).filter((j) => j.externalId !== "" && j.title !== ""),
  };
}

/** The feed gives at most 100 items at a time; "offset" moves through the rest. */
const PAGE = 100;
const MAX_PAGES = 50;

export async function readTeamtailor(token: string, signal: AbortSignal): Promise<Board | null> {
  // The token is the board's subdomain, with its region when it has one ("acme" or "acme.na"); nothing else may reach the address.
  if (!/^[a-z0-9-]+(?:\.[a-z]{2})?$/i.test(token)) return null;
  let board: Board | null = null;
  const jobs = new Map<string, FeedJob>();
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = await request(`https://${token}.teamtailor.com/jobs.rss?per_page=${PAGE}&offset=${page * PAGE}`, signal, {
      accept: "application/rss+xml",
    });
    const read = answer.status === 200 ? parseTeamtailor(answer.text) : null;
    if (!read) {
      if (page === 0) return null;
      throw new PartialBoardError(`teamtailor ${token}: page ${page} answered ${answer.status}`);
    }
    board ??= read;
    const before = jobs.size;
    for (const job of read.jobs) jobs.set(job.externalId, job);
    // A full page is counted in the feed's items, not the jobs kept from them: an item without a title must not end the read early.
    if (xmlAll(answer.text, "item").length < PAGE || jobs.size === before) break;
  }
  return board ? { companyName: board.companyName, jobs: [...jobs.values()] } : null;
}
