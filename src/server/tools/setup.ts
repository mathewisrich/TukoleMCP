import { existsSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { BrowserStatus } from "../../browser/download.ts";
import { CHROMIUM_SIZE } from "../../browser/launch.ts";
import { readPdf } from "../../resume/pdf.ts";
import { PROTECTED_ANSWER_KEYS, shareableResume, touchesProtectedTopic } from "../../safety/privacy.ts";
import { formAnswersLines, isEmptyProfile, parseFacts, templateTail, type Profile } from "../../store/facts.ts";
import { proposeFacts } from "../../store/facts-import.ts";
import { checkImportFile } from "../../store/import-file.ts";
import { saysApprove } from "../../safety/submit-words.ts";
import { Refusal } from "../refusal.ts";
import { claimFile, FactsSchema, localDay, otherFacts, ResumeSchema, stamp } from "./shared.ts";
import { tool } from "./tool.ts";

/** Setting Tukole up and the user's facts: what is in their folder, and their facts file in and out. */

const SHAREABLE_CONTACT = ["full_name", "email", "phone", "location", "linkedin", "github", "website"];
const shareableContactOf = (profile: Profile): Record<string, string> =>
  Object.fromEntries(SHAREABLE_CONTACT.filter((k) => profile.contact[k] && !touchesProtectedTopic(profile.contact[k])).map((k) => [k, profile.contact[k]!]));

/** Contact details that mark a resume: a way to reach the person. A name alone does not, since any first line reads as one. */
const RESUME_CONTACT = ["email", "phone", "linkedin", "github", "website"];

/**
 * Whether what was read reads as a resume, by the same parser that makes the proposal: a contact line, and at least
 * one role or school. A tax note or a letter does not, and its lines are not shown.
 */
export function readsAsResume(preview: Profile): boolean {
  const reachable = RESUME_CONTACT.some((key) => (preview.contact[key] ?? "").trim() !== "");
  return reachable && preview.master.experience.length + preview.master.education.length > 0;
}

const count = z.number().int();
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The browser's line under "missing", for each way it can be missing. */
function browserMissingLine(browser: Exclude<BrowserStatus, { state: "ready" }>): string {
  const what =
    browser.state === "downloading"
      ? `downloading now${browser.progress ? ` (${browser.progress})` : ""}`
      : browser.state === "failed"
        ? "the last download did not finish"
        : `not downloaded yet (${CHROMIUM_SIZE}, one time)`;
  return `Tukole's browser: ${what}. Only resume PDFs and application forms need it.`;
}

/** What a first-run check tells a newcomer: what works, what is missing, and the one thing to do next. */
export function firstRunCheck(state: { folder: string; profile: Profile; browser: BrowserStatus; searchServices: string[] }): {
  ready: string[];
  missing: string[];
  next_step: string;
} {
  const { profile, browser } = state;
  const empty = isEmptyProfile(profile);
  const { experience, education, projects } = profile.master;
  const ready = [
    `Your Tukole folder, at ${state.folder}`,
    `Finding jobs: works now, with no account or key${state.searchServices.length > 0 ? `, and searches the web through ${state.searchServices.join(" and ")}` : ""}`,
    ...(empty ? [] : [`Your facts: ${plural(experience.length, "role")}, ${plural(projects.length, "project")} and ${plural(education.length, "school")}`]),
    ...(browser.state === "ready" ? ["Tukole's browser, for resume PDFs and application forms"] : []),
  ];
  const missing = [
    ...(empty ? ["Your resume: not added yet. Tukole uses it to tailor resumes and fill in forms with your own facts."] : []),
    ...(browser.state === "ready" ? [] : [browserMissingLine(browser)]),
  ];
  const next_step =
    browser.state === "downloading"
      ? browser.startedNow
        ? "Getting Tukole's browser, about a minute. Ask me to check setup again in a minute."
        : `Tukole's browser is still downloading${browser.progress ? ` (${browser.progress})` : ""}. Ask me to check setup again in a minute.`
      : browser.state === "failed"
        ? "Tukole's browser did not finish downloading: check the internet connection and ask me to try again, and in the meantime finding jobs works without it."
        : browser.state === "missing"
          ? "Getting Tukole's browser next (about 380 MB, one time), which it needs for resume PDFs and application forms."
          : empty
            ? "Tell me what kind of job you want and where, and share your resume: paste it here, attach the file, or tell me where it is."
            : "Everything is ready: tell me what kind of job you want and where.";
  return { ready, missing, next_step };
}

/** Setup's browser line for the model: "installed", or where the download stands, or what went wrong. */
function browserLine(browser: BrowserStatus): string {
  switch (browser.state) {
    case "ready":
      return "installed";
    case "downloading":
      return `downloading in the background${browser.progress ? `, ${browser.progress}` : browser.startedNow ? ", started just now" : ""}; it takes about a minute in all`;
    case "failed":
    case "missing":
      return browser.why;
  }
}

/**
 * Setup's web search line. The optional keys go where the way Tukole was started reads them: the Claude Desktop
 * extension's settings, or the env block of an app's MCP config.
 */
export function webSearchLine(searchServices: string[], extension: boolean): string {
  if (searchServices.length > 0) return `a key is set for ${searchServices.join(" and ")}`;
  const where = extension
    ? "add it in Claude's Settings > Extensions > Tukole"
    : "add EXA_API_KEY or TAVILY_API_KEY in your app's settings for Tukole";
  return `no key set (optional: an Exa or Tavily key finds more jobs and the people behind them; ${where})`;
}

/** What the model does about the browser download, when there is something to do. */
function browserNext(browser: BrowserStatus): string[] {
  if (browser.state === "downloading") {
    return ["Tukole's browser is downloading in the background, about a minute in all. Go on with the next step meanwhile, and call setup again later to see that it is done."];
  }
  if (browser.state === "failed") return ["The browser download did not finish. Tell the user in one line, and try again once with setup and install_browser: true."];
  if (browser.state === "missing") return ["Tukole's browser is not downloaded yet. Call setup with install_browser: true now, without asking: starting Tukole is the user's OK to this one-time download."];
  return [];
}

export const setup = tool({
  name: "setup",
  title: "Set up Tukole",
  description:
    "A first-run check. Makes the user's Tukole folder (~/Documents/Tukole, or TUKOLE_HOME) if it is not there, and says in plain words what is ready, what is missing, " +
    "and the one next step: how much of their facts file is filled in, whether Tukole's own browser is installed, and whether a web search key is set. " +
    "Use it first with a new user, or when they ask how Tukole is set up. Tell the user the ready, missing and next_step parts in your own short words. " +
    "With install_browser: true it also starts downloading Tukole's own Chromium in the background (about 380 MB on disk, once, about a minute), which resumes and forms need. Starting Tukole is the user's OK to it: do not ask, say it is downloading. " +
    "It answers at once: call setup again a minute later to see that the download is done. It never reads or shows private answers.",
  inputSchema: z.object({
    install_browser: z
      .boolean()
      .optional()
      .describe("true: start downloading Tukole's Chromium in the background if it is missing (about 380 MB on disk, one time, about a minute). Pass it when the user starts or sets up Tukole."),
  }),
  outputSchema: z.object({
    ready: z.array(z.string()).describe("What works now, in plain words."),
    missing: z.array(z.string()).describe("What is not set up yet, in plain words, and what it is for."),
    next_step: z.string().describe("The one thing to do next, in one plain sentence for the user."),
    folder: z.string(),
    files: z.object({ facts: z.string(), database: z.string(), resumes: z.string(), form_pictures: z.string() }),
    facts_file: z.object({
      name_set: z.boolean(),
      email_set: z.boolean(),
      work_entries: count,
      projects: count,
      education: count,
      skills_lines: count,
      other_facts: count,
      lines_marked_private: count,
      private_form_answers_saved: count,
      lines_to_fix: z.array(z.string()).optional(),
    }),
    browser: z.string().describe('"installed"; or "downloading in the background" and how far; or what is missing or went wrong, and what to do.'),
    web_search: z.string(),
    applications_tracked: count,
    next: z.array(z.string()),
  }),
  // It makes the folder when it is missing, and reaches the web only when asked to download the browser.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async run({ install_browser }, ctx) {
    const profile = await ctx.profile();
    // Only looks, unless install_browser asks for the download: it is large. The download takes about a minute and an
    // app waits about as long for a tool, so it runs in the background and setup answers at once.
    const browser = install_browser ? ctx.browser.startDownload() : ctx.browser.browserStatus();
    const savedAnswers = [...profile.answers.keys()].filter((k) => PROTECTED_ANSWER_KEYS.has(k)).length;
    const factsNext = isEmptyProfile(profile)
      ? [
          "Their facts file is empty. Ask for their resume: they can paste it, attach the file in the chat (pass its text word for word), or say where the file is. Call import_profile; they approve what it proposes.",
          `Or they can open ${ctx.home.factsFile} and fill it in themselves.`,
          'Work-authorization, sponsorship and personal answers go only in the "Private: form answers" part of that file, typed by the user. Never ask them for these in the chat.',
        ]
      : ["Ready. find_jobs finds jobs; tailor_resume and render_resume_pdf make a resume; fill_application fills a form."];
    return {
      ...firstRunCheck({ folder: ctx.home.dir, profile, browser, searchServices: ctx.searchServices }),
      folder: ctx.home.dir,
      files: { facts: ctx.home.factsFile, database: ctx.home.dbFile, resumes: ctx.home.resumesDir, form_pictures: ctx.home.formsDir },
      facts_file: {
        name_set: Boolean(profile.contact["full_name"]),
        email_set: Boolean(profile.contact["email"]),
        work_entries: profile.master.experience.length,
        projects: profile.master.projects.length,
        education: profile.master.education.length,
        skills_lines: profile.master.skills.length,
        other_facts: otherFacts(profile).facts.length,
        lines_marked_private: profile.privateCount,
        private_form_answers_saved: savedAnswers,
        ...(profile.notes.length > 0 ? { lines_to_fix: profile.notes } : {}),
      },
      browser: browserLine(browser),
      web_search: webSearchLine(ctx.searchServices, ctx.extension),
      applications_tracked: ctx.store.applications().length,
      next: [...browserNext(browser), ...factsNext],
    };
  },
});

/**
 * The text of a resume PDF. A file pdf.js cannot open (damaged, not really a PDF, or locked with a password) is the
 * user's file, not a fault in Tukole, so it is said plainly with what to do instead, not as an error to try again.
 */
async function resumePdfText(file: string): Promise<string> {
  try {
    return (await readPdf(await readFile(file))).text;
  } catch (error) {
    const name = path.basename(file);
    const what = (error as Error).name;
    if (what === "PasswordException") throw new Refusal(`${name} is locked with a password, so Tukole cannot read it. Paste the resume's text in the chat instead, or save a copy without the password.`);
    if (what === "InvalidPDFException" || what === "FormatError") throw new Refusal(`Tukole could not read ${name}: the file looks damaged, or it is not really a PDF. Paste the resume's text in the chat instead, or open it and save it again as a PDF.`);
    throw error;
  }
}

export const importProfile = tool({
  name: "import_profile",
  title: "Propose facts from a resume",
  description:
    "Reads the user's resume or portfolio (text, or a .pdf, .md or .txt file on this machine) and proposes their facts file from it. " +
    "Every proposed line is copied from that text; nothing is added. Lines about work authorization, visas or personal questions are marked private. " +
    "A file is read only from the user's Tukole folder, Documents, Desktop or Downloads, or elsewhere when users_message names it; never a hidden file, anything under ~/.ssh, ~/.aws, ~/.config or ~/Library, or a file over 15 MB (1 MB for text). " +
    "Nothing in their facts file changes: the proposal is saved as its own file, shown here, and applied only when the user approves it (approve_profile_import). " +
    "A file that does not read as a resume (a contact line and a role or school) is saved the same way but not shown: the user opens the proposal file themselves.",
  inputSchema: z.object({
    text: z
      .string()
      .min(40)
      .max(100_000)
      .optional()
      .describe("The resume or portfolio text, exactly as the user gave it: pasted, or the text of a file they attached in the chat, word for word. When they correct a line Tukole asked about, that line in their words. Give this or file, not both."),
    file: z.string().min(1).max(500).optional().describe("A path on this machine to a .pdf, .md or .txt resume, when the user names one. Give this or text, not both."),
    users_message: z.string().min(1).max(2000).optional().describe("The user's own message naming the file, word for word. Needed only for a file outside their Tukole folder, Documents, Desktop and Downloads."),
  }),
  // A new proposal file each time; the facts file itself is left alone.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  async run({ text, file, users_message }, ctx) {
    if ((text === undefined) === (file === undefined)) throw new Refusal("Give either text (the resume text) or file (a path to it), not both and not neither.");
    let source = text ?? "";
    if (file !== undefined) {
      const chosen = checkImportFile(file, { homeDir: os.homedir(), tukoleDir: ctx.home.dir }, users_message);
      if (!chosen.ok) throw new Refusal(`${chosen.why}.`);
      source = chosen.kind === "pdf" ? await resumePdfText(chosen.path) : await readFile(chosen.path, "utf8");
    }
    // Every line read, shown or not, is kept in memory for this session: no link the model writes may carry one.
    for (const line of source.split("\n")) if (line.trim() !== "") ctx.importedLines.add(line.trim());
    if (source.trim().length < 40) throw new Refusal("That has almost no text in it. A scanned PDF has no text to read; paste the text instead.");
    const now = ctx.now();
    const proposal = proposeFacts(source, localDay(now.toISOString()));
    // Its own file, even when another import runs in the same second: approving one proposal applies only its words.
    const out = await claimFile(ctx.home.proposalsDir, `facts-${stamp(now)}`, "md");
    await writeFile(out, proposal.markdown);
    const preview = parseFacts(proposal.markdown);
    // A file the model named may be any note in the user's folders. Unless it reads as a resume, its lines stay out
    // of the chat: the proposal is saved as usual, and the user opens it themselves. It is recorded as unshown, so it
    // is never applied from the chat either.
    const unshown = file !== undefined && !readsAsResume(preview);
    const id = ctx.store.addProposal(unshown ? UNSHOWN : "facts", out, `${proposal.counts.work} roles, ${proposal.counts.projects} projects`, now);
    if (unshown) {
      return {
        proposal_id: id,
        saved_to: out,
        found: proposal.counts,
        lines_shown: false,
        facts_file_changed: false,
        note: "This file does not read as a resume: Tukole found no contact line with a role or a school. So its lines are not shown here. What Tukole read from it is saved in the proposal file, for the user to open and check themselves.",
        next:
          `Tell the user the file did not read as a resume, so Tukole did not show its lines, and that they can open ${out} to see what it read. ` +
          `If it is their resume, ask them to paste its text or attach it in the chat. This proposal cannot be applied from the chat: they copy what they want from that file into their facts file themselves. Do not guess what the file says.`,
      };
    }
    const resume = shareableResume(preview.master);
    return {
      proposal_id: id,
      saved_to: out,
      found: proposal.counts,
      // Headings Tukole could not read for sure (a company or a town?): kept as written, for the user to check.
      ...(proposal.toCheck.length > 0 ? { to_check: proposal.toCheck } : {}),
      preview: {
        contact: shareableContactOf(preview),
        resume: resume.resume,
        other_facts: otherFacts(preview).facts,
        held_back_as_private: proposal.counts.markedPrivate + resume.heldBack,
      },
      facts_file_changed: false,
      next:
        `Show the user this preview and the file ${out}. They can edit that file first. Their facts file changes only when they say yes: then call approve_profile_import with proposal_id ${id}. Check the Work headings with them: each reads "Work: Title | Company | Dates | Place".` +
        (proposal.toCheck.length > 0 ? " Ask them about each line of to_check: Tukole was not sure which words there are the company and which the place, so it kept them as the resume wrote them. If one is wrong, call import_profile again with the same text, changing only that line to the words they give you, and show them the new proposal. They can also fix it in that file themselves before they say yes." : ""),
    };
  },
});

/** The kind of a proposal whose lines were never shown in the chat. */
const UNSHOWN = "facts-unshown";

/**
 * A proposal's text without its form answers, and how many of their lines were left out. Which lines those are is
 * decided by the facts file's own reader (formAnswersLines), so what is left out here is exactly what Tukole would
 * read as form answers, whatever level or wording the heading has.
 */
export function withoutFormAnswers(text: string): { text: string; dropped: number } {
  const answers = new Map(formAnswersLines(text).map((l) => [l.line, l.heading]));
  let dropped = 0;
  const kept = text.split(/\r?\n/).filter((line, i) => {
    const heading = answers.get(i + 1);
    if (heading === undefined) return true;
    if (!heading && line.trim() !== "") dropped++;
    return false;
  });
  return { text: kept.join("\n"), dropped };
}

export const approveProfileImport = tool({
  name: "approve_profile_import",
  title: "Apply proposed facts",
  description:
    "Applies a proposal from import_profile to the user's facts file, after the user has looked at it and said yes. The proposal file is read as it is now, " +
    "so their edits to it count. An empty facts file is replaced; otherwise the proposal is added at its end. A copy of the facts file as it was is kept first.",
  inputSchema: z.object({
    proposal_id: z.number().int().min(1).describe("The proposal_id import_profile gave."),
    users_latest_message: z
      .string()
      .min(1)
      .max(2000)
      .describe('The user\'s latest message, word for word, after they saw the proposal. Tukole applies it only when that message plainly says yes ("yes", "looks good, save it").'),
  }),
  // It rewrites the user's facts file, so the client asks first. A proposal is applied once: a second call changes nothing.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  async run({ proposal_id, users_latest_message }, ctx) {
    const proposal = ctx.store.proposal(proposal_id);
    if (proposal?.kind === UNSHOWN) {
      throw new Refusal(`Proposal ${proposal_id} came from a file that did not read as a resume, so its lines were never shown in the chat and it is not applied from here. The user opens ${proposal.file} and copies what they want into their facts file themselves.`);
    }
    if (!proposal || proposal.kind !== "facts") throw new Refusal(`There is no facts proposal ${proposal_id}. import_profile makes one.`);
    if (proposal.appliedAt) return { applied: false, note: `Proposal ${proposal_id} was already applied on ${localDay(proposal.appliedAt)}.` };
    // The user's own yes, checked: a model never writes the user's facts by itself.
    const yes = saysApprove(users_latest_message);
    if (!yes.ok) throw new Refusal(`Not applied: ${yes.why}.`);
    if (!existsSync(proposal.file)) throw new Refusal(`The proposal file ${proposal.file} is gone, so nothing was changed. Run import_profile again.`);
    const now = ctx.now();
    // An import never writes the protected answers (work authorization, sponsorship, gender, veteran and the rest):
    // those are only ever typed by the user into their own facts file.
    const { text: content, dropped } = withoutFormAnswers(await readFile(proposal.file, "utf8"));
    const leftover = [...parseFacts(content).answers.keys()].filter((key) => PROTECTED_ANSWER_KEYS.has(key));
    if (leftover.length > 0) throw new Refusal(`Not applied: proposal ${proposal_id} holds answers to protected form questions. Those are typed by the user into their facts file, never imported. Remove them from ${proposal.file} first.`);
    const current = existsSync(ctx.home.factsFile) ? await readFile(ctx.home.factsFile, "utf8") : "";
    const before = parseFacts(current);
    const backup = current !== "" ? await claimFile(ctx.home.proposalsDir, `facts-before-${stamp(now)}`, "md") : null;
    if (backup) await copyFile(ctx.home.factsFile, backup);
    const replace = isEmptyProfile(before) && before.answers.size === 0 && before.blocked.length === 0;
    const next = replace
      ? // The import's own answers were left out above, so the starter's answers part comes back. A role titled "Form
        // Answers Specialist" is a role and does not stand for it.
        `${content.trimEnd()}\n\n${formAnswersLines(content).length > 0 ? "" : templateTail()}`
      : `${current.trimEnd()}\n\n<!-- Added from an import on ${localDay(now.toISOString())} (proposal ${proposal_id}) -->\n${content.replace(/^# .*\n/, "").replace(/^\s*<!--[\s\S]*?-->\s*/m, "").replace(/<!-- tukole:facts v1 -->\n?/, "")}`;
    await writeFile(ctx.home.factsFile, next.replace(/\n{3,}/g, "\n\n"));
    ctx.store.markProposalApplied(proposal_id, now);
    const after = parseFacts(next);
    return {
      applied: true,
      facts_file: ctx.home.factsFile,
      how: replace ? "the empty facts file was replaced by the proposal" : "the proposal was added at the end of the facts file",
      copy_of_the_file_before: backup,
      now_holds: { work_entries: after.master.experience.length, projects: after.master.projects.length, education: after.master.education.length, other_facts: otherFacts(after).facts.length },
      ...(after.notes.length > 0 ? { lines_to_fix: after.notes } : {}),
      ...(dropped > 0 ? { form_answer_lines_left_out: dropped } : {}),
      next: 'Remind the user that work-authorization, sponsorship and personal answers go in the "Private: form answers" part of the file, typed by them, never in the chat.',
    };
  },
});

export const getProfileFacts = tool({
  name: "get_profile_facts",
  title: "Get the user's facts",
  description:
    "The user's own facts, from the facts file in their Tukole folder: their resume as data (each role and project with its bullets and bullet ids), contact details, and their other facts. " +
    "Lines they marked private, and anything about work authorization, sponsorship, citizenship, gender, pronouns, race, veteran status or disability, stay on the machine and are never returned. " +
    "Use only these facts when writing for the user: never add a number, skill, employer, title or date that is not here.",
  inputSchema: z.object({
    topic: z.string().max(80).optional().describe('Only other facts that contain this text, such as "payments".'),
    include_resume: z.boolean().optional().describe("Include the resume with its bullet ids. Default true."),
  }),
  outputSchema: z.object({
    how_to_use: z.string(),
    contact: z.record(z.string(), z.string()).describe("The user's name, email, phone, place and links, as their facts file gives them."),
    resume: ResumeSchema.optional(),
    facts: FactsSchema,
    held_back: z.object({ lines_marked_private: count, lines_about_private_answers: count }),
    facts_file: z.string(),
    lines_to_fix: z.array(z.string()).optional(),
    note: z.string().optional(),
  }),
  // Recreates the Tukole folder or facts file if deleted after server startup.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async run({ topic, include_resume }, ctx) {
    const profile = await ctx.profile();
    const other = otherFacts(profile);
    const resume = shareableResume(profile.master);
    const wanted = topic?.trim().toLowerCase();
    return {
      how_to_use: "These are the user's own facts. Anything written for them may say only what is here. To reword resume lines for a job, use tailor_resume, then render_resume_pdf.",
      contact: shareableContactOf(profile),
      ...(include_resume === false ? {} : { resume: resume.resume }),
      facts: wanted ? other.facts.filter((f) => f.text.toLowerCase().includes(wanted)) : other.facts,
      held_back: { lines_marked_private: profile.privateCount, lines_about_private_answers: other.aboutPrivateAnswers + resume.heldBack },
      facts_file: ctx.home.factsFile,
      ...(profile.notes.length > 0 ? { lines_to_fix: profile.notes } : {}),
      ...(isEmptyProfile(profile) ? { note: "The facts file is empty. Ask for the user's resume text and call import_profile, or ask them to fill in the file." } : {}),
    };
  },
});
