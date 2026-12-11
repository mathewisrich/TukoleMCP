/**
 * Where a job's application form is, from its posting URL. Each job board
 * keeps the form at a fixed place next to the posting.
 */
export function applyUrl(ats: string, jobUrl: string): string {
  const clean = jobUrl.replace(/[?#].*$/, "").replace(/\/+$/, "");
  // A job the user brought in by link: the link itself says which job system it is on.
  if (ats === "manual") {
    if (/\/\/jobs\.ashbyhq\.com\//i.test(clean)) return applyUrl("ashby", jobUrl);
    if (/\/\/jobs\.lever\.co\//i.test(clean)) return applyUrl("lever", jobUrl);
    if (/\/\/apply\.workable\.com\//i.test(clean)) return applyUrl("workable", jobUrl);
    return jobUrl;
  }
  if (ats === "ashby" && !clean.endsWith("/application")) return `${clean}/application`;
  if (ats === "lever" && !clean.endsWith("/apply")) return `${clean}/apply`;
  if (ats === "workable" && !clean.endsWith("/apply")) return `${clean}/apply`;
  // Greenhouse and the others show the form on the posting page itself.
  return jobUrl;
}
