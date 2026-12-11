import { htmlToText } from "../text.ts";
import { date, getJson, list, mentionsRemote, obj, PartialBoardError, str, yearlyPay, type Json } from "./http.ts";
import type { Board, FeedJob } from "./types.ts";

/**
 * Kula's hosted career pages (careers.kula.ai/{slug}). The page loads its jobs
 * from careers.kula.ai/api/internal/ats_job_posts, 99 a page, each with its
 * text and, when shown, its pay.
 */

const PAGE = 99;
const MAX_PAGES = 50;

export function kulaJob(post: Json, token: string): FeedJob {
  const ats = obj(post["ats_job"]);
  const offices = list(ats["offices"]);
  const location = offices
    .map((o) => str(o["location"]) || str(o["name"]))
    .filter((p, i, all) => p !== "" && all.indexOf(p) === i)
    .join("; ");
  const title = str(post["title"]).trim();
  const { text, hadHiddenText } = htmlToText(str(ats["job_description"]));
  const salary = obj(obj(ats["compensation"])["base_salary"]);
  const workplace = str(ats["workplace"]).toLowerCase();
  return {
    externalId: str(post["id"]),
    title,
    url: `https://careers.kula.ai/${token}/${str(post["id"])}`,
    location,
    remote: workplace === "remote" || mentionsRemote(location, title),
    department: str(obj(ats["ats_department"])["name"]) || null,
    postedAt: date(post["launch_at"]),
    description: text,
    hadHiddenText,
    pay: yearlyPay(salary["min_amount"], salary["max_amount"], salary["currency"], salary["interval"]),
  };
}

export async function readKula(token: string, signal: AbortSignal): Promise<Board | null> {
  const jobs: FeedJob[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const query = new URLSearchParams({ accountName: token, page: String(page), type: "ats_job_post.index", items: String(PAGE) });
    const { status, body } = await getJson(`https://careers.kula.ai/api/internal/ats_job_posts?${query}`, signal);
    const answer = obj(body);
    const errors = answer["errors"];
    if (status !== 200 || !Array.isArray(answer["data"]) || (Array.isArray(errors) && errors.length > 0)) {
      if (page === 1) return null;
      throw new PartialBoardError(`kula ${token}: page ${page} answered ${status}`);
    }
    const posts = list(answer["data"]).filter(
      (p) => p["listed"] !== false && p["on_career_page"] !== false && p["is_confidential"] !== true,
    );
    jobs.push(...posts.map((p) => kulaJob(p, token)).filter((j) => j.externalId !== ""));
    if (page >= (Number(obj(answer["meta"])["pages"]) || 1)) break;
  }
  return { companyName: null, jobs };
}
