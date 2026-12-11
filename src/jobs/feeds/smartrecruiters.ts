import { htmlToText } from "../text.ts";
import { date, getJson, list, mentionsRemote, obj, PartialBoardError, place, str, type Json } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/**
 * SmartRecruiters' public Posting API: api.smartrecruiters.com/v1/companies/{id}/postings,
 * 100 a page. The list has no text; the posting itself has it. The token is the
 * company identifier as it appears in jobs.smartrecruiters.com/{id}.
 */

const PAGE = 100;
const MAX_JOBS = 10_000;
const API = "https://api.smartrecruiters.com/v1/companies";
const POLITE = { gapMs: 250 };

export function smartRecruitersJob(posting: Json, token: string): FeedJob {
  const where = obj(posting["location"]);
  const location = str(where["fullLocation"]) || place(str(where["city"]), str(where["region"]), str(where["country"]).toUpperCase());
  const title = str(posting["name"]);
  const company = str(obj(posting["company"])["identifier"]) || token;
  return {
    externalId: str(posting["id"]),
    title,
    url: `https://jobs.smartrecruiters.com/${company}/${str(posting["id"])}`,
    location,
    remote: where["remote"] === true || mentionsRemote(location, title),
    department: str(obj(posting["department"])["label"]) || str(obj(posting["function"])["label"]) || null,
    postedAt: date(posting["releasedDate"]),
    description: null,
    hadHiddenText: false,
    pay: null,
  };
}

export async function readSmartRecruiters(token: string, signal: AbortSignal): Promise<Board | null> {
  const jobs: FeedJob[] = [];
  let companyName: string | null = null;
  for (let offset = 0; offset < MAX_JOBS; offset += PAGE) {
    const { status, body } = await getJson(`${API}/${encodeURIComponent(token)}/postings?limit=${PAGE}&offset=${offset}`, signal, POLITE);
    const page = obj(body);
    if (status !== 200 || !Array.isArray(page["content"])) {
      if (offset === 0) return null;
      throw new PartialBoardError(`smartrecruiters ${token}: page at ${offset} answered ${status}`);
    }
    const postings = list(page["content"]);
    companyName ??= str(obj(postings[0]?.["company"])["name"]) || null;
    jobs.push(...postings.map((p) => smartRecruitersJob(p, token)).filter((j) => j.externalId !== ""));
    if (postings.length < PAGE || offset + PAGE >= (Number(page["totalFound"]) || 0)) break;
  }
  return { companyName, jobs };
}

const SECTIONS = ["companyDescription", "jobDescription", "qualifications", "additionalInformation"];

export async function smartRecruitersText(token: string, externalId: string, signal: AbortSignal): Promise<JobText | null> {
  const { status, body } = await getJson(`${API}/${encodeURIComponent(token)}/postings/${encodeURIComponent(externalId)}`, signal, POLITE);
  const posting = obj(body);
  const sections = obj(obj(posting["jobAd"])["sections"]);
  if (status !== 200 || Object.keys(sections).length === 0) return null;
  const html = SECTIONS.map((name) => obj(sections[name]))
    .filter((s) => str(s["text"]).trim() !== "")
    .map((s) => `<h3>${str(s["title"])}</h3>${str(s["text"])}`)
    .join("\n");
  const { text, hadHiddenText } = htmlToText(html);
  return {
    description: text,
    hadHiddenText,
    department: str(obj(posting["department"])["label"]) || str(obj(posting["function"])["label"]) || null,
    postedAt: date(posting["releasedDate"]),
  };
}
