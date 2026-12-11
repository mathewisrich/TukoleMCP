import { htmlToText } from "../text.ts";
import { date, mentionsRemote, plain, request, xmlAll, xmlText } from "./http.ts";
import type { Board, FeedJob } from "./types.ts";

/**
 * Personio's public XML feed: {slug}.jobs.personio.de/xml (the same board also
 * answers on .com). It lists every job with its text.
 */

export function personioJob(position: string, token: string, host: string): FeedJob {
  const id = xmlText(position, "id");
  const offices = [xmlText(position, "office"), ...xmlAll(xmlAll(position, "additionalOffices")[0] ?? "", "office")]
    .map((o) => plain(o))
    .filter((o, i, all) => o !== "" && all.indexOf(o) === i);
  const location = offices.join("; ");
  const title = plain(xmlText(position, "name"));
  const combined = xmlText(position, "jobDescriptionCombined");
  const html =
    combined ||
    xmlAll(position, "jobDescription")
      .map((part) => `<h3>${xmlText(part, "name")}</h3>${xmlText(part, "value")}`)
      .join("\n");
  const { text, hadHiddenText } = htmlToText(html);
  return {
    externalId: id,
    title,
    url: xmlText(position, "applyUrl") || `https://${token}.${host}/job/${id}`,
    location,
    remote: mentionsRemote(location, title),
    department: plain(xmlText(position, "department")) || null,
    postedAt: date(xmlText(position, "createdAt")),
    description: text,
    hadHiddenText,
    pay: null,
  };
}

export function parsePersonio(xml: string, token: string, host: string): Board | null {
  if (!/<workzag-jobs\b/.test(xml)) return null;
  const positions = xmlAll(xml, "position");
  return {
    companyName: plain(xmlText(positions[0] ?? "", "subcompany")) || null,
    jobs: positions.map((p) => personioJob(p, token, host)).filter((j) => j.externalId !== ""),
  };
}

/**
 * The feed gives each job's text in one language: the board's own by default,
 * English when asked. A job written only in the other language comes without
 * text, so a board with such jobs is read in both and the texts are combined.
 */
export async function readPersonio(token: string, signal: AbortSignal): Promise<Board | null> {
  // The token is the board's subdomain; nothing else may reach the address.
  if (!/^[a-z0-9-]+$/i.test(token)) return null;
  for (const host of ["jobs.personio.de", "jobs.personio.com"]) {
    const page = await request(`https://${token}.${host}/xml`, signal, { accept: "application/xml" });
    if (page.status === 404) continue;
    const board = page.status === 200 ? parsePersonio(page.text, token, host) : null;
    if (!board || board.jobs.every((job) => job.description !== "")) return board;
    const english = await request(`https://${token}.${host}/xml?language=en`, signal, { accept: "application/xml" }).catch(() => null);
    const other = english?.status === 200 ? parsePersonio(english.text, token, host) : null;
    const byId = new Map(other?.jobs.map((job) => [job.externalId, job]));
    const withText = (job: FeedJob): FeedJob => {
      const alternative = byId.get(job.externalId);
      return job.description === "" && alternative && alternative.description !== "" ? alternative : job;
    };
    return { ...board, jobs: board.jobs.map(withText) };
  }
  return null;
}
