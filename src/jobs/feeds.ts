import type { AtsKind } from "./ats.ts";
import { htmlToText } from "./text.ts";
import { date, getJson, mentionsRemote, postingText, request, str, type Json } from "./feeds/http.ts";
import { icimsText, readIcims } from "./feeds/icims.ts";
import { readJazz } from "./feeds/jazzhr.ts";
import { jobviteText, readJobvite } from "./feeds/jobvite.ts";
import { readKula } from "./feeds/kula.ts";
import { readPersonio } from "./feeds/personio.ts";
import { readRecruitee } from "./feeds/recruitee.ts";
import { readRippling, ripplingText } from "./feeds/rippling.ts";
import { readSmartRecruiters, smartRecruitersText } from "./feeds/smartrecruiters.ts";
import { readTeamtailor } from "./feeds/teamtailor.ts";
import type { Board, FeedJob, JobText } from "./feeds/types.ts";
import { adpText, readAdp } from "./feeds/adp.ts";
import { avatureText, readAvature } from "./feeds/avature.ts";
import { eightfoldText, readEightfold } from "./feeds/eightfold.ts";
import { oracleText, readOracle } from "./feeds/oracle.ts";
import { paylocityText, readPaylocity } from "./feeds/paylocity.ts";
import { phenomText, readPhenom } from "./feeds/phenom.ts";
import { readSuccessFactors, successFactorsText } from "./feeds/successfactors.ts";
import { readUkg, ukgText } from "./feeds/ukg.ts";
import { readWorkday, workdayText } from "./feeds/workday.ts";

export type { Board, FeedJob, JobText } from "./feeds/types.ts";

/**
 * Readers for the public job-board feeds. Each returns jobs in one common
 * shape. These are the companies' own published feeds; no key is needed.
 * The readers for the larger systems live in ./feeds/, one file each.
 */

async function greenhouse(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(`https://boards-api.greenhouse.io/v1/boards/${token}/jobs`, signal);
  const list = (body as Json | null)?.["jobs"];
  if (status !== 200 || !Array.isArray(list)) return null;
  const jobs = (list as Json[]).map((j): FeedJob => {
    const location = str((j["location"] as Json | undefined)?.["name"]);
    const title = str(j["title"]);
    return {
      externalId: String(j["id"]),
      title,
      url: str(j["absolute_url"]),
      location,
      remote: mentionsRemote(location, title),
      department: null,
      postedAt: date(j["first_published"]) ?? date(j["updated_at"]),
      description: null,
      hadHiddenText: false,
      pay: null,
    };
  });
  return { companyName: str((list[0] as Json | undefined)?.["company_name"]) || null, jobs };
}

/** Greenhouse lists jobs without their text; this fetches the text of one job. */
export async function greenhouseDescription(
  token: string,
  externalId: string,
  signal: AbortSignal,
): Promise<{ description: string; hadHiddenText: boolean; department: string | null } | null> {
  const { status, body } = await getJson(
    `https://boards-api.greenhouse.io/v1/boards/${token}/jobs/${externalId}`,
    signal,
  );
  const job = body as Json | null;
  if (status !== 200 || !job) return null;
  // Greenhouse escapes its HTML once; htmlToText decodes entities after stripping tags, so decode first.
  const html = str(job["content"])
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
  const { text, hadHiddenText } = htmlToText(html);
  const departments = job["departments"];
  const department = Array.isArray(departments) ? str((departments[0] as Json | undefined)?.["name"]) || null : null;
  return { description: text, hadHiddenText, department };
}

async function lever(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(`https://api.lever.co/v0/postings/${token}?mode=json`, signal);
  if (status !== 200 || !Array.isArray(body)) return null;
  const jobs = (body as Json[]).map((j): FeedJob => {
    const categories = (j["categories"] as Json | undefined) ?? {};
    const location = str(categories["location"]);
    const lists = Array.isArray(j["lists"]) ? (j["lists"] as Json[]) : [];
    const sections = lists.map((l) => `${str(l["text"])}\n${htmlToText(str(l["content"])).text}`);
    const description = [str(j["descriptionPlain"]), ...sections, str(j["additionalPlain"])]
      .map((part) => part.trim())
      .filter(Boolean)
      .join("\n\n");
    return {
      externalId: str(j["id"]),
      title: str(j["text"]),
      url: str(j["hostedUrl"]),
      location,
      remote: str(j["workplaceType"]).toLowerCase() === "remote" || mentionsRemote(location),
      department: str(categories["team"]) || null,
      postedAt: date(j["createdAt"]),
      description,
      hadHiddenText: false,
      pay: null,
    };
  });
  return { companyName: null, jobs };
}

async function ashby(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}?includeCompensation=true`,
    signal,
  );
  const list = (body as Json | null)?.["jobs"];
  if (status !== 200 || !Array.isArray(list)) return null;
  const jobs = (list as Json[])
    .filter((j) => j["isListed"] !== false)
    .map((j): FeedJob => {
      const location = str(j["location"]);
      // Ashby sets isRemote on hybrid jobs too ("San Francisco", workplaceType Hybrid, isRemote true), so the
      // workplace type decides, and isRemote counts only when no workplace type is given.
      const workplace = str(j["workplaceType"]).toLowerCase();
      const components = (j["compensation"] as Json | undefined)?.["summaryComponents"];
      const salary = (Array.isArray(components) ? (components as Json[]) : []).find(
        (c) => c["compensationType"] === "Salary" && /year/i.test(str(c["interval"])),
      );
      const min = Number(salary?.["minValue"]);
      const max = Number(salary?.["maxValue"]);
      return {
        externalId: str(j["id"]),
        title: str(j["title"]),
        url: str(j["jobUrl"]),
        location,
        remote: workplace === "remote" || (workplace === "" && j["isRemote"] === true) || mentionsRemote(location),
        department: str(j["department"]) || str(j["team"]) || null,
        postedAt: date(j["publishedAt"]),
        description: str(j["descriptionPlain"]).trim(),
        hadHiddenText: false,
        pay:
          salary && Number.isFinite(min) && Number.isFinite(max) && min > 0
            ? { min: Math.round(min), max: Math.round(max), currency: str(salary["currencyCode"]) || "USD" }
            : null,
      };
    });
  return { companyName: null, jobs };
}

async function workable(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(`https://apply.workable.com/api/v1/widget/accounts/${token}?details=true`, signal);
  const list = (body as Json | null)?.["jobs"];
  if (status !== 200 || !Array.isArray(list)) return null;
  const jobs = (list as Json[]).map((j): FeedJob => {
    const location = [str(j["city"]), str(j["state"]), str(j["country"])].filter((part, i, all) => part && all.indexOf(part) === i).join(", ");
    const { text, hadHiddenText } = htmlToText(str(j["description"]));
    return {
      externalId: str(j["shortcode"]),
      title: str(j["title"]),
      url: str(j["url"]),
      location,
      remote: j["telecommuting"] === true || mentionsRemote(location),
      department: str(j["department"]) || null,
      postedAt: date(j["published_on"]) ?? date(j["created_at"]),
      description: text,
      hadHiddenText,
      pay: null,
    };
  });
  return { companyName: str((body as Json)["name"]) || null, jobs };
}

async function bamboohr(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(`https://${token}.bamboohr.com/careers/list`, signal);
  const list = (body as Json | null)?.["result"];
  if (status !== 200 || !Array.isArray(list)) return null;
  const jobs = (list as Json[]).map((j): FeedJob => {
    const place = (j["location"] as Json | undefined) ?? {};
    const location = [str(place["city"]), str(place["state"])].filter(Boolean).join(", ");
    return {
      externalId: str(j["id"]),
      title: str(j["jobOpeningName"]),
      url: `https://${token}.bamboohr.com/careers/${str(j["id"])}`,
      location,
      // BambooHR's own code for a remote job.
      remote: j["isRemote"] === true || str(j["locationType"]) === "1" || mentionsRemote(location),
      department: str(j["departmentLabel"]) || null,
      postedAt: null,
      description: null,
      hadHiddenText: false,
      pay: null,
    };
  });
  return { companyName: null, jobs };
}

async function breezy(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(`https://${token}.breezy.hr/json`, signal);
  if (status !== 200 || !Array.isArray(body)) return null;
  const list = body as Json[];
  const jobs = list.map((j): FeedJob => {
    const place = (j["location"] as Json | undefined) ?? {};
    const location = str(place["name"]);
    return {
      externalId: str(j["id"]),
      title: str(j["name"]),
      url: str(j["url"]),
      location,
      remote: place["is_remote"] === true || mentionsRemote(location),
      department: str(j["department"]) || null,
      postedAt: date(j["published_date"]),
      description: null,
      hadHiddenText: false,
      pay: null,
    };
  });
  return { companyName: str((list[0]?.["company"] as Json | undefined)?.["name"]) || null, jobs };
}

async function pinpoint(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(`https://${token}.pinpointhq.com/postings.json`, signal);
  const list = (body as Json | null)?.["data"];
  if (status !== 200 || !Array.isArray(list)) return null;
  const jobs = (list as Json[]).map((j): FeedJob => {
    const place = (j["location"] as Json | undefined) ?? {};
    const location = str(place["name"]) || str(place["city"]);
    const parts = [
      str(j["description"]),
      `<p>${str(j["key_responsibilities_header"])}</p>${str(j["key_responsibilities"])}`,
      `<p>${str(j["skills_knowledge_expertise_header"])}</p>${str(j["skills_knowledge_expertise"])}`,
      `<p>${str(j["benefits_header"])}</p>${str(j["benefits"])}`,
    ];
    const { text, hadHiddenText } = htmlToText(parts.join("\n"));
    const min = Number(j["compensation_minimum"]);
    const max = Number(j["compensation_maximum"]);
    const yearly = /year|annual/i.test(str(j["compensation_frequency"]));
    return {
      externalId: str(j["id"]),
      title: str(j["title"]),
      url: str(j["url"]),
      location,
      remote: str(j["workplace_type"]).toLowerCase() === "remote" || mentionsRemote(location),
      department: str((((j["job"] as Json | undefined) ?? {})["department"] as Json | undefined)?.["name"]) || null,
      postedAt: null,
      description: text,
      hadHiddenText,
      pay:
        j["compensation_visible"] === true && yearly && min > 0 && max >= min
          ? { min: Math.round(min), max: Math.round(max), currency: str(j["compensation_currency"]) || "USD" }
          : null,
    };
  });
  return { companyName: null, jobs };
}

async function gem(token: string, signal: AbortSignal): Promise<Board | null> {
  const { status, body } = await getJson(`https://api.gem.com/job_board/v0/${token}/job_posts/`, signal);
  if (status !== 200 || !Array.isArray(body)) return null;
  const jobs = (body as Json[]).map((j): FeedJob => {
    const location = str((j["location"] as Json | undefined)?.["name"]);
    const departments = Array.isArray(j["departments"]) ? (j["departments"] as Json[]) : [];
    const plain = str(j["content_plain"]);
    const { text, hadHiddenText } = plain ? { text: plain, hadHiddenText: false } : htmlToText(str(j["content"]));
    return {
      externalId: str(j["id"]),
      title: str(j["title"]),
      url: str(j["absolute_url"]),
      location,
      remote: str(j["location_type"]).toLowerCase() === "remote" || mentionsRemote(location),
      department: str(departments[0]?.["name"]) || null,
      postedAt: date(j["first_published_at"]) ?? date(j["created_at"]),
      description: text,
      hadHiddenText,
      pay: null,
    };
  });
  return { companyName: null, jobs };
}

/** Job systems whose list of jobs comes without the text; the text needs one more request per job. */
export const NEEDS_TEXT_REQUEST: ReadonlySet<AtsKind> = new Set([
  "greenhouse", "bamboohr", "breezy", "smartrecruiters", "rippling", "jobvite", "icims",
  // A SuccessFactors career site lists jobs without text (its classic XML list has it, and asks nothing more).
  "oracle", "successfactors", "ukg", "eightfold", "paylocity", "adp", "phenom", "avature", "workday",
]);

/** Fetches the text of one job, for the systems that list jobs without it. */
export async function jobText(
  ats: AtsKind,
  token: string,
  job: { externalId: string; url: string },
  signal: AbortSignal,
): Promise<JobText | null> {
  if (ats === "greenhouse") return greenhouseDescription(token, job.externalId, signal);
  if (ats === "bamboohr") {
    const { status, body } = await getJson(`https://${token}.bamboohr.com/careers/${job.externalId}/detail`, signal);
    const opening = ((body as Json | null)?.["result"] as Json | undefined)?.["jobOpening"] as Json | undefined;
    if (status !== 200 || !opening) return null;
    const { text, hadHiddenText } = htmlToText(str(opening["description"]));
    return { description: text, hadHiddenText, department: str(opening["departmentLabel"]) || null, postedAt: date(opening["datePosted"]) };
  }
  if (ats === "breezy") {
    // Breezy has no feed for the text; the posting page carries it as structured data.
    const page = await request(job.url, signal, { accept: "text/html" }).catch(() => null);
    const posting = page?.status === 200 ? postingText(page.text) : null;
    return posting ? { ...posting, department: null } : null;
  }
  if (ats === "smartrecruiters") return smartRecruitersText(token, job.externalId, signal);
  if (ats === "rippling") return ripplingText(token, job.externalId, signal);
  if (ats === "jobvite") return jobviteText(job.url, signal);
  if (ats === "icims") return icimsText(job.url, signal);
  if (ats === "oracle") return oracleText(token, job.externalId, signal);
  if (ats === "ukg") return ukgText(token, job.externalId, signal);
  if (ats === "eightfold") return eightfoldText(token, job.externalId, signal);
  if (ats === "paylocity") return paylocityText(job.url, signal);
  if (ats === "adp") return adpText(token, job.externalId, signal);
  if (ats === "phenom") return phenomText(job.url, signal);
  if (ats === "avature") return avatureText(job.url, signal);
  if (ats === "successfactors") return successFactorsText(job.url, signal);
  if (ats === "workday") return workdayText(token, job.url, signal);
  return null;
}

const READERS: Readonly<Record<AtsKind, (token: string, signal: AbortSignal) => Promise<Board | null>>> = {
  greenhouse,
  lever,
  ashby,
  workable,
  bamboohr,
  breezy,
  pinpoint,
  gem,
  smartrecruiters: readSmartRecruiters,
  recruitee: readRecruitee,
  personio: readPersonio,
  teamtailor: readTeamtailor,
  rippling: readRippling,
  kula: readKula,
  jazzhr: readJazz,
  jobvite: readJobvite,
  icims: readIcims,
  oracle: readOracle,
  successfactors: readSuccessFactors,
  ukg: readUkg,
  eightfold: readEightfold,
  paylocity: readPaylocity,
  adp: readAdp,
  phenom: readPhenom,
  avature: readAvature,
  // Searched a few pages deep, never read in full: its firewall turns quick reads away.
  workday: (token, signal) => readWorkday(token, signal),
  // A company with no feed: nothing to read.
  manual: async () => null,
};

/**
 * Reads a company's board, whatever system it is on. Returns null when there is
 * no such board. Every reader backs off when the server asks it to; the readers
 * in ./feeds/ also follow the board's pages, throw rather than return part of a
 * board, and keep pay when the board states a yearly range.
 */
export function readBoard(ats: AtsKind, token: string, signal: AbortSignal): Promise<Board | null> {
  return READERS[ats](token, signal);
}
