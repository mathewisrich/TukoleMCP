import type { AtsKind } from "./ats.ts";

/**
 * How each job system's addresses name a company's board. The first group is
 * the board's token, unless a pattern says how to build it from its groups.
 */
type Pattern = readonly [AtsKind, RegExp, ((m: RegExpExecArray) => string)?];

/** A Workday board's token is "{tenant}/wd{N}/{site}". A language code ("en-US") is not a site. */
const workday = (tenant: number, wd: number, site: number) => (m: RegExpExecArray): string =>
  /^[a-z]{2}-[a-z]{2}$/i.test(m[site]!) ? "" : `${m[tenant]!.toLowerCase()}/${m[wd]!.toLowerCase()}/${m[site]!}`;

/** An Oracle site's token is "{pod}.fa[.{region}]/{site}"; a site number keeps its capitals ("CX_1001"). */
const oracle = (m: RegExpExecArray): string => `${m[1]!.toLowerCase()}/${/^cx(?:_\d+)?$/i.test(m[2]!) ? m[2]!.toUpperCase() : m[2]!}`;

const PATTERNS: readonly Pattern[] = [
  ["ashby", /(?:jobs\.ashbyhq\.com|api\.ashbyhq\.com\/posting-api\/job-board)\/([A-Za-z0-9._-]+)/],
  ["greenhouse", /greenhouse\.io\/embed\/job_board(?:\/js)?\?for=([A-Za-z0-9_-]+)/],
  ["greenhouse", /boards-api\.greenhouse\.io\/v1\/boards\/([A-Za-z0-9_-]+)/],
  ["greenhouse", /(?:job-boards|boards)(?:\.eu)?\.greenhouse\.io\/([A-Za-z0-9_-]+)/],
  ["lever", /(?:jobs\.lever\.co|api\.lever\.co\/v0\/postings)\/([A-Za-z0-9._-]+)/],
  ["workable", /apply\.workable\.com\/(?:api\/v[0-9]\/(?:widget\/)?accounts\/)?([A-Za-z0-9_-]+)/],
  ["bamboohr", /\/\/([a-z0-9-]+)\.bamboohr\.com/i],
  ["breezy", /\/\/([a-z0-9-]+)\.breezy\.hr/i],
  ["pinpoint", /\/\/([a-z0-9-]+)\.pinpointhq\.com/i],
  ["gem", /jobs\.gem\.com\/([A-Za-z0-9_-]+)/],
  // Workday: {tenant}.wd{N}.myworkdayjobs.com/[locale/]{site}, its search service /wday/cxs/{tenant}/{site}, or the
  // shared host wd{N}.myworkdaysite.com/[locale/]recruiting/{tenant}/{site}.
  ["workday", /\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/wday\/cxs\/[a-z0-9-]+\/([A-Za-z0-9_-]+)/i, workday(1, 2, 3)],
  ["workday", /\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[a-z]{2}\/)?(?!wday\/)([A-Za-z0-9_-]+)/i, workday(1, 2, 3)],
  ["workday", /\/\/(wd\d+)\.myworkdaysite\.com\/(?:wday\/cxs|(?:[a-z]{2}-[a-z]{2}\/)?recruiting)\/([a-z0-9-]+)\/([A-Za-z0-9_-]+)/i, workday(2, 1, 3)],
  ["smartrecruiters", /api\.smartrecruiters\.com\/v1\/companies\/([A-Za-z0-9_-]+)/],
  ["smartrecruiters", /(?:jobs|careers)\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/],
  ["recruitee", /\/\/([a-z0-9-]+)\.recruitee\.com/i],
  ["personio", /\/\/([a-z0-9-]+)\.jobs\.personio\.(?:de|com)/i],
  // A board in Teamtailor's North American region sits at {slug}.na.teamtailor.com; its token keeps the region.
  ["teamtailor", /\/\/([a-z0-9-]+(?:\.na)?)\.teamtailor\.com/i],
  ["rippling", /api\.rippling\.com\/platform\/api\/ats\/v\d\/board\/([A-Za-z0-9_-]+)/],
  ["rippling", /ats\.rippling\.com\/(?:api\/v\d\/board\/)?([A-Za-z0-9_-]+)/],
  ["kula", /careers\.kula\.ai\/(?:api\/internal\/ats_job_posts\?(?:[^#]*&)?accountName=)?([A-Za-z0-9_-]+)/],
  ["jazzhr", /app\.jazz\.co\/feeds\/export\/jobs\/([A-Za-z0-9_-]+)/],
  ["jazzhr", /\/\/([a-z0-9-]+)\.applytojob\.com/i],
  ["jobvite", /jobs\.jobvite\.com\/(?:careers\/)?([A-Za-z0-9_-]+)/],
  ["icims", /\/\/([a-z0-9-]+)\.icims\.com\/jobs\//i],
  ["icims", /\/\/((?:careers|jobs|uscareers|external|internal)-[a-z0-9-]+)\.icims\.com/i],
  // Oracle Recruiting Cloud: a Candidate Experience site, or the search its page sends.
  ["oracle", /\/\/([a-z0-9-]+\.fa(?:\.[a-z0-9-]+)*)\.oraclecloud\.com\/hcmUI\/CandidateExperience\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?sites\/([A-Za-z0-9][A-Za-z0-9_-]{0,59})(?=[/?#"']|$)/i, oracle],
  ["oracle", /\/\/([a-z0-9-]+\.fa(?:\.[a-z0-9-]+)*)\.oraclecloud\.com\/hcmRestApi\/resources\/[^"'\s]*?siteNumber=([A-Za-z0-9][A-Za-z0-9_-]{0,59})/i, oracle],
  // SuccessFactors: a classic career page names its company in ?company=; a career site SAP hosts is its own host.
  ["successfactors", /\/\/(career\d*\.(?:successfactors|sapsf)\.(?:com|eu))\/career\?(?:[^"'\s#]*?&(?:amp;)?)?(?:career_)?company=([A-Za-z0-9_-]{2,40})/i, (m) => `${m[1]!.toLowerCase()}/${m[2]!}`],
  ["successfactors", /\/\/((?!feeds\.)[a-z0-9-]+\.jobs2web\.com)(?=[/?#"']|$)/i, (m) => m[1]!.toLowerCase()],
  ["ukg", /\/\/(recruiting2?\.ultipro\.com|[a-z0-9-]+\.rec\.pro\.ukg\.net)\/([A-Za-z0-9]{2,30})\/JobBoard\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
    (m) => `${m[1]!.toLowerCase()}/${m[2]!.toUpperCase()}/${m[3]!.toLowerCase()}`],
  // Eightfold's search needs the company's own domain, which its links carry as ?domain=.
  ["eightfold", /\/\/([a-z0-9-]+)\.eightfold\.ai\/(?:careers|api\/pcsx\/search|api\/apply\/v2\/jobs)[^"'\s#]*?[?&](?:amp;)?domain=([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i,
    (m) => `${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}`],
  ["paylocity", /recruiting\.paylocity\.com\/recruiting\/jobs\/(?:All|List)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i, (m) => m[1]!.toLowerCase()],
  ["adp", /workforcenow\.adp\.com\/[^"'\s#]*?[?&](?:amp;)?cid=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i, (m) => m[1]!.toLowerCase()],
  ["phenom", /\/\/([a-z0-9-]+)\.phenompeople\.com(?=[/?#"']|$)/i],
  ["avature", /\/\/([a-z0-9-]+)\.avature\.net\/(?:[a-z]{2}_[A-Z]{2}\/)?([A-Za-z0-9_-]{1,60})\/(?:SearchJobs|JobDetail)\b/i, (m) => `${m[1]!.toLowerCase()}/${m[2]!}`],
];

/** Path words and hosts that sit where a token would be but are not one. */
const NOT_A_TOKEN = new Set([
  "embed", "api", "j", "www", "app", "js", "v1", "static", "assets", "cdn", "support", "help", "docs",
  // Pages of the job systems' own sites, and their shared parts.
  "oneclick-ui", "sr-jobs", "_next", "ats-test", "blog", "login", "signin", "careers", "jobs", "wday",
  // Phenom's shared hosts, which every Phenom site loads its files from.
  "pp-cdn", "cdn-stg-static", "static-im", "candidatesupport", "content", "assets-cdn",
]);

/**
 * Reads job-board addresses out of a list of URLs: the links on a company's
 * careers page and the requests that page made. Returns each board once,
 * most-seen first.
 */
export function boardsIn(urls: readonly string[]): [AtsKind, string][] {
  const seen = new Map<string, { board: [AtsKind, string]; count: number }>();
  for (const url of urls) {
    for (const [ats, pattern, build] of PATTERNS) {
      const m = pattern.exec(url);
      if (!m) continue;
      const token = build ? build(m) : m[1];
      // A built token (Workday's) is checked by its own pattern: a Workday site may well be called "Careers".
      if (!token || (!build && NOT_A_TOKEN.has(token.toLowerCase()))) continue;
      const key = `${ats}:${token}`;
      const entry = seen.get(key) ?? { board: [ats, token], count: 0 };
      entry.count++;
      seen.set(key, entry);
      break;
    }
  }
  return [...seen.values()].sort((a, b) => b.count - a.count).map((entry) => entry.board);
}

/** Likely board tokens for a company, from its name and its domain. */
export function guessTokens(name: string, domain: string): string[] {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const dashed = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const host = domain.toLowerCase().split(".")[0] ?? "";
  return [...new Set([slug, dashed, host].filter((token) => token.length >= 2))];
}
