import { changeFormAnswer, fillApplication, submitApplication } from "./tools/apply.ts";
import { askAboutJob, getJob } from "./tools/ask.ts";
import { findJobs, saveJob } from "./tools/find.ts";
import { draftOutreach, findPeople } from "./tools/people.ts";
import { approveResume, checkResume, renderResumePdf, tailorResume } from "./tools/resume.ts";
import { approveProfileImport, getProfileFacts, importProfile, setup } from "./tools/setup.ts";
import type { Tool } from "./tools/tool.ts";
import { listApplications, markNotSent, recordApplication } from "./tools/track.ts";

/**
 * Every tool Tukole serves, in the order a client lists them. Each group lives in its own file under tools/, with
 * the helpers several groups share in tools/shared.ts.
 */
export const TOOLS: readonly Tool[] = [
  setup,
  importProfile,
  approveProfileImport,
  getProfileFacts,
  findJobs,
  getJob,
  askAboutJob,
  saveJob,
  tailorResume,
  checkResume,
  renderResumePdf,
  approveResume,
  fillApplication,
  changeFormAnswer,
  submitApplication,
  findPeople,
  draftOutreach,
  listApplications,
  recordApplication,
  markNotSent,
];
