import { htmlToText } from "../text.ts";
import { date, getJson, list, mentionsRemote, obj, PartialBoardError, str, type Json } from "./http.ts";
import type { Board, FeedJob, JobText } from "./types.ts";

/**
 * Rippling's hosted job boards (ats.rippling.com/{slug}/jobs). The list comes
 * from the board page's own service, one row per job and place, 100 rows a
 * page; the older single-request list is the fallback. The text needs one
 * more request per job.
 */

const PAGE = 100;
const MAX_PAGES = 100;
const DETAIL = "https://api.rippling.com/platform/api/ats/v1/board";

interface Row {
  id: string;
  title: string;
  url: string;
  department: string;
  place: string;
  remote: boolean;
}

/** Rows that share a job id become one job, with all its places. */
export function ripplingJobs(rows: Row[]): FeedJob[] {
  const byId = new Map<string, { row: Row; places: string[]; remote: boolean }>();
  for (const row of rows) {
    if (row.id === "") continue;
    const entry = byId.get(row.id) ?? { row, places: [], remote: false };
    if (row.place && !entry.places.includes(row.place)) entry.places.push(row.place);
    entry.remote ||= row.remote;
    byId.set(row.id, entry);
  }
  return [...byId.values()].map(({ row, places, remote }) => {
    const location = places.join("; ");
    return {
      externalId: row.id,
      title: row.title,
      url: row.url,
      location,
      remote: remote || mentionsRemote(location, row.title),
      department: row.department || null,
      postedAt: null,
      description: null,
      hadHiddenText: false,
      pay: null,
    };
  });
}

/** Rows from the board page's service (v2): each item lists its places with their workplace type. */
export function ripplingRowsV2(items: Json[], token: string): Row[] {
  return items.flatMap((item) => {
    const id = str(item["id"]);
    const base = {
      id,
      title: str(item["name"]),
      url: str(item["url"]) || `https://ats.rippling.com/${token}/jobs/${id}`,
      department: str(obj(item["department"])["name"]),
    };
    const places = list(item["locations"]);
    if (places.length === 0) return [{ ...base, place: "", remote: false }];
    return places.map((p) => ({ ...base, place: str(p["name"]), remote: str(p["workplaceType"]).toUpperCase() === "REMOTE" }));
  });
}

/** Rows from the older list (v1): one row per job and place. */
export function ripplingRowsV1(items: Json[], token: string): Row[] {
  return items.map((item) => {
    const id = str(item["uuid"]);
    return {
      id,
      title: str(item["name"]),
      url: str(item["url"]) || `https://ats.rippling.com/${token}/jobs/${id}`,
      department: str(obj(item["department"])["label"]),
      place: str(obj(item["workLocation"])["label"]),
      remote: false,
    };
  });
}

export async function readRippling(token: string, signal: AbortSignal): Promise<Board | null> {
  const slug = encodeURIComponent(token);
  const rows: Row[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { status, body } = await getJson(`https://ats.rippling.com/api/v2/board/${slug}/jobs?page=${page}&pageSize=${PAGE}`, signal);
    const answer = obj(body);
    if (status !== 200 || !Array.isArray(answer["items"])) {
      if (page > 0) throw new PartialBoardError(`rippling ${token}: page ${page} answered ${status}`);
      // The older list, for a board the newer service does not answer.
      const old = await getJson(`${DETAIL}/${slug}/jobs`, signal);
      if (old.status !== 200 || !Array.isArray(old.body)) return null;
      return { companyName: null, jobs: ripplingJobs(ripplingRowsV1(list(old.body), token)) };
    }
    rows.push(...ripplingRowsV2(list(answer["items"]), token));
    if (page + 1 >= (Number(answer["totalPages"]) || 0)) break;
  }
  return { companyName: null, jobs: ripplingJobs(rows) };
}

async function detail(token: string, id: string, signal: AbortSignal): Promise<Json | null> {
  const { status, body } = await getJson(`${DETAIL}/${encodeURIComponent(token)}/jobs/${encodeURIComponent(id)}`, signal);
  return status === 200 && body && typeof body === "object" ? obj(body) : null;
}

export async function ripplingText(token: string, externalId: string, signal: AbortSignal): Promise<JobText | null> {
  const job = await detail(token, externalId, signal);
  const parts = obj(job?.["description"]);
  if (!job || Object.keys(parts).length === 0) return null;
  const { text, hadHiddenText } = htmlToText(Object.values(parts).map(str).join("\n"));
  const department = obj(job["department"]);
  return {
    description: text,
    hadHiddenText,
    department: str(department["name"]) || str(department["base_department"]) || null,
    postedAt: date(job["createdOn"]),
  };
}
