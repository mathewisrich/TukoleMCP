import { z } from "zod";
import { companyKey, companyLimit, MAX_PER_COMPANY, NOT_SENT } from "../../safety/company-limit.ts";
import { saysNotSent } from "../../safety/submit-words.ts";
import { Refusal } from "../refusal.ts";
import { applicationBrief, ApplicationBriefSchema, needJob } from "./shared.ts";
import { tool } from "./tool.ts";

/** The application tracker, and the limit of two applications at one company. */

export const listApplications = tool({
  name: "list_applications",
  title: "List applications",
  description:
    `The user's application tracker: each application's company, title, date, how it went in and the resume sent, plus the companies at the limit. Tukole's rule is at most ${MAX_PER_COMPANY} applications at one company. ` +
    "For a question about numbers (how many are waiting, how many went in this month), pass summary_only: the counts come back without each application.",
  inputSchema: z.object({
    company: z.string().max(80).optional().describe("Only applications at companies whose name contains this."),
    summary_only: z.boolean().optional().describe("Counts only: how many are listed and how many are at each stage, without each application or any company's name."),
  }),
  outputSchema: z.object({
    total: z.number().int().describe("Every application in the tracker, whatever company was asked for."),
    listed: z.number().int().describe("The applications that match the company asked for; all of them when none was."),
    stages: z.record(z.string(), z.number().int()).describe('How many of the listed applications are at each stage ("applied", "sent, not confirmed", ...).'),
    companies_at_the_limit: z.array(z.string()).optional().describe(`Companies with ${MAX_PER_COMPANY} applications already, each with its count. Left out with summary_only.`),
    applications: z.array(ApplicationBriefSchema).optional().describe("Each listed application. Left out with summary_only."),
  }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run({ company, summary_only }, ctx) {
    const all = ctx.store.applications();
    // Counted the way the rule counts: "Acme Pay" and "Acme Pay, Inc." are one company.
    const perCompany = new Map<string, { name: string; n: number }>();
    for (const a of all) {
      if (a.stage === NOT_SENT) continue;
      const key = companyKey(a.company);
      perCompany.set(key, { name: perCompany.get(key)?.name ?? a.company, n: (perCompany.get(key)?.n ?? 0) + 1 });
    }
    const listed = all.filter((a) => !company || a.company.toLowerCase().includes(company.trim().toLowerCase()) || companyKey(a.company).includes(companyKey(company)));
    const stages: Record<string, number> = {};
    for (const a of listed) stages[a.stage] = (stages[a.stage] ?? 0) + 1;
    const counts = { total: all.length, listed: listed.length, stages };
    if (summary_only) return counts;
    return {
      ...counts,
      companies_at_the_limit: [...perCompany.values()].filter((c) => c.n >= MAX_PER_COMPANY).map((c) => `${c.name} (${c.n})`),
      applications: listed.map(applicationBrief),
    };
  },
});

export const recordApplication = tool({
  name: "record_application",
  title: "Record an application",
  description:
    "Adds an application the user says they sent themselves to the tracker. Call it only on the user's word that they applied. Give job_id for a job in their folder, or company and title for one found elsewhere. " +
    `Refused when ${MAX_PER_COMPANY} applications are already recorded at that company. Recording the same job twice changes nothing. A form sent with submit_application is recorded by itself.`,
  inputSchema: z.object({
    job_id: z.number().int().min(1).optional().describe("The job in the user's folder that they applied to. Give this, or company and title."),
    company: z.string().min(1).max(120).optional().describe("The company, for a job that is not in the user's folder."),
    title: z.string().min(1).max(200).optional().describe("The job's title, for a job that is not in the user's folder."),
    url: z.string().max(2000).optional().describe("A link to the job, if the user has one."),
  }),
  // Updates linked job status to applied; a blank-padded manual title is not deduplicated.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  async run({ job_id, company, title, url }, ctx) {
    const job = job_id !== undefined ? needJob(ctx, job_id) : null;
    if (!job && (!company || !title)) throw new Refusal("Give job_id, or company and title.");
    const target = { id: job?.id ?? -1, company: job?.company ?? company!, title: job?.title ?? title! };
    const limit = companyLimit(ctx.store.applications(), target);
    if (limit.already) return { recorded: false, note: "This application is already in the tracker.", application: applicationBrief(limit.already) };
    if (limit.refusal) throw new Refusal(limit.refusal);
    const made = ctx.store.addApplication({
      jobId: job?.id ?? null, company: target.company, title: job?.title ?? title!, url: job?.url ?? url ?? "", appliedAt: ctx.now().toISOString(),
      how: "recorded on the user's word", confirmed: false, resumeFile: job ? (ctx.store.approvedResume(job.id)?.file ?? null) : null, stage: "applied",
    });
    return { recorded: true, applications_at_this_company: limit.atCompany + 1, application: applicationBrief(made) };
  },
});

export const markNotSent = tool({
  name: "mark_not_sent",
  title: "Mark an application not sent",
  description:
    "Marks an application in the tracker as never having reached the company, on the user's word that it did not go in (an error page, the site's email, no record on the site). Call it only when the user says so, never on your own idea, " +
    "and pass their latest message exactly as they wrote it in users_latest_message: Tukole checks that it plainly says this application did not go in (\"It didn't go through\"), and refuses a question, a doubt, a condition, a rule for later, words about another application, or anything more. " +
    "One the site's own page confirmed when it was sent is not changed. " +
    `The row stays in the tracker as "${NOT_SENT}" and no longer counts toward the limit of ${MAX_PER_COMPANY} at one company, so the job can be filled again; ` +
    "it is submitted again only when the user's latest message says to, as always. Give application_id from list_applications, or job_id.",
  inputSchema: z.object({
    application_id: z.number().int().min(1).optional().describe("The application's id, from list_applications."),
    job_id: z.number().int().min(1).optional().describe("The job, when the tracker holds one application for it."),
    users_latest_message: z.string().min(1).max(2000).describe("The user's latest message, exactly as they wrote it, word for word."),
  }),
  outputSchema: z.object({
    marked: z.boolean(),
    note: z.string(),
    application: ApplicationBriefSchema.optional(),
  }),
  // Updates the application's stage and resets a linked job's status to saved.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  async run({ application_id, job_id, users_latest_message }, ctx) {
    if ((application_id === undefined) === (job_id === undefined)) throw new Refusal("Give application_id or job_id, one of them.");
    const all = ctx.store.applications();
    const found = application_id !== undefined ? all.filter((a) => a.id === application_id) : all.filter((a) => a.jobId === job_id && a.stage !== NOT_SENT);
    if (found.length === 0) {
      throw new Refusal(application_id !== undefined ? `No application ${application_id} is in the tracker.` : `The tracker holds no application for job ${job_id} that counts.`);
    }
    if (found.length > 1) throw new Refusal(`The tracker holds ${found.length} applications for job ${job_id}. Give application_id (list_applications).`);
    const one = found[0]!;
    // Marking one not sent frees its place in the company's limit, so it takes the user's own words, about this one.
    const words = saysNotSent(users_latest_message, { company: one.company, jobId: one.jobId, applicationId: one.id }, ctx.store.companies());
    if (!words.ok) throw new Refusal(`Not marked: ${words.why}.`);
    if (one.stage === NOT_SENT) return { marked: false, note: "This application is already marked not sent.", application: applicationBrief(one) };
    // The site's own page said it was received: that record is kept as it is, so it is never sent twice.
    if (one.confirmed) {
      return {
        marked: false,
        note: "Not changed: the site's own page confirmed this application when it was sent, so the tracker keeps it as applied and it still counts. If the user is sure it did not arrive, they can check their account on the site or write to the company.",
        application: applicationBrief(one),
      };
    }
    const marked = ctx.store.markNotSent(one.id, NOT_SENT)!;
    return {
      marked: true,
      note: `Marked not sent. It no longer counts toward the limit of ${MAX_PER_COMPANY} at ${one.company}. The form can be filled again and goes in only when the user says submit.`,
      application: applicationBrief(marked),
    };
  },
});

