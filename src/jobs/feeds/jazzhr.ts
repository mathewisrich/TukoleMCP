import { htmlToText } from "../text.ts";
import { mentionsRemote, place, plain, request, xmlAll, xmlText } from "./http.ts";
import type { Board, FeedJob } from "./types.ts";

/**
 * JazzHR's public XML job feed: app.jazz.co/feeds/export/jobs/{slug}, the same
 * slug as the company's {slug}.applytojob.com career page. It lists every open
 * job with its text. A closed career page answers 410.
 */

/** JazzHR job ids carry the moment the job was made: job_20261125232807_… */
export function jazzPosted(id: string): Date | null {
  const m = /^job_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_/.exec(id);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function jazzJob(job: string): FeedJob {
  const id = plain(xmlText(job, "id"));
  const location = place(plain(xmlText(job, "city")), plain(xmlText(job, "state")), plain(xmlText(job, "country")));
  const title = plain(xmlText(job, "title"));
  const { text, hadHiddenText } = htmlToText(xmlText(job, "description"));
  return {
    externalId: id,
    title,
    url: plain(xmlText(job, "url")),
    location,
    remote: mentionsRemote(location, title, plain(xmlText(job, "type"))),
    department: plain(xmlText(job, "department")) || null,
    postedAt: jazzPosted(id),
    description: text,
    hadHiddenText,
    pay: null,
  };
}

export function parseJazz(xml: string): Board | null {
  if (!/<jobs\b/.test(xml)) return null;
  const jobs = xmlAll(xml, "job")
    .filter((job) => !/^(closed|filled|on hold)$/i.test(plain(xmlText(job, "status"))))
    .map(jazzJob)
    .filter((j) => j.externalId !== "" && j.url !== "");
  const head = xml.split("<job>")[0] ?? "";
  return { companyName: plain(xmlText(head, "company")) || null, jobs };
}

export async function readJazz(token: string, signal: AbortSignal): Promise<Board | null> {
  const page = await request(`https://app.jazz.co/feeds/export/jobs/${encodeURIComponent(token)}`, signal, { accept: "application/xml" });
  return page.status === 200 ? parseJazz(page.text) : null;
}
