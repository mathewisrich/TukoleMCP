/**
 * The job systems (applicant tracking systems) whose public boards Tukole knows. A board is named by its system
 * and a token. "manual" is a job brought in by a link, with no board behind it.
 *
 * Token shapes: a Workday token is "{tenant}/wd{N}/{site}"; an iCIMS token is the site's subdomain
 * ("careers-acme"); Oracle is "{pod}.fa[.{region}]/{site}"; SuccessFactors is "{careerN host}/{company}" or a
 * career site's host; UKG is "{host}/{TENANT}/{board guid}"; Eightfold is "{subdomain}/{company domain}";
 * Paylocity and ADP are a GUID; Phenom is a site's host or its phenompeople.com name; Avature is
 * "{company}/{portal}". The others are the company's name as the system writes it.
 *
 * Workday boards are read through their public search service, gently (feeds/workday.ts). Tukole's browser never
 * opens a Workday page.
 */
export const ATS_KINDS = [
  "greenhouse", "lever", "ashby", "workable", "bamboohr", "breezy", "pinpoint", "gem",
  "workday", "smartrecruiters", "recruitee", "personio", "teamtailor", "rippling", "kula", "jazzhr", "jobvite", "icims",
  "oracle", "successfactors", "ukg", "eightfold", "paylocity", "adp", "phenom", "avature",
  "manual",
] as const;

export type AtsKind = (typeof ATS_KINDS)[number];

/** Each job system's own name, as a person would write it. */
export const ATS_NAMES: Readonly<Record<AtsKind, string>> = {
  greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workable: "Workable", bamboohr: "BambooHR", breezy: "Breezy HR", pinpoint: "Pinpoint",
  gem: "Gem", workday: "Workday", smartrecruiters: "SmartRecruiters", recruitee: "Recruitee", personio: "Personio", teamtailor: "Teamtailor",
  rippling: "Rippling", kula: "Kula", jazzhr: "JazzHR", jobvite: "Jobvite", icims: "iCIMS", oracle: "Oracle", successfactors: "SuccessFactors",
  ukg: "UKG", eightfold: "Eightfold", paylocity: "Paylocity", adp: "ADP", phenom: "Phenom", avature: "Avature", manual: "a link",
};

/** Search hint only. An employer may offer a guest route, and a redirect can reveal a sign-in later. */
export function accountLikely(url: string, ats?: AtsKind): boolean {
  if (ats && ["workday", "icims", "oracle", "successfactors"].includes(ats)) return true;
  try {
    const host = new URL(url).hostname.replace(/\.$/, "");
    return /(^|\.)(myworkdayjobs\.com|myworkdaysite\.com|workday\.com|icims\.com|taleo\.net|successfactors\.(com|eu)|oraclecloud\.com|nvidia\.eightfold\.ai)$/i.test(host);
  } catch {
    return false;
  }
}
