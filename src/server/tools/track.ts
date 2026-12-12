import { z } from "zod";
import { companyKey, companyLimit, MAX_PER_COMPANY } from "../../safety/company-limit.ts";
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
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
