import { existsSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { readPdf } from "../../resume/pdf.ts";
import { PROTECTED_ANSWER_KEYS, shareableResume, touchesProtectedTopic } from "../../safety/privacy.ts";
import { isEmptyProfile, parseFacts, templateTail, type Profile } from "../../store/facts.ts";
import { proposeFacts } from "../../store/facts-import.ts";
import { checkImportFile } from "../../store/import-file.ts";
import { Refusal } from "../refusal.ts";
import { FactsSchema, otherFacts, ResumeSchema, stamp } from "./shared.ts";
import { tool } from "./tool.ts";

/** Setting Tukole up and the user's facts: what is in their folder, and their facts file in and out. */

const SHAREABLE_CONTACT = ["full_name", "email", "phone", "location", "linkedin", "github", "website"];
const shareableContactOf = (profile: Profile): Record<string, string> =>
  Object.fromEntries(SHAREABLE_CONTACT.filter((k) => profile.contact[k] && !touchesProtectedTopic(profile.contact[k])).map((k) => [k, profile.contact[k]!]));

const count = z.number().int();

export const setup = tool({
  name: "setup",
  title: "Set up Tukole",
  description:
    "Makes the user's Tukole folder (~/Documents/Tukole, or TUKOLE_HOME) if it is not there, and says what is in it: how much of their facts file is filled in, " +
    "whether Tukole's own browser is installed, and whether a web search key is set. Use it first with a new user, or when they ask how Tukole is set up. " +
    "With install_browser: true it also downloads Tukole's own Chromium (about 380 MB on disk, once), which resumes and forms need. It never reads or shows private answers.",
  inputSchema: z.object({
    install_browser: z.boolean().optional().describe("true: download Tukole's Chromium now if it is missing (about 380 MB on disk, one time)."),
  }),
  outputSchema: z.object({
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
    browser: z.string().describe('"installed", or what is missing and how to install it.'),
    web_search: z.string(),
    applications_tracked: count,
    next: z.array(z.string()),
  }),
  // It makes the folder when it is missing, and reaches the web only when asked to download the browser.
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async run({ install_browser }, ctx) {
    const profile = await ctx.profile();
    let browser: string;
    try {
      // Only looks, unless the user asked to install it: the download is large.
      if (install_browser) await ctx.browser.ensureChromium((line) => void ctx.progress(line));
      else await ctx.browser.ensureChromium(() => undefined, false);
      browser = "installed";
    } catch (err) {
      browser = err instanceof Error ? err.message : String(err);
    }
    const savedAnswers = [...profile.answers.keys()].filter((k) => PROTECTED_ANSWER_KEYS.has(k)).length;
    const empty = isEmptyProfile(profile);
    return {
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
      browser,
      web_search: ctx.searchServices.length > 0 ? `a key is set for ${ctx.searchServices.join(" and ")}` : "no key set (optional: EXA_API_KEY or TAVILY_API_KEY in the server's env finds more jobs and the people behind them)",
      applications_tracked: ctx.store.applications().length,
      next: empty
        ? [
            "Their facts file is empty. Ask for their resume or portfolio text (or a path to the file) and call import_profile; they approve what it proposes.",
            `Or they can open ${ctx.home.factsFile} and fill it in themselves.`,
            'Work-authorization, sponsorship and personal answers go only in the "Private: form answers" part of that file, typed by the user. Never ask them for these in the chat.',
          ]
        : ["Ready. find_jobs finds jobs; tailor_resume and render_resume_pdf make a resume; fill_application fills a form."],
    };
  },
});

export const importProfile = tool({
  name: "import_profile",
  title: "Propose facts from a resume",
  description:
    "Reads the user's resume or portfolio (text, or a .pdf, .md or .txt file on this machine) and proposes their facts file from it. " +
    "Every proposed line is copied from that text; nothing is added. Lines about work authorization, visas or personal questions are marked private. " +
    "A file is read only from the user's Tukole folder, Documents, Desktop or Downloads, or elsewhere when users_message names it; never a hidden file, anything under ~/.ssh, ~/.aws, ~/.config or ~/Library, or a file over 15 MB (1 MB for text). " +
    "Nothing in their facts file changes: the proposal is saved as its own file, shown here, and applied only when the user approves it (approve_profile_import).",
  inputSchema: z.object({
    text: z.string().min(40).max(100_000).optional().describe("The resume or portfolio text, exactly as the user gave it. Give this or file, not both."),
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
      source = chosen.kind === "pdf" ? (await readPdf(await readFile(chosen.path))).text : await readFile(chosen.path, "utf8");
    }
    if (source.trim().length < 40) throw new Refusal("That has almost no text in it. A scanned PDF has no text to read; paste the text instead.");
    const now = ctx.now();
    const proposal = proposeFacts(source, now.toISOString().slice(0, 10));
    const out = path.join(ctx.home.proposalsDir, `facts-${stamp(now)}.md`);
    await writeFile(out, proposal.markdown);
    const id = ctx.store.addProposal("facts", out, `${proposal.counts.work} roles, ${proposal.counts.projects} projects`, now);
    const preview = parseFacts(proposal.markdown);
    const resume = shareableResume(preview.master);
    return {
      proposal_id: id,
      saved_to: out,
      found: proposal.counts,
      preview: {
        contact: shareableContactOf(preview),
        resume: resume.resume,
        other_facts: otherFacts(preview).facts,
        held_back_as_private: proposal.counts.markedPrivate + resume.heldBack,
      },
      facts_file_changed: false,
      next: `Show the user this preview and the file ${out}. They can edit that file first. Their facts file changes only when they say yes: then call approve_profile_import with proposal_id ${id}. Check the Work headings with them: each reads "Work: Title | Company | Dates | Place".`,
    };
  },
});

export const approveProfileImport = tool({
  name: "approve_profile_import",
  title: "Apply proposed facts",
  description:
    "Applies a proposal from import_profile to the user's facts file, after the user has looked at it and said yes. The proposal file is read as it is now, " +
    "so their edits to it count. An empty facts file is replaced; otherwise the proposal is added at its end. A copy of the facts file as it was is kept first.",
  inputSchema: z.object({ proposal_id: z.number().int().min(1).describe("The proposal_id import_profile gave.") }),
  // It rewrites the user's facts file, so the client asks first. A proposal is applied once: a second call changes nothing.
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  async run({ proposal_id }, ctx) {
    const proposal = ctx.store.proposal(proposal_id);
    if (!proposal || proposal.kind !== "facts") throw new Refusal(`There is no facts proposal ${proposal_id}. import_profile makes one.`);
    if (proposal.appliedAt) return { applied: false, note: `Proposal ${proposal_id} was already applied on ${proposal.appliedAt.slice(0, 10)}.` };
    if (!existsSync(proposal.file)) throw new Refusal(`The proposal file ${proposal.file} is gone, so nothing was changed. Run import_profile again.`);
    const now = ctx.now();
    const content = await readFile(proposal.file, "utf8");
    const current = existsSync(ctx.home.factsFile) ? await readFile(ctx.home.factsFile, "utf8") : "";
    const before = parseFacts(current);
    const backup = path.join(ctx.home.proposalsDir, `facts-before-${stamp(now)}.md`);
    if (current !== "") await copyFile(ctx.home.factsFile, backup);
    const replace = isEmptyProfile(before) && before.answers.size === 0 && before.blocked.length === 0;
    const next = replace
      ? `${content.trimEnd()}\n\n${/form answers/i.test(content) ? "" : templateTail()}`
      : `${current.trimEnd()}\n\n<!-- Added from an import on ${now.toISOString().slice(0, 10)} (proposal ${proposal_id}) -->\n${content.replace(/^# .*\n/, "").replace(/^\s*<!--[\s\S]*?-->\s*/m, "").replace(/<!-- tukole:facts v1 -->\n?/, "")}`;
    await writeFile(ctx.home.factsFile, next.replace(/\n{3,}/g, "\n\n"));
    ctx.store.markProposalApplied(proposal_id, now);
    const after = parseFacts(next);
    return {
      applied: true,
      facts_file: ctx.home.factsFile,
      how: replace ? "the empty facts file was replaced by the proposal" : "the proposal was added at the end of the facts file",
      copy_of_the_file_before: current !== "" ? backup : null,
      now_holds: { work_entries: after.master.experience.length, projects: after.master.projects.length, education: after.master.education.length, other_facts: otherFacts(after).facts.length },
      ...(after.notes.length > 0 ? { lines_to_fix: after.notes } : {}),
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
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
