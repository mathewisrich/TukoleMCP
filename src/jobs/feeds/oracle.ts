import { htmlToText } from "../text.ts";
import { date, getJson, list, mentionsRemote, obj, PartialBoardError, place, plain, str, type Json } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/**
 * Oracle Recruiting Cloud. Every Candidate Experience site answers the same
 * read-only search its own page uses:
 * {pod}.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions,
 * up to 200 jobs a page, with the total in TotalJobsCount. The list has a
 * short summary only; one more request per job fetches its text.
 *
 * A board's token is "{pod}.fa[.{region}]/{site}": the site's host without
 * ".oraclecloud.com", and its site number or name ("jpmc.fa/CX_1001",
 * "iaziqy.fa.ocs/UberCareers"). The search takes either, in any case.
 */

const PAGE = 200;
/** Enough for the largest sites seen (JPMorgan Chase has about 6,200), bounded so one board cannot run for ever. */
const MAX_JOBS = 20_000;
const POLITE = { gapMs: 500 };

export interface OracleSite {
  /** https://{pod}.oraclecloud.com */
  host: string;
  site: string;
}

export function oracleSite(token: string): OracleSite | null {
  const m = /^([a-z0-9-]+\.fa(?:\.[a-z0-9-]+)*)\/([A-Za-z0-9][A-Za-z0-9_-]{0,59})$/i.exec(token.trim());
  return m ? { host: `https://${m[1]!.toLowerCase()}.oraclecloud.com`, site: m[2]! } : null;
}

const API = "hcmRestApi/resources/latest";

export function oracleSearchUrl(s: OracleSite, offset: number, limit = PAGE): string {
  return `${s.host}/${API}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations` +
    `&finder=findReqs;siteNumber=${encodeURIComponent(s.site)},facetsList=NONE,limit=${limit},offset=${offset},sortBy=POSTING_DATES_DESC`;
}

/** "ORA_REMOTE" or "Remote" in the workplace type marks a remote job. */
const remoteType = (row: Json): boolean => /remote/i.test(`${str(row["WorkplaceTypeCode"])} ${str(row["WorkplaceType"])}`);

export function oracleJob(row: Json, s: OracleSite): FeedJob | null {
  const id = str(row["Id"]);
  const title = plain(str(row["Title"]));
  if (id === "" || title === "") return null;
  const others = list(row["secondaryLocations"]).map((l) => plain(str(l["Name"]))).filter(Boolean);
  const primary = plain(str(row["PrimaryLocation"]));
  const location = place(primary, ...others.slice(0, 3)) + (others.length > 3 ? ` (+${others.length - 3} more)` : "");
  return {
    externalId: id,
    title,
    url: `${s.host}/hcmUI/CandidateExperience/en/sites/${s.site}/job/${encodeURIComponent(id)}`,
    location,
    remote: remoteType(row) || mentionsRemote(location, title),
    department: plain(str(row["JobFamily"])) || plain(str(row["JobFunction"])) || null,
    postedAt: date(row["PostedDate"]),
    description: null,
    hadHiddenText: false,
    pay: null,
  };
}

/** The search's one result: its total and this page of jobs. Null when the reply is not Oracle's search. */
export function parseOracleSearch(body: unknown): { total: number; rows: Json[] } | null {
  const first = list(obj(body)["items"])[0];
  const total = first?.["TotalJobsCount"];
  if (!first || typeof total !== "number") return null;
  return { total, rows: list(first["requisitionList"]) };
}

export async function readOracle(token: string, signal: AbortSignal): Promise<Board | null> {
  const s = oracleSite(token);
  if (!s) return null;
  const jobs = new Map<string, FeedJob>();
  for (let offset = 0; offset < MAX_JOBS; offset += PAGE) {
    const { status, body } = await getJson(oracleSearchUrl(s, offset), signal, POLITE);
    const page = status === 200 ? parseOracleSearch(body) : null;
    if (!page) {
      if (offset === 0) return null;
      throw new PartialBoardError(`oracle ${token}: page at ${offset} answered ${status}`);
    }
    for (const row of page.rows) {
      const job = oracleJob(row, s);
      if (job) jobs.set(job.externalId, job);
    }
    if (page.rows.length < PAGE || offset + PAGE >= page.total) return { companyName: null, jobs: [...jobs.values()] };
  }
  throw new PartialBoardError(`oracle ${token}: more than ${MAX_JOBS} jobs, so it is not read; part of a board would close the jobs it left out`);
}

/** A job's text: its description, responsibilities and qualifications, from the job itself. */
export async function oracleText(token: string, externalId: string, signal: AbortSignal): Promise<JobText | null> {
  const s = oracleSite(token);
  if (!s || !/^[A-Za-z0-9_-]+$/.test(externalId)) return null;
  const url = `${s.host}/${API}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true` +
    `&finder=ById;Id=%22${encodeURIComponent(externalId)}%22,siteNumber=${encodeURIComponent(s.site)}`;
  const { status, body } = await getJson(url, signal, POLITE);
  const job = list(obj(body)["items"])[0];
  if (status !== 200 || !job) return null;
  const html = ["ExternalDescriptionStr", "ExternalResponsibilitiesStr", "ExternalQualificationsStr", "CorporateDescriptionStr"]
    .map((k) => str(job[k]))
    .filter((part) => part.trim() !== "")
    .join("\n");
  if (html === "") return null;
  const { text, hadHiddenText } = htmlToText(html);
  return {
    description: text,
    hadHiddenText,
    department: plain(str(job["Category"])) || plain(str(job["JobFunction"])) || null,
    postedAt: date(job["ExternalPostedStartDate"]),
  };
}
