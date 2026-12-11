import { htmlToText } from "../text.ts";
import { date, getJson, jsonAfter, list, mentionsRemote, obj, PartialBoardError, place, plain, request, str, type Json } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/** The search UKG Pro's job board page sends: every job, newest first. */
function ukgSearch(top: number, skip: number): Record<string, unknown> {
  return {
    opportunitySearch: {
      Top: top,
      Skip: skip,
      QueryString: "",
      OrderBy: [{ Value: "postedDateDesc", PropertyName: "PostedDate", Ascending: false }],
      Filters: [4, 5, 6].map((fieldName) => ({ t: "TermsSearchFilterDto", fieldName, extra: null, values: [] })),
    },
    matchCriteria: { PreferredJobs: [], Educations: [], LicenseAndCertifications: [], Skills: [], hasNoLicenses: false, SkippedSkills: [] },
  };
}

/**
 * UKG Pro Recruiting (UltiPro). Every job board answers the same read-only
 * search its own page sends: POST {host}/{TENANT}/JobBoard/{board}/JobBoardView/LoadSearchResults,
 * a hundred jobs at a time, with the total. The list has a short summary; each
 * job's page carries its full text as data for the page's script.
 *
 * A board's token is "{host}/{TENANT}/{board guid}", the parts of its address
 * https://recruiting.ultipro.com/{TENANT}/JobBoard/{guid}.
 */

const PAGE = 100;
const MAX_JOBS = 10_000;
const POLITE = { gapMs: 500 };

export interface UkgBoard {
  /** https://{host}/{TENANT}/JobBoard/{guid} */
  base: string;
}

export function ukgBoard(token: string): UkgBoard | null {
  const m = /^((?:recruiting2?\.ultipro\.com|[a-z0-9-]+\.rec\.pro\.ukg\.net))\/([A-Za-z0-9]{2,30})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(token.trim());
  return m ? { base: `https://${m[1]!.toLowerCase()}/${m[2]!.toUpperCase()}/JobBoard/${m[3]!.toLowerCase()}` } : null;
}

/** "Miami, FL, USA" from a location's address, or the name the company gave the place. */
function ukgPlace(location: Json): string {
  const address = obj(location["Address"]);
  const where = place(str(address["City"]), str(obj(address["State"])["Code"]), str(obj(address["Country"])["Code"]));
  return where || plain(str(location["LocalizedName"]));
}

export function ukgJob(row: Json, board: UkgBoard): FeedJob | null {
  const id = str(row["Id"]);
  const title = plain(str(row["Title"]));
  if (!/^[0-9a-f-]{36}$/i.test(id) || title === "") return null;
  const places = list(row["Locations"]).map(ukgPlace).filter((p, i, all) => p !== "" && all.indexOf(p) === i);
  const location = places.slice(0, 3).join("; ") + (places.length > 3 ? ` (+${places.length - 3} more)` : "");
  return {
    externalId: id,
    title,
    url: `${board.base}/OpportunityDetail?opportunityId=${id}`,
    location,
    remote: mentionsRemote(location, title),
    department: plain(str(row["JobCategoryName"])) || null,
    postedAt: date(row["PostedDate"]),
    description: null,
    hadHiddenText: false,
    pay: null,
  };
}

export async function readUkg(token: string, signal: AbortSignal): Promise<Board | null> {
  const board = ukgBoard(token);
  if (!board) return null;
  const jobs = new Map<string, FeedJob>();
  for (let skip = 0; skip < MAX_JOBS; skip += PAGE) {
    const { status, body } = await getJson(`${board.base}/JobBoardView/LoadSearchResults`, signal, { ...POLITE, body: ukgSearch(PAGE, skip) });
    const page = obj(body);
    const rows = page["opportunities"];
    if (status !== 200 || !Array.isArray(rows)) {
      if (skip === 0) return null;
      throw new PartialBoardError(`ukg ${token}: page at ${skip} answered ${status}`);
    }
    for (const row of list(rows)) {
      const job = ukgJob(row, board);
      if (job) jobs.set(job.externalId, job);
    }
    if (rows.length < PAGE || skip + PAGE >= (Number(page["totalCount"]) || 0)) return { companyName: null, jobs: [...jobs.values()] };
  }
  throw new PartialBoardError(`ukg ${token}: more than ${MAX_JOBS} jobs, so it is not read; part of a board would close the jobs it left out`);
}

/** A job's text, from the data its page hands its own script. */
export function parseUkgJob(html: string): JobText | null {
  const detail = obj(jsonAfter(html, "CandidateOpportunityDetail("));
  const description = str(detail["Description"]);
  if (description.trim() === "") return null;
  const { text, hadHiddenText } = htmlToText(description);
  return { description: text, hadHiddenText, department: plain(str(detail["JobCategoryName"])) || null, postedAt: date(detail["PostedDate"]) };
}

export async function ukgText(token: string, externalId: string, signal: AbortSignal): Promise<JobText | null> {
  const board = ukgBoard(token);
  if (!board || !/^[0-9a-f-]{36}$/i.test(externalId)) return null;
  const page = await request(`${board.base}/OpportunityDetail?opportunityId=${externalId}`, signal, { ...POLITE, accept: "text/html" });
  return page.status === 200 ? parseUkgJob(page.text) : null;
}
