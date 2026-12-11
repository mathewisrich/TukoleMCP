import { htmlToText } from "../text.ts";
import { date, getJson, list, mentionsRemote, obj, PartialBoardError, place, plain, str, type Json } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/** ADP Workforce Now's public career-center service; ccId 19000101_000001 is a company's default career center. */
const ADP_REQUISITIONS = "https://workforcenow.adp.com/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions";
const ADP_CAREER_CENTER = "19000101_000001";

/**
 * ADP Workforce Now career centers. The career center's page asks a public
 * service for its jobs: …/careercenter/public/events/staffing/v1/job-requisitions,
 * twenty at a time, with the total. The list has no text; each job's own
 * record has it. The token is the company's cid (a GUID), from the career
 * center's address ?cid=….
 */

/** ADP answers at most twenty a page. */
const PAGE = 20;
const MAX_JOBS = 5_000;
const POLITE = { gapMs: 500 };
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const query = (cid: string): string => `cid=${cid}&ccId=${ADP_CAREER_CENTER}&lang=en_US&locale=en_US`;

/** A value from one of ADP's lists of named fields ("ExternalJobID"). */
function field(row: Json, group: string, name: string): unknown {
  const entry = list(obj(row["customFieldGroup"])[group]).find((f) => str(obj(f["nameCode"])["codeValue"]) === name);
  return entry?.["stringValue"] ?? entry?.["indicatorValue"];
}

function adpPlace(where: Json): string {
  const short = plain(str(obj(where["nameCode"])["shortName"]));
  if (short) return short;
  const address = obj(where["address"]);
  return place(str(address["cityName"]), str(obj(address["countrySubdivisionLevel1"])["codeValue"]), str(address["countryCode"]));
}

export function adpJob(row: Json, cid: string): FeedJob | null {
  const id = str(row["itemID"]);
  const title = plain(str(row["requisitionTitle"]));
  if (id === "" || title === "" || field(row, "indicatorFields", "InternalPostingFlag") === true) return null;
  const places = list(row["requisitionLocations"]).map(adpPlace).filter((p, i, all) => p !== "" && all.indexOf(p) === i);
  const location = places.slice(0, 3).join("; ") + (places.length > 3 ? ` (+${places.length - 3} more)` : "");
  const jobId = str(field(row, "stringFields", "ExternalJobID")) || str(row["clientRequisitionID"]);
  const unit = obj(list(row["organizationalUnits"])[0]);
  return {
    externalId: id,
    title,
    url: `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?${query(cid)}&jobId=${encodeURIComponent(jobId)}`,
    location,
    remote: mentionsRemote(location, title),
    department: plain(str(obj(unit["nameCode"])["shortName"])) || null,
    postedAt: date(row["postDate"]),
    description: null,
    hadHiddenText: false,
    pay: null,
  };
}

export async function readAdp(token: string, signal: AbortSignal): Promise<Board | null> {
  const cid = token.trim().toLowerCase();
  if (!GUID.test(cid)) return null;
  const jobs = new Map<string, FeedJob>();
  for (let skip = 0; skip < MAX_JOBS; skip += PAGE) {
    const { status, body } = await getJson(`${ADP_REQUISITIONS}?${query(cid)}&$top=${PAGE}&$skip=${skip}`, signal, POLITE);
    const page = obj(body);
    if (status !== 200 || !Array.isArray(page["jobRequisitions"])) {
      if (skip === 0) return null;
      throw new PartialBoardError(`adp ${cid}: page at ${skip} answered ${status}`);
    }
    for (const row of list(page["jobRequisitions"])) {
      const job = adpJob(row, cid);
      if (job) jobs.set(job.externalId, job);
    }
    // ADP may hand back a page a job short of the twenty asked, so its total decides the end, not a short page.
    const total = Number(obj(page["meta"])["totalNumber"]);
    if (!Number.isFinite(total) ? page["jobRequisitions"].length < PAGE : skip + PAGE >= total) return { companyName: null, jobs: [...jobs.values()] };
  }
  throw new PartialBoardError(`adp ${cid}: more than ${MAX_JOBS} jobs, so it is not read; part of a board would close the jobs it left out`);
}

export async function adpText(token: string, externalId: string, signal: AbortSignal): Promise<JobText | null> {
  const cid = token.trim().toLowerCase();
  if (!GUID.test(cid) || !/^[A-Za-z0-9_-]+$/.test(externalId)) return null;
  const { status, body } = await getJson(`${ADP_REQUISITIONS}/${encodeURIComponent(externalId)}?${query(cid)}`, signal, POLITE);
  const job = obj(body);
  const html = str(job["requisitionDescription"]);
  if (status !== 200 || html.trim() === "") return null;
  const { text, hadHiddenText } = htmlToText(html);
  return { description: text, hadHiddenText, department: null, postedAt: date(job["postDate"]) };
}
