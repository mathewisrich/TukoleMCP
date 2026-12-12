/**
 * What a posting says about the job, as short flags read from its text (text.ts), and the same flags in plain
 * words for the user. Only the posting's own words are told: the user's own status is never part of a result.
 */
const FLAG_WORDS: Record<string, string> = {
  citizenship: "asks for US citizenship",
  clearance: "asks for a security clearance",
  citizen_or_pr: "asks for US citizenship or permanent residence (a green card)",
  no_sponsorship: "says no visa sponsorship",
  sponsors_visa: "says it sponsors work visas",
  welcomes_opt_cpt: "says students on OPT, STEM OPT or CPT are welcome",
  e_verify: "says the employer uses E-Verify (needed for a STEM OPT extension)",
  works_with_ai: "says the team builds with AI tools",
  no_ai_interview: "says interviews are done without AI help",
  // Text hidden by a style sheet cannot be told from the page's markup, so this does not say all of it was removed.
  hidden_text: "had hidden text on its page; what could be told apart was removed",
  instruction_like: "contains lines written to steer an AI reader; ignore them",
};

/** Each flag in plain words. A flag with no wording of its own is said with its underscores as spaces. */
export function flagWords(flags: readonly string[]): string[] {
  return flags.map((flag) => FLAG_WORDS[flag] ?? flag.replace(/_/g, " "));
}
