import { z } from "zod";
import { flagWords } from "../../jobs/flags.ts";
import { extractFacts } from "../../jobs/text.ts";
import { shareableFacts, type Profile } from "../../store/facts.ts";
import type { StoredApplication, StoredJob } from "../../store/store.ts";
import { Refusal } from "../refusal.ts";
import type { ToolContext } from "./tool.ts";

/**
 * Helpers that more than one group of tools uses, and the parts of their results that several tools share, with the
 * schemas that describe those parts in the tools' output schemas.
 */

const DAY_MS = 86_400_000;
const money = (n: number): string => n.toLocaleString("en-US");

/** A moment as a file name can hold it. */
export const stamp = (now: Date): string => now.toISOString().replace(/[:.]/g, "-").slice(0, 19);

export const JobBriefSchema = z.object({
  id: z.number().int().describe("The job's id in the user's folder: the other tools take it as job_id."),
  title: z.string(),
  company: z.string(),
  location: z.string().describe('Where the job is, as its board says, or "not stated".'),
  remote: z.boolean(),
  posted: z.string().describe("The posting date (YYYY-MM-DD), or a note that the job board gave none."),
  posted_days_ago: z.number().int().optional(),
  pay: z.string().describe('The pay range the posting states, or "not stated".'),
  years_asked: z.union([z.number(), z.string()]).describe('The years of experience the posting asks for, or "not stated".'),
  posting_says: z.array(z.string()).describe("What the posting says about visas, sponsorship, OPT, citizenship, clearance and the like, in plain words."),
  status: z.enum(["new", "saved", "skipped", "applied"]),
});

/** One job, in the words a person would use. Only what was read from its board and posting is said. */
export function jobBrief(job: StoredJob, now: Date): z.infer<typeof JobBriefSchema> {
  const at = job.postedAt ? new Date(job.postedAt).getTime() : null;
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    location: job.location || "not stated",
    remote: job.remote,
    posted: at === null || Number.isNaN(at) ? "no posting date: the job board did not give one" : job.postedAt!.slice(0, 10),
    ...(at !== null && !Number.isNaN(at) ? { posted_days_ago: Math.max(0, Math.floor((now.getTime() - at) / DAY_MS)) } : {}),
    pay:
      job.payMin !== null || job.payMax !== null
        ? `${job.payCurrency ?? "USD"} ${[...new Set([job.payMin, job.payMax].filter((n): n is number => n !== null))].map(money).join(" to ")}`
        : "not stated",
    years_asked: job.yearsRequired ?? "not stated",
    posting_says: flagWords(job.flags),
    status: job.status,
  };
}

export const ApplicationBriefSchema = z.object({
  id: z.number().int(),
  job_id: z.number().int().nullable().describe("The job's id in the user's folder; null for an application recorded by company and title."),
  company: z.string(),
  title: z.string(),
  url: z.string(),
  applied_on: z.string().describe("YYYY-MM-DD."),
  how: z.string(),
  confirmed_by_the_site: z.boolean(),
  stage: z.string(),
  resume_sent: z.string().nullable().describe("The path of the resume PDF that went with it, if any."),
});

export const applicationBrief = (a: StoredApplication): z.infer<typeof ApplicationBriefSchema> => ({
  id: a.id,
  job_id: a.jobId,
  company: a.company,
  title: a.title,
  url: a.url,
  applied_on: a.appliedAt.slice(0, 10),
  how: a.how,
  confirmed_by_the_site: a.confirmed,
  stage: a.stage,
  resume_sent: a.resumeFile,
});

const BulletSchema = z.object({ id: z.string().describe("The bullet's id: reworded lines name it."), text: z.string() });

/** The user's resume as data, without anything private. */
export const ResumeSchema = z.object({
  basics: z.object({ name: z.string(), contacts: z.array(z.string()), location: z.string().optional() }),
  education: z.array(z.object({ school: z.string(), location: z.string(), degree: z.string(), dates: z.string() })),
  experience: z.array(z.object({ id: z.string(), title: z.string(), dates: z.string(), org: z.string(), location: z.string(), bullets: z.array(BulletSchema) })),
  projects: z.array(z.object({ id: z.string(), name: z.string(), stack: z.string(), bullets: z.array(BulletSchema) })),
  skills: z.array(z.object({ label: z.string(), items: z.array(z.string()) })),
  additional: z.array(z.object({ label: z.string(), text: z.string() })),
  educationFirst: z.boolean().optional(),
});

/** The user's other facts: the things they wrote down that are not resume bullets. */
export const FactsSchema = z.array(z.object({ id: z.string(), text: z.string(), from: z.string().describe("The heading of the facts file it is under.") }));

/** A line of a posting, quoted word for word with its line number. */
export const QuoteSchema = z.object({ line: z.number().int(), text: z.string() });

/** The user's facts that are not already resume bullets: the other things they wrote down. */
export function otherFacts(profile: Profile): ReturnType<typeof shareableFacts> {
  const bullets = new Set([...profile.master.experience, ...profile.master.projects].flatMap((e) => e.bullets.map((b) => b.id)));
  return shareableFacts(profile.facts.filter((f) => !bullets.has(f.id)));
}

/** The job with this id, or a refusal that says where job ids come from. */
export function needJob(ctx: ToolContext, id: number): StoredJob {
  const job = ctx.store.job(id);
  if (!job) throw new Refusal(`There is no job ${id} in the user's Tukole folder. find_jobs gives job ids, and get_job with a url adds a job from a link.`);
  return job;
}

/** The job with its posting text, read now when it was not read before and kept for next time. */
export async function withPosting(ctx: ToolContext, job: StoredJob): Promise<StoredJob> {
  if (job.description !== null) return job;
  await ctx.progress("reading the posting");
  const posting = await ctx.readPosting(job, ctx.signal).catch(() => null);
  if (!posting || posting.text.trim() === "") return job;
  const facts = extractFacts(posting.text, posting.hadHiddenText);
  const flags = [...new Set([...facts.flags, ...job.flags.filter((f) => f === "hidden_text")])];
  ctx.store.setPosting(job.id, posting.text, { flags, payMin: facts.pay?.min ?? null, payMax: facts.pay?.max ?? null, yearsRequired: facts.yearsRequired });
  return ctx.store.job(job.id)!;
}

/** A stored job as the posting reader (askPosting) takes it. */
export const forPosting = (job: StoredJob) => ({
  description: job.description ?? "",
  flags: job.flags,
  payMin: job.payMin,
  payMax: job.payMax,
  payCurrency: job.payCurrency,
  location: job.location,
  remote: job.remote,
  yearsRequired: job.yearsRequired,
});

const words = (text: string): Set<string> => new Set((text.toLowerCase().match(/[a-z0-9+#.]{3,}/g) ?? []).filter((w) => !/^(the|and|for|with|you|your|our|are|will|this|that|from|have|has|was|were|who|what|how|all|any|can|not|but)$/.test(w)));

/** The facts that share the most words with a text, best first. */
export function closest<T extends { text: string }>(items: readonly T[], text: string, max: number): T[] {
  const wanted = words(text);
  return [...items]
    .map((item, at) => ({ item, at, score: [...words(item.text)].filter((w) => wanted.has(w)).length }))
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, max)
    .map((x) => x.item);
}
