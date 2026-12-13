import { withoutAccents } from "../strings.ts";

/** Tukole's rule: no more than two applications at one company, so a company is never flooded. */
export const MAX_PER_COMPANY = 2;

/** The tracker's stage for an application the user says never reached the company. It does not count. */
export const NOT_SENT = "not sent";

/**
 * A company's name as the rule compares it: case, punctuation, a web address's "www." and ending, the job-site part
 * of a host ("jobs.acme.com"), and legal endings ("Inc", "LLC") do not make another company. "Acme Pay, Inc.",
 * "acme pay" and "jobs.acmepay.com" are one company. Wider on purpose: two names taken as one company cost one
 * application, two taken apart cost the rule.
 */
export function companyKey(name: string): string {
  let n = withoutAccents(name.trim().toLowerCase());
  // A host name given for a company (the page's own address, when it names no company).
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(n) && !n.includes(" ")) {
    n = n.replace(/^(?:www|jobs|careers|boards|job-boards|apply|hire|talent|work)\./, "").replace(/(?:\.(?:com|io|ai|co|org|net|dev|app|tech|us|uk|ca|de))+$/, "");
  }
  n = n
    .replace(/&/g, " and ")
    .replace(/\b(?:inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|pbc|plc|gmbh|ag|sa|bv|hq)\b\.?/g, " ")
    .replace(/[^a-z0-9]+/g, "");
  return n || name.trim().toLowerCase();
}

export const sameCompany = (a: string, b: string): boolean => companyKey(a) === companyKey(b);

/** An application as the rule sees it. */
export interface Applied {
  jobId: number | null;
  company: string;
  /** The job's title, when known: an application recorded by hand, with no job id, is the same job when it matches. */
  title?: string;
  /** The tracker's stage. One the user marked "not sent" counts for nothing. */
  stage?: string;
}

export interface CompanyLimit<A extends Applied = Applied> {
  /** The application already recorded for this job, if there is one. */
  already: A | null;
  /** Applications recorded at the same company for other jobs. */
  atCompany: number;
  /** Why this job may not be applied to, or null when it may. */
  refusal: string | null;
}

const sameTitle = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && b !== undefined && a.trim() !== "" && a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/** Whether one more application at this job's company keeps within the rule. The same job twice is not a second application. */
export function companyLimit<A extends Applied>(applications: readonly A[], job: { id: number; company: string; title?: string }): CompanyLimit<A> {
  // The same job: its own id, or one recorded by hand (no id) at the same company under the same title.
  applications = applications.filter((a) => a.stage !== NOT_SENT);
  const isThisJob = (a: A): boolean => (a.jobId !== null && a.jobId === job.id) || (a.jobId === null && sameCompany(a.company, job.company) && sameTitle(a.title, job.title));
  const already = applications.find(isThisJob) ?? null;
  const atCompany = applications.filter((a) => !isThisJob(a) && sameCompany(a.company, job.company)).length;
  const refusal =
    already === null && atCompany >= MAX_PER_COMPANY
      ? `Refused: ${atCompany} applications are already recorded at ${job.company}. Tukole's rule is at most ${MAX_PER_COMPANY} applications at one company, so a third is not allowed. Pick a job at another company.`
      : null;
  return { already, atCompany, refusal };
}
