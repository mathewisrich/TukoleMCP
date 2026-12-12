import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { jobText, NEEDS_TEXT_REQUEST, readBoard } from "../feeds.ts";
import { BusyError, ChallengedError, checkedNetwork, getJson, mentionsRemote, ownerFromTitle, PartialBoardError, request, timing, yearlyPay } from "./http.ts";
import { parseIcims } from "./icims.ts";
import { jazzPosted, parseJazz } from "./jazzhr.ts";
import { jobvitePageText, parseJobvite } from "./jobvite.ts";
import { parsePersonio } from "./personio.ts";
import { parseTeamtailor } from "./teamtailor.ts";
import { avatureJobText, avaturePortal, avatureTotal, parseAvaturePage, readAvature } from "./avature.ts";
import { eightfoldSite, readEightfold } from "./eightfold.ts";
import { oracleSite } from "./oracle.ts";
import { parsePaylocity } from "./paylocity.ts";
import { phenomJobText, phenomSiteOf } from "./phenom.ts";
import { parseSuccessFactorsPage, successFactorsJobText, successFactorsTotal } from "./successfactors.ts";
import { ukgBoard } from "./ukg.ts";
import { readWorkday, workdayPosted, workdaySite, workdayText } from "./workday.ts";

/**
 * Every reader is checked against small responses recorded from the real
 * systems (in ./fixtures), with the network replaced. No test goes online.
 */

timing.scale = 0;

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const text = (body: string, status = 200): Response => new Response(body, { status });
const signal = (): AbortSignal => AbortSignal.timeout(10_000);

interface Call {
  url: string;
  body: Record<string, unknown> | undefined;
  agent: string | null;
}

/** Replaces the network for one test: fetch, and the checked connection links go through. Unknown addresses answer 404. */
function serve(t: TestContext, route: (url: string, body: Record<string, unknown> | undefined) => Response | undefined): Call[] {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  const answer = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ url, body, agent: new Headers(init?.headers).get("user-agent") });
    return route(url, body) ?? text("not found", 404);
  };
  globalThis.fetch = answer as typeof fetch;
  t.mock.method(checkedNetwork, "fetch", answer);
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

// ------------------------------------------------------------------ http

test("a busy server is asked again after the wait it names, and the generic agent is sent", async (t) => {
  let n = 0;
  const calls = serve(t, () => (++n < 3 ? json({}, 429, { "retry-after": "2" }) : json({ ok: true })));
  const answer = await getJson("https://example.com/x", signal());
  assert.deepEqual(answer, { status: 200, body: { ok: true }, challenged: false });
  assert.equal(calls.length, 3);
  assert.equal(calls[0]!.agent, "TukoleMCP (open source job search)");
});

test("a server that stays busy is given up on after three tries, and its answer is returned", async (t) => {
  const calls = serve(t, () => json({}, 503));
  assert.equal((await request("https://example.com/x", signal())).status, 503);
  assert.equal(calls.length, 3);
});

test("a dropped connection is tried again; the caller's own stop is not", async (t) => {
  let n = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    if (++n === 1) throw new TypeError("fetch failed");
    return json([]);
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  assert.equal((await request("https://example.com/x", signal())).status, 200);
  assert.equal(n, 2);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(request("https://example.com/x", stopped.signal));
});

test("a checked link's redirects are followed one at a time, and never into a site Tukole does not visit", async (t) => {
  const moved = (to: string, status = 302): Response => new Response(null, { status, headers: { location: to } });
  const calls = serve(t, (url) => {
    if (url === "https://jobs.example.com/a") return moved("/b");
    if (url === "https://jobs.example.com/b") return moved("https://careers.example.org/job/1", 301);
    if (url === "https://careers.example.org/job/1") return text("the posting");
    if (url === "https://jobs.example.com/to-linkedin") return moved("https://www.linkedin.com/jobs/view/1");
    if (url === "https://jobs.example.com/to-network") return moved("http://192.168.1.1/admin");
    return undefined;
  });
  const checked = { checkAddresses: { allowLocal: false } };
  const followed = await request("https://jobs.example.com/a", signal(), checked);
  assert.equal(followed.text, "the posting");
  assert.equal(followed.url, "https://careers.example.org/job/1");
  await assert.rejects(request("https://jobs.example.com/to-linkedin", signal(), checked), /never opens www\.linkedin\.com/);
  await assert.rejects(request("https://jobs.example.com/to-network", signal(), checked), /only public https pages/);
  await assert.rejects(request("https://www.linkedin.com/jobs/view/2", signal(), checked), /never opens/);
  // The refused addresses were never asked for, and a refusal is not retried.
  assert.deepEqual(
    calls.map((c) => c.url),
    ["https://jobs.example.com/a", "https://jobs.example.com/b", "https://careers.example.org/job/1", "https://jobs.example.com/to-linkedin", "https://jobs.example.com/to-network"],
  );
});

test("a firewall's browser check is not asked again", async (t) => {
  const check = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Security Check Enable JavaScript and cookies to continue<script>window._cf_chl_opt = {}</script></body></html>';
  const calls = serve(t, () => text(check, 429));
  const answer = await request("https://example.com/x", signal());
  assert.equal(answer.challenged, true);
  assert.equal(calls.length, 1);
});

test("a server that asks for a longer wait than Tukole keeps is not asked again early", async (t) => {
  const calls = serve(t, () => json({}, 429, { "retry-after": "3600" }));
  assert.equal((await request("https://example.com/x", signal())).status, 429);
  assert.equal(calls.length, 1);
});

test("after a browser check the whole site is left alone, so the next request does not reach it", async (t) => {
  const check = "<html><body>Enable JavaScript and cookies to continue</body></html>";
  const calls = serve(t, () => text(check, 403));
  timing.scale = 1;
  t.after(() => {
    timing.scale = 0;
  });
  assert.equal((await request("https://acme.wd1.challenged-site.test/x", signal())).challenged, true);
  // Another tenant on the same site: refused at once, without a request.
  await assert.rejects(request("https://other.wd5.challenged-site.test/y", signal()), ChallengedError);
  assert.equal(calls.length, 1);
});

test("pay is kept only as a yearly range", () => {
  assert.deepEqual(yearlyPay("100000", "120000", "eur", "year"), { min: 100000, max: 120000, currency: "EUR" });
  assert.deepEqual(yearlyPay("65000.00", "0.00", "USD", "yearly"), { min: 65000, max: 65000, currency: "USD" });
  assert.equal(yearlyPay("3750", "5250", "EUR", "month"), null);
  assert.equal(yearlyPay(null, null, null, null), null);
  assert.equal(yearlyPay("120000", "100000", "USD", "year"), null);
});

test("a careers page title gives the company's name", () => {
  assert.equal(ownerFromTitle("CAREERS AT NVIDIA"), "NVIDIA");
  assert.equal(ownerFromTitle("Barracuda Networks Inc. Careers"), "Barracuda Networks Inc.");
  assert.equal(ownerFromTitle("ASUS USA - Careers"), "ASUS USA");
  assert.equal(ownerFromTitle("Careers"), null);
});

// -------------------------------------------------------- smartrecruiters

test("smartrecruiters: postings are read a hundred at a time, without their text", async (t) => {
  const recorded = JSON.parse(fixture("smartrecruiters-postings.json")) as { content: unknown[] };
  const calls = serve(t, (url) => {
    const offset = Number(new URL(url).searchParams.get("offset"));
    const content = offset === 0 ? Array.from({ length: 100 }, () => recorded.content[0]) : recorded.content;
    return json({ offset, limit: 100, totalFound: 102, content });
  });
  const board = await readBoard("smartrecruiters", "ServiceNow", signal());
  assert.deepEqual(calls.map((c) => c.url), [
    "https://api.smartrecruiters.com/v1/companies/ServiceNow/postings?limit=100&offset=0",
    "https://api.smartrecruiters.com/v1/companies/ServiceNow/postings?limit=100&offset=100",
  ]);
  assert.equal(board?.jobs.length, 102);
  assert.equal(board?.companyName, "ServiceNow");
  const job = board!.jobs[101]!;
  assert.equal(job.title, "Enterprise Sales Associate");
  assert.match(job.url, /^https:\/\/jobs\.smartrecruiters\.com\/ServiceNow\/\d+$/);
  assert.equal(job.description, null);
  assert.ok(job.postedAt);
  assert.equal(NEEDS_TEXT_REQUEST.has("smartrecruiters"), true);
});

test("smartrecruiters: a posting's text joins its sections", async (t) => {
  serve(t, (url) => (/\/postings\/744000166240314$/.test(url) ? json(fixture("smartrecruiters-posting.json")) : undefined));
  const detail = await jobText("smartrecruiters", "ServiceNow", { externalId: "744000166240314", url: "" }, signal());
  assert.match(detail?.description ?? "", /^Company Description\n/);
  assert.match(detail?.description ?? "", /Job Description/);
  assert.equal(detail?.department, "Sales");
});

// ------------------------------------------------------------------ ashby

test("ashby: a job is remote by its workplace type; isRemote counts only when no type is given", async (t) => {
  // Ashby marks hybrid jobs isRemote too (seen on OpenAI's board: "San Francisco", workplaceType Hybrid, isRemote true).
  const job = (id: string, location: string, workplaceType: string | null, isRemote: boolean) => ({
    id, title: `Job ${id}`, location, isRemote, isListed: true, jobUrl: `https://jobs.ashbyhq.com/acme/${id}`, publishedAt: "2026-12-01T00:00:00Z", descriptionPlain: "About the role.",
    ...(workplaceType === null ? {} : { workplaceType }),
  });
  const calls = serve(t, (url) =>
    url === "https://api.ashbyhq.com/posting-api/job-board/the%20acme%20company?includeCompensation=true"
      ? json({
          jobs: [
            job("hybrid", "San Francisco", "Hybrid", true),
            job("remote", "US - Remote", "Remote", true),
            job("onsite", "New York", "OnSite", false),
            job("onsite-marked", "Austin", "OnSite", true),
            job("untyped", "Anywhere in the US", null, true),
            job("untyped-office", "Boston", null, false),
          ],
        })
      : undefined,
  );
  const board = await readBoard("ashby", "the acme company", signal());
  assert.equal(calls.length, 1);
  const remote = Object.fromEntries(board!.jobs.map((j) => [j.externalId, j.remote]));
  assert.deepEqual(remote, { hybrid: false, remote: true, onsite: false, "onsite-marked": false, untyped: true, "untyped-office": false });
});

// -------------------------------------------------------------- recruitee

test("recruitee: offers come with their text, and pay only when it is yearly", async (t) => {
  serve(t, (url) => (url === "https://channable.recruitee.com/api/offers/" ? json(fixture("recruitee-offers.json")) : undefined));
  const board = await readBoard("recruitee", "channable", signal());
  assert.equal(board?.companyName, "Channable");
  assert.equal(board?.jobs.length, 3);
  const [monthly, yearly, open] = board!.jobs;
  assert.equal(monthly!.pay, null);
  assert.deepEqual(yearly!.pay, { min: 100000, max: 120000, currency: "EUR" });
  assert.equal(open!.pay, null);
  assert.match(yearly!.url, /^https:\/\/jobs\.channable\.com\/o\//);
  assert.ok((yearly!.description ?? "").length > 50);
  assert.equal(yearly!.location, "Utrecht, Utrecht, Netherlands");
});

// --------------------------------------------------------------- personio

test("personio: the XML feed's positions become jobs with their offices and text", () => {
  const board = parsePersonio(fixture("personio.xml"), "personio", "jobs.personio.de")!;
  assert.equal(board.companyName, "Personio SE & Co. KG");
  assert.equal(board.jobs.length, 2);
  const job = board.jobs[0]!;
  assert.equal(job.externalId, "2919711");
  assert.equal(job.title, "(Associate) Account Manager - Medium Business DACH (d/f/m)");
  assert.equal(job.location, "Berlin; Munich");
  assert.equal(job.department, "Go to Market");
  assert.equal(job.url, "https://personio.jobs.personio.de/job/2919711");
  assert.match(job.description ?? "", /^The Role: How you'll make an impact at Personio/);
  assert.equal(job.postedAt?.toISOString(), "2026-12-03T10:48:56.000Z");
  assert.equal(parsePersonio("<html>not found</html>", "x", "jobs.personio.de"), null);
});

test("personio: jobs with no text in the board's own language take it from the English feed", async (t) => {
  const english = fixture("personio.xml");
  const own = english.replace(/<jobDescriptionCombined>[\s\S]*?<\/jobDescriptionCombined>/g, "").replace(/<jobDescription>[\s\S]*?<\/jobDescription>/g, "");
  const calls = serve(t, (url) => {
    if (url === "https://personio.jobs.personio.de/xml") return text(own);
    if (url === "https://personio.jobs.personio.de/xml?language=en") return text(english);
    return undefined;
  });
  const board = await readBoard("personio", "personio", signal());
  assert.equal(calls.length, 2);
  assert.ok(board!.jobs.every((j) => (j.description ?? "").length > 0));
});

test("personio: a board on the .com address is found after the .de one", async (t) => {
  serve(t, (url) => (url === "https://acme.jobs.personio.com/xml" ? text(fixture("personio.xml")) : undefined));
  assert.equal((await readBoard("personio", "acme", signal()))?.jobs.length, 2);
});

// ------------------------------------------------------------- teamtailor

test("teamtailor: the RSS feed gives text, places, department and remote status", () => {
  const board = parseTeamtailor(fixture("teamtailor.rss"))!;
  assert.equal(board.companyName, "Polestar");
  assert.equal(board.jobs.length, 2);
  const job = board.jobs[0]!;
  assert.equal(job.title, "Digital Marketing Support | Polestar Belgium");
  assert.equal(job.location, "Brussels, Belgium");
  assert.equal(job.department, "Brand & Marketing");
  assert.equal(job.remote, false);
  assert.match(job.description ?? "", /^The opportunity/);
  assert.doesNotMatch(job.description ?? "", /&lt;|<p>/);
  assert.equal(job.postedAt?.toISOString(), "2026-12-09T08:25:44.000Z");
  assert.equal(parseTeamtailor("<html>404</html>"), null);
});

test("teamtailor: the feed's 100-item pages are followed with an offset", async (t) => {
  const recorded = fixture("teamtailor.rss");
  const item = /<item>[\s\S]*?<\/item>/.exec(recorded)![0];
  const head = recorded.split("<item>")[0]!;
  const full = `${head}${Array.from({ length: 100 }, (_, i) => item.replace(/<guid>[^<]+<\/guid>/, `<guid>g-${i}</guid>`)).join("\n")}</channel></rss>`;
  const calls = serve(t, (url) => {
    const offset = new URL(url).searchParams.get("offset");
    return text(offset === "0" ? full : recorded);
  });
  const board = await readBoard("teamtailor", "polestar", signal());
  assert.deepEqual(calls.map((c) => new URL(c.url).search), ["?per_page=100&offset=0", "?per_page=100&offset=100"]);
  assert.equal(board?.jobs.length, 102);
});

test("teamtailor: a full page with an item it cannot use still leads to the next page", async (t) => {
  const recorded = fixture("teamtailor.rss");
  const item = /<item>[\s\S]*?<\/item>/.exec(recorded)![0];
  const head = recorded.split("<item>")[0]!;
  const items = Array.from({ length: 100 }, (_, i) => item.replace(/<guid>[^<]+<\/guid>/, `<guid>g-${i}</guid>`));
  items[5] = items[5]!.replace(/<title>[\s\S]*?<\/title>/, "<title></title>");
  const full = `${head}${items.join("\n")}</channel></rss>`;
  const calls = serve(t, (url) => (url.startsWith("https://acme.na.teamtailor.com/") ? text(new URL(url).searchParams.get("offset") === "0" ? full : recorded) : undefined));
  const board = await readBoard("teamtailor", "acme.na", signal());
  assert.equal(calls.length, 2);
  assert.equal(board?.jobs.length, 101);
});

test("a token that is not a plain subdomain never reaches an address", async (t) => {
  const calls = serve(t, () => undefined);
  for (const kind of ["recruitee", "personio", "teamtailor"] as const) {
    assert.equal(await readBoard(kind, "evil.example/x?", signal()), null, kind);
  }
  assert.equal(calls.length, 0);
});

// --------------------------------------------------------------- rippling

test("rippling: rows for the same job in several places become one job, across pages", async (t) => {
  const recorded = JSON.parse(fixture("rippling-v2.json")) as { items: unknown[] };
  const calls = serve(t, (url) => {
    const page = Number(new URL(url).searchParams.get("page"));
    if (page === 0) return json({ ...recorded, totalPages: 2 });
    return json({ items: [{ id: "x-1", name: "Remote Engineer", url: "https://ats.rippling.com/rippling/jobs/x-1", department: { name: "Eng" }, locations: [{ name: "Remote (US)", workplaceType: "REMOTE" }] }], totalPages: 2 });
  });
  const board = await readBoard("rippling", "rippling", signal());
  assert.equal(calls.length, 2);
  const first = board!.jobs[0]!;
  assert.equal(first.title, "Business Operations Manager");
  assert.equal(first.location, "San Francisco, CA; New York, NY");
  assert.equal(new Set(board!.jobs.map((j) => j.externalId)).size, board!.jobs.length);
  assert.equal(board!.jobs.at(-1)!.remote, true);
});

test("rippling: a board the newer service does not know is read from the older list", async (t) => {
  serve(t, (url) => {
    if (url.startsWith("https://ats.rippling.com/api/v2/")) return json({ error_code: "RESOURCE_NOT_FOUND" }, 404);
    if (url === "https://api.rippling.com/platform/api/ats/v1/board/acme/jobs") {
      return json([
        { uuid: "u1", name: "Engineer", department: { label: "Eng" }, url: "https://ats.rippling.com/acme/jobs/u1", workLocation: { label: "New York, NY" } },
        { uuid: "u1", name: "Engineer", department: { label: "Eng" }, url: "https://ats.rippling.com/acme/jobs/u1", workLocation: { label: "Remote" } },
      ]);
    }
    return undefined;
  });
  const board = await readBoard("rippling", "acme", signal());
  assert.deepEqual(board?.jobs.map((j) => [j.externalId, j.location, j.remote]), [["u1", "New York, NY; Remote", true]]);
});

test("rippling: a job's text comes from the job itself", async (t) => {
  serve(t, (url) => (/\/board\/rippling\/jobs\/96601a74/.test(url) ? json(fixture("rippling-job.json")) : undefined));
  const detail = await jobText("rippling", "rippling", { externalId: "96601a74-e7b6-469d-8c69-6fdfd1c83bc0", url: "" }, signal());
  assert.match(detail?.description ?? "", /^About Rippling/);
  assert.equal(detail?.department, "Accountant");
});

// ------------------------------------------------------------------- kula

test("kula: the career page's own job list gives text, places and yearly pay", async (t) => {
  const calls = serve(t, (url) => (url.startsWith("https://careers.kula.ai/api/internal/ats_job_posts?") ? json(fixture("kula.json")) : undefined));
  const board = await readBoard("kula", "hire", signal());
  assert.equal(new URL(calls[0]!.url).searchParams.get("accountName"), "hire");
  assert.equal(board?.jobs.length, 2);
  const [lead, exec] = board!.jobs;
  assert.equal(lead!.title, "Sales Lead");
  assert.equal(lead!.remote, true);
  assert.equal(lead!.url, "https://careers.kula.ai/hire/9825");
  assert.equal(lead!.location, "Chennai, Tamil Nadu, India; Bengaluru, Karnataka, India");
  assert.deepEqual(exec!.pay, { min: 65000, max: 75000, currency: "USD" });
  assert.ok((exec!.description ?? "").length > 50);
});

test("kula: an account it does not know is no board", async (t) => {
  serve(t, () => json({ errors: ["not found"], data: null }));
  assert.equal(await readBoard("kula", "nobody", signal()), null);
});

// ----------------------------------------------------------------- jazzhr

test("jazzhr: the XML feed gives every open job, dated by its id", () => {
  const board = parseJazz(fixture("jazzhr.xml"))!;
  assert.equal(board.companyName, "Bitovi");
  assert.equal(board.jobs.length, 2);
  const job = board.jobs[0]!;
  assert.equal(job.title, "AI Enablement Trainer/Engineer (Markham, ON)");
  assert.equal(job.location, "Markham, ON, Canada");
  assert.match(job.url, /^https:\/\/bitovi\.applytojob\.com\/apply\//);
  assert.equal(job.postedAt?.toISOString(), "2026-11-25T23:28:07.000Z");
  assert.ok((job.description ?? "").length > 50);
  assert.equal(jazzPosted("not-an-id"), null);
});

test("jazzhr: a closed career page is no board", async (t) => {
  serve(t, () => text("", 410));
  assert.equal(await readBoard("jazzhr", "closed", signal()), null);
});

// ---------------------------------------------------------------- jobvite

test("jobvite: the careers page lists each job once, with its department and place", () => {
  const board = parseJobvite(fixture("jobvite.html"), "barracuda-networks-inc");
  assert.equal(board.companyName, "Barracuda Networks Inc.");
  assert.deepEqual(
    board.jobs.map((j) => [j.externalId, j.title, j.department, j.location]),
    [
      ["oovNAfw0", "Full Stack Developer (Backend-Python,Django, React)", "Engineering", "Bangalore, Karnataka"],
      ["oWvNAfwy", "Machine Learning Engineer II", "Engineering", "Bangalore, Karnataka"],
      ["ohV7AfwD", "Director of Treasury", "Finance", "Campbell, California"],
    ],
  );
  assert.equal(board.jobs[0]!.url, "https://jobs.jobvite.com/barracuda-networks-inc/job/oovNAfw0");
});

/** A Jobvite search page, as the live one is built: one table of rows, then "1-50 of 165". */
const jobviteRow = (id: string, title: string): string =>
  `<tr><td class="jv-job-list-name"><a href="/barracuda-networks-inc/job/${id}">${title}</a></td><td class="jv-job-list-location">Campbell,\n California</td></tr>`;
const jobviteSearch = (rows: string[], from: number, to: number, of: number): string =>
  `<html><head><title>Barracuda Networks Inc. Careers</title></head><body><table class="jv-job-list jv-search-list"><tbody>${rows.join("")}</tbody></table>` +
  `<div class="jv-pagination"><div class="jv-pagination-text">\n${from}-${to} of ${of}        </div></div><h3>Job Seeker Tools</h3></body></html>`;

test("jobvite: a list page that cuts a department short is completed from the full search", async (t) => {
  const list = fixture("jobvite.html").replace(
    "</tbody>\n        </table>\n<h3",
    '</tbody>\n        </table><a href="/barracuda-networks-inc/search?c=Engineering&p=0"><strong>Show More</strong></a>\n<h3',
  );
  const base = "https://jobs.jobvite.com/barracuda-networks-inc";
  const calls = serve(t, (url) => {
    if (url === `${base}/jobs`) return text(list);
    if (url === `${base}/search/?p=0`) return text(jobviteSearch([jobviteRow("oovNAfw0", "Full Stack Developer"), jobviteRow("oNEWjob1", "Data Engineer")], 1, 2, 3));
    if (url === `${base}/search/?p=1`) return text(jobviteSearch([jobviteRow("oNEWjob2", "Site Reliability Engineer")], 3, 3, 3));
    return undefined;
  });
  const board = await readBoard("jobvite", "barracuda-networks-inc", signal());
  assert.deepEqual(calls.map((c) => c.url), [`${base}/jobs`, `${base}/search/?p=0`, `${base}/search/?p=1`]);
  assert.deepEqual(
    board?.jobs.map((j) => [j.externalId, j.department]),
    [["oovNAfw0", "Engineering"], ["oWvNAfwy", "Engineering"], ["ohV7AfwD", "Finance"], ["oNEWjob1", null], ["oNEWjob2", null]],
  );
  assert.equal(board?.jobs.at(-1)?.location, "Campbell, California");
});

test("jobvite: a list page that is complete is read alone, and a search that fails part way stops the read", async (t) => {
  let cut = false;
  const calls = serve(t, (url) => {
    if (url.endsWith("/jobs")) return text(cut ? fixture("jobvite.html").replace("</article>", '<a href="/barracuda-networks-inc/search?c=Finance&p=0">Show More</a></article>') : fixture("jobvite.html"));
    if (url.endsWith("/search/?p=0")) return text(jobviteSearch([jobviteRow("oNEWjob1", "Data Engineer")], 1, 1, 2));
    return text("busy", 503);
  });
  assert.equal((await readBoard("jobvite", "barracuda-networks-inc", signal()))?.jobs.length, 3);
  assert.equal(calls.length, 1);
  cut = true;
  await assert.rejects(readBoard("jobvite", "barracuda-networks-inc", signal()), PartialBoardError);
});

test("jobvite: a job's text comes from its schema.org data, or from the page when it has none", () => {
  const structured = jobvitePageText(fixture("jobvite-job.html"));
  assert.equal(structured?.postedAt?.toISOString(), "2026-09-15T00:00:00.000Z");
  assert.ok((structured?.description ?? "").length > 50);
  const plain = jobvitePageText(fixture("jobvite-job-plain.html"));
  assert.match(plain?.description ?? "", /^Description\n/);
  assert.match(plain?.description ?? "", /Office Administrator/);
  assert.doesNotMatch(plain?.description ?? "", /Apply/);
});

// ------------------------------------------------------------------ icims

test("icims: each card on the search page gives a job, its places and its date", () => {
  const { jobs, pages } = parseIcims(fixture("icims-search.html"), "careers-patternenergy");
  assert.equal(pages, 2);
  assert.equal(jobs.length, 2);
  const job = jobs[0]!;
  assert.equal(job.externalId, "4067");
  assert.equal(job.title, "Wind Technician - Grady");
  assert.equal(job.url, "https://careers-patternenergy.icims.com/jobs/4067/wind-technician---grady/job");
  assert.equal(job.location, "US, NM, Broadview");
  assert.equal(job.postedAt?.toISOString(), "2026-12-09T00:00:00.000Z");
});

test("icims: every search page is read, and the company's website comes from a job", async (t) => {
  const page1 = fixture("icims-search.html");
  const page2 = page1.replaceAll("/jobs/4067/", "/jobs/5067/").replaceAll("/jobs/4066/", "/jobs/5066/");
  const calls = serve(t, (url) => {
    if (url === "https://careers-patternenergy.icims.com/jobs/search?ss=1&in_iframe=1") return text(page1);
    if (url === "https://careers-patternenergy.icims.com/jobs/search?ss=1&in_iframe=1&pr=1") return text(page2);
    if (/\/jobs\/\d+\/[^/]+\/job\?in_iframe=1$/.test(url)) return text(fixture("icims-job.html"));
    return undefined;
  });
  const board = await readBoard("icims", "careers-patternenergy", signal());
  assert.equal(board?.jobs.length, 4);
  assert.equal(calls.length, 2);
  const detail = await jobText("icims", "careers-patternenergy", board!.jobs[0]!, signal());
  assert.match(detail?.description ?? "", /^Overview/);
});

test("icims: a site that sends its iCIMS address on to the company's own site is no board", async (t) => {
  serve(t, () => {
    const moved = text("<html><body>Careers at Ulta Beauty</body></html>");
    Object.defineProperty(moved, "url", { value: "https://careers.ulta.com/careers" });
    return moved;
  });
  assert.equal(await readBoard("icims", "careers-ulta", signal()), null);
});

// ------------------------------------------------------------- oracle

test("oracle: a token names the pod and the site, a site number or a name the company chose", () => {
  assert.deepEqual(oracleSite("jpmc.fa/CX_1001"), { host: "https://jpmc.fa.oraclecloud.com", site: "CX_1001" });
  assert.deepEqual(oracleSite("iaziqy.fa.ocs/UberCareers"), { host: "https://iaziqy.fa.ocs.oraclecloud.com", site: "UberCareers" });
  for (const bad of ["jpmc/CX_1001", "jpmc.fa", "evil.com/x?y", "jpmc.fa/CX 1"]) assert.equal(oracleSite(bad), null, bad);
});

test("oracle: a site's jobs come from its own search, two hundred at a time, with their places and dates", async (t) => {
  const calls = serve(t, (url) => (url.startsWith("https://jpmc.fa.oraclecloud.com/hcmRestApi/resources/latest/recruitingCEJobRequisitions?") ? json(fixture("oracle-search.json")) : undefined));
  const board = (await readBoard("oracle", "jpmc.fa/CX_1001", signal()))!;
  assert.equal(calls.length, 1);
  assert.match(calls[0]!.url, /expand=requisitionList\.secondaryLocations&finder=findReqs;siteNumber=CX_1001,facetsList=NONE,limit=200,offset=0,/);
  assert.equal(board.jobs.length, 2);
  const [job] = board.jobs;
  assert.equal(job!.externalId, "210715495");
  assert.equal(job!.title, "Sr Lead Software Engineer- Back-end Engineer - Chase UK");
  assert.equal(job!.url, "https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/210715495");
  assert.equal(job!.location, "Bengaluru, Karnataka, India");
  assert.equal(job!.postedAt?.toISOString().slice(0, 10), "2026-12-11");
  assert.equal(job!.description, null);
  assert.ok(NEEDS_TEXT_REQUEST.has("oracle"));
});

test("oracle: a big site is read page by page to its total, and a page that fails stops the read", async (t) => {
  const row = (i: number) => ({ Id: String(1000 + i), Title: `Role ${i}`, PrimaryLocation: "Austin, TX, United States", PostedDate: "2026-12-01" });
  const page = (offset: number, n: number) => json({ items: [{ TotalJobsCount: 250, requisitionList: Array.from({ length: n }, (_, i) => row(offset + i)) }] });
  let failing = false;
  const calls = serve(t, (url) => (/offset=0,/.test(url) ? page(0, 200) : failing ? json({}, 500) : /offset=200,/.test(url) ? page(200, 50) : undefined));
  assert.equal((await readBoard("oracle", "acme.fa.us2/CX", signal()))!.jobs.length, 250);
  assert.equal(calls.length, 2);
  failing = true;
  await assert.rejects(readBoard("oracle", "acme.fa.us2/CX", signal()), PartialBoardError);
});

test("oracle: a job's text joins its description, duties and qualifications", async (t) => {
  const calls = serve(t, (url) => (url.includes("/recruitingCEJobRequisitionDetails?") ? json(fixture("oracle-job.json")) : undefined));
  const text = (await jobText("oracle", "jpmc.fa/CX_1001", { externalId: "210715495", url: "" }, signal()))!;
  assert.match(calls[0]!.url, /finder=ById;Id=%22210715495%22,siteNumber=CX_1001$/);
  assert.ok(text.description.length > 200);
  assert.equal(text.department, "Software Engineering");
  assert.equal(await jobText("oracle", "jpmc.fa/CX_1001", { externalId: "1,siteNumber=x", url: "" }, signal()), null);
});

// ---------------------------------------------------------- successfactors

test("successfactors: a classic career page lists every job, with its text, in one XML list", async (t) => {
  const calls = serve(t, (url) => (url.includes("career_ns=job_listing_summary&resultType=XML") ? text(fixture("successfactors.xml")) : undefined));
  const board = (await readBoard("successfactors", "career5.successfactors.eu/EonProd", signal()))!;
  assert.equal(calls[0]!.url, "https://career5.successfactors.eu/career?company=EonProd&career_ns=job_listing_summary&resultType=XML");
  assert.deepEqual(board.jobs.map((j) => [j.externalId, j.title]), [["222706", "Consultant (m/f/d)"], ["225389", "Female Excellence - Consulting Internship for Women"]]);
  assert.equal(board.jobs[0]!.url, "https://career5.successfactors.eu/career?company=EonProd&career_ns=job_listing&career_job_req_id=222706");
  assert.match(board.jobs[1]!.description ?? "", /E\.ON Inhouse Consulting/);
});

test("successfactors: a career site's search is read in either layout, with its stated total", () => {
  const table = fixture("successfactors-table.html");
  assert.equal(successFactorsTotal(table), 182);
  const rows = parseSuccessFactorsPage(table, "bnsf.jobs2web.com");
  assert.deepEqual(rows.map((j) => [j.externalId, j.location, j.postedAt?.toISOString().slice(0, 10)]), [
    ["1457964600", "Northtown, MN, US, 55421", "2026-12-11"],
    ["1449963200", "La Crosse, WI, US, 54601", "2026-12-10"],
  ]);
  assert.equal(rows[0]!.url, "https://bnsf.jobs2web.com/job/Northtown-Manager-Terminal-Operations-Northtown%2C-MN-MN-55421/1457964600/");
  const tiles = fixture("successfactors-tiles.html");
  assert.equal(successFactorsTotal(tiles), 274);
  assert.deepEqual(parseSuccessFactorsPage(tiles, "illinois.jobs2web.com").map((j) => [j.title, j.location, j.department]), [
    ["ELEVATOR COMPLIANCE INSPECTOR - Sangamon County", "Springfield, IL, US, 62703", "Office of the State Fire Marshal"],
    ["CONDEMNATION ENGINEER (CIVIL ENGINEER V)", "Dixon, IL, US, 61021", "Department of Transportation"],
  ]);
});

test("successfactors: a career site is read 25 at a time until its total, and its jobs' text is asked for", async (t) => {
  const first = fixture("successfactors-table.html").replace("<b>182</b>", "<b>4</b>");
  const second = first.replaceAll("1457964600", "1457964601").replaceAll("1449963200", "1449963201");
  const calls = serve(t, (url) => (url.endsWith("startrow=0") ? text(first) : url.endsWith("startrow=25") ? text(second) : undefined));
  const board = (await readBoard("successfactors", "bnsf.jobs2web.com", signal()))!;
  assert.equal(calls.length, 2);
  assert.equal(board.jobs.length, 4);
  assert.equal(board.companyName, "BNSF");
  assert.ok(NEEDS_TEXT_REQUEST.has("successfactors"));
  const detail = successFactorsJobText(fixture("successfactors-job.html"))!;
  assert.match(detail.description, /^Be part of a team/);
  assert.doesNotMatch(detail.description, /Not part of the text/);
  assert.equal(detail.department, "Operations Manager, Supply");
});

// ------------------------------------------------------------------ ukg

test("ukg: a job board's own search gives its jobs, a hundred at a time, and each job's page its text", async (t) => {
  const token = "recruiting.ultipro.com/che1023crry/F99546C8-1543-437D-B13B-AC58C6E27205";
  const base = "https://recruiting.ultipro.com/CHE1023CRRY/JobBoard/f99546c8-1543-437d-b13b-ac58c6e27205";
  assert.deepEqual(ukgBoard(token), { base });
  const calls = serve(t, (url) =>
    url === `${base}/JobBoardView/LoadSearchResults` ? json(fixture("ukg-search.json")) : url.startsWith(`${base}/OpportunityDetail?`) ? text(fixture("ukg-job.html")) : undefined,
  );
  const board = (await readBoard("ukg", token, signal()))!;
  const search = calls[0]!.body?.["opportunitySearch"] as { Top: number; Skip: number };
  assert.deepEqual([search.Top, search.Skip], [100, 0]);
  assert.equal(board.jobs.length, 2);
  const [job] = board.jobs;
  assert.equal(job!.title, "Seasonal Holiday Retail Assistant Manager - Dolphin Mall");
  assert.equal(job!.url, `${base}/OpportunityDetail?opportunityId=8e6a5b6b-3b67-4ae1-a084-68f7d6bf14e8`);
  assert.match(job!.location, /^Miami/);
  const detail = (await jobText("ukg", token, job!, signal()))!;
  assert.ok(detail.description.length > 50);
});

// ------------------------------------------------------------ eightfold

test("eightfold: a site's search gives ten jobs a page; a company on the older service is read from it", async (t) => {
  assert.deepEqual(eightfoldSite("PayPal/PayPal.com"), { host: "https://paypal.eightfold.ai", domain: "paypal.com" });
  const calls = serve(t, (url) => {
    if (url.startsWith("https://paypal.eightfold.ai/api/pcsx/search?domain=paypal.com&start=0")) return json(fixture("eightfold-pcsx.json"));
    if (url.startsWith("https://netflix.eightfold.ai/api/pcsx/search")) return json({ message: "PCSX is not enabled for this domain" }, 403);
    if (url.startsWith("https://netflix.eightfold.ai/api/apply/v2/jobs?domain=netflix.com&start=0&num=10")) return json(fixture("eightfold-v2.json"));
    return undefined;
  });
  const board = (await readBoard("eightfold", "paypal/paypal.com", signal()))!;
  assert.deepEqual(board.jobs.map((j) => [j.externalId, j.title, j.location, j.department]), [
    ["274922258344", "Account Manager, SMB", "Milan, Milano, Italy", "Small & Medium Business"],
    ["274923892378", "Sr Legal Counsel", "Central Singapore, Singapore", "Legal Counsel"],
  ]);
  assert.equal(board.jobs[0]!.url, "https://paypal.eightfold.ai/careers/job/274922258344?domain=paypal.com");
  assert.equal(board.jobs[0]!.postedAt?.getUTCFullYear(), 2026);
  const netflix = (await readBoard("eightfold", "netflix/netflix.com", signal()))!;
  assert.equal(calls.length, 3);
  assert.deepEqual(netflix.jobs.map((j) => [j.externalId, j.remote]), [["790298014263", false], ["790320005409", true]]);
});

test("eightfold: a search asks for the request's words and reads its first pages only, never the whole board", async (t) => {
  // NVIDIA's board holds thousands of jobs, ten a page: read in full, it outlasts any search.
  const page = (start: number) => ({
    data: { count: 349, positions: Array.from({ length: 10 }, (_, i) => ({ id: 7000 + start + i, name: `Security Engineer ${start + i}`, locations: ["Santa Clara, CA, US"] })) },
  });
  const calls = serve(t, (url) => {
    const at = /^https:\/\/nvidia\.eightfold\.ai\/api\/pcsx\/search\?domain=nvidia\.com&start=(\d+)&query=security%20engineer$/.exec(url);
    if (at) return json(page(Number(at[1])));
    if (url.startsWith("https://netflix.eightfold.ai/api/pcsx/search")) return json({ message: "PCSX is not enabled for this domain" }, 403);
    if (url.startsWith("https://netflix.eightfold.ai/api/apply/v2/jobs?domain=netflix.com&start=0&num=10&query=security%20engineer")) return json(fixture("eightfold-v2.json"));
    return undefined;
  });
  const board = (await readEightfold("nvidia/nvidia.com", signal(), { words: "security engineer" }))!;
  assert.equal(calls.length, 5);
  assert.equal(board.jobs.length, 50);
  assert.equal(board.jobs[0]!.title, "Security Engineer 0");
  // A company still on the older service is searched the same way.
  const netflix = (await readEightfold("netflix/netflix.com", signal(), { words: "security engineer" }))!;
  assert.equal(netflix.jobs.length, 2);
});

test("eightfold: a job's text comes from the newer service's details", async (t) => {
  serve(t, (url) => (url.startsWith("https://paypal.eightfold.ai/api/pcsx/position_details?position_id=274922258344&domain=paypal.com") ? json(fixture("eightfold-job.json")) : undefined));
  const detail = (await jobText("eightfold", "paypal/paypal.com", { externalId: "274922258344", url: "" }, signal()))!;
  assert.ok(detail.description.length > 50);
});

// ------------------------------------------------------------ paylocity

test("paylocity: a board's page holds every job, the company's name and its website; internal jobs are left out", async (t) => {
  const guid = "03f36b35-3432-4f10-a387-a53da9a30e5a";
  const page = parsePaylocity(fixture("paylocity.html"))!;
  assert.equal(page.companyName, "Hammond Lumber Company");
  assert.equal(page.website, "https://www.hammondlumber.com/careers/");
  assert.deepEqual(page.jobs.map((j) => [j.externalId, j.title, j.location]), [
    ["4721602", "Metal Shop Production Operator", "Palmyra, ME, USA"],
    ["4721600", "Mechanic", "Belgrade, ME, USA"],
  ]);
  serve(t, (url) =>
    url === `https://recruiting.paylocity.com/recruiting/jobs/All/${guid}` ? text(fixture("paylocity.html"))
    : url === "https://recruiting.paylocity.com/Recruiting/Jobs/Details/4721602" ? text(fixture("paylocity-job.html"))
    : undefined,
  );
  const board = (await readBoard("paylocity", guid.toUpperCase(), signal()))!;
  assert.equal(board.jobs[0]!.url, "https://recruiting.paylocity.com/Recruiting/Jobs/Details/4721602");
  const detail = (await jobText("paylocity", guid, board.jobs[0]!, signal()))!;
  assert.ok(detail.description.length > 50);
});

// ------------------------------------------------------------------ adp

test("adp: a career center's own list gives its jobs twenty at a time, its total deciding the end", async (t) => {
  const cid = "0e4ab09a-211a-461f-9d28-42e5fb23644d";
  const calls = serve(t, (url) =>
    url.startsWith("https://workforcenow.adp.com/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions?") ? json(fixture("adp-list.json"))
    : url.startsWith("https://workforcenow.adp.com/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions/9201170300230_82?") ? json(fixture("adp-job.json"))
    : undefined,
  );
  const board = (await readBoard("adp", cid.toUpperCase(), signal()))!;
  assert.match(calls[0]!.url, new RegExp(`\\?cid=${cid}&ccId=19000101_000001&lang=en_US&locale=en_US&\\$top=20&\\$skip=0$`));
  assert.deepEqual(board.jobs.map((j) => j.externalId), ["9201170300230_82", "9201170300230_15"]);
  assert.match(board.jobs[0]!.url, /recruitment\.html\?cid=.*&jobId=578669$/);
  const detail = (await jobText("adp", cid, board.jobs[0]!, signal()))!;
  assert.ok(detail.description.length > 50);
});

test("a board too big to read whole is refused, never returned in part, since a part would close the jobs it left out", async (t) => {
  let n = 0;
  const row = () => ({ itemID: `x_${n++}`, requisitionTitle: "Teacher" });
  const calls = serve(t, (url) => (url.includes("/job-requisitions?") ? json({ jobRequisitions: Array.from({ length: 20 }, row), meta: { totalNumber: 9_999 } }) : undefined));
  await assert.rejects(readBoard("adp", "0e4ab09a-211a-461f-9d28-42e5fb23644d", signal()), PartialBoardError);
  assert.equal(calls.length, 250);
});

// --------------------------------------------------------------- phenom

test("phenom: a site is found where its Phenom address lands, and its search is read a hundred at a time", async (t) => {
  assert.deepEqual(phenomSiteOf("https://careers.acme.com/us/en/home"), { origin: "https://careers.acme.com", country: "us", lang: "en" });
  assert.equal(phenomSiteOf("https://careers.acme.com/"), null);
  const calls = serve(t, (url) => {
    if (url === "https://circlek.phenompeople.com/") {
      const home = text('<html><script>var phApp = phApp || {};</script></html>');
      Object.defineProperty(home, "url", { value: "https://workwithus.circlek.com/global/en/home" });
      return home;
    }
    if (url === "https://workwithus.circlek.com/widgets") return json(fixture("phenom-widgets.json"));
    if (url === "https://workwithus.circlek.com/global/en/job/R628494") return text(fixture("phenom-job.html"));
    return undefined;
  });
  const board = (await readBoard("phenom", "circlek", signal()))!;
  assert.deepEqual([calls[1]!.body?.["lang"], calls[1]!.body?.["country"], calls[1]!.body?.["from"], calls[1]!.body?.["size"]], ["en_global", "global", 0, 100]);
  assert.deepEqual(board.jobs.map((j) => [j.externalId, j.title, j.department]), [["R628494", "Morning Cashier", "Store Associates"], ["R626293", "Part-Time Cashier", "Store Associates"]]);
  assert.equal(board.jobs[0]!.url, "https://workwithus.circlek.com/global/en/job/R628494");
  const detail = (await jobText("phenom", "circlek", board.jobs[0]!, signal()))!;
  assert.match(detail.description, /^Store 2743503/);
  assert.equal(phenomJobText("<html>no data</html>"), null);
  // A site named by its own address and locale is asked directly.
  const before = calls.length;
  assert.equal((await readBoard("phenom", "workwithus.circlek.com/global/en", signal()))!.jobs.length, 2);
  assert.deepEqual(calls.slice(before).map((c) => c.url), ["https://workwithus.circlek.com/widgets"]);
});

// -------------------------------------------------------------- avature

test("avature: a portal's search page gives its jobs and its total, a page at a time", async (t) => {
  assert.deepEqual(avaturePortal("Bloomberg/careers"), { base: "https://bloomberg.avature.net/careers", host: "bloomberg.avature.net" });
  assert.equal(avaturePortal("bloomberg"), null);
  const page = fixture("avature.html");
  assert.equal(avatureTotal(page), 301);
  assert.deepEqual(parseAvaturePage(page).map((j) => [j.externalId, j.title, j.location]), [
    ["46558", "Sales Internship - Sao Paulo", "Sao Paulo, São Paulo, Brazil"],
    ["46557", "2027 Analytics & Sales - Hebrew Speaker - July start", "London, United Kingdom"],
  ]);
  // A portal that states no total, with its places under a "Location:" label.
  const bare = fixture("avature-nototal.html");
  assert.equal(avatureTotal(bare), null);
  assert.deepEqual(parseAvaturePage(bare).map((j) => [j.externalId, j.location]), [["199132", "Diboll, Texas"], ["199125", "La Mirada, California"]]);
  const second = page.replaceAll("46558", "46559").replaceAll("46557", "46556").replace(/<a class="[^"]*paginationNextLink"[\s\S]*?<\/a>/, "");
  const calls = serve(t, (url) => {
    const r = text(url.endsWith("jobOffset=0") ? page : url.endsWith("jobOffset=2") ? second : "<html></html>");
    Object.defineProperty(r, "url", { value: url });
    return r;
  });
  const board = (await readBoard("avature", "bloomberg/careers", signal()))!;
  assert.deepEqual(calls.map((c) => c.url), ["https://bloomberg.avature.net/careers/SearchJobs/?jobOffset=0", "https://bloomberg.avature.net/careers/SearchJobs/?jobOffset=2"]);
  assert.equal(board.jobs.length, 4);
  assert.equal(board.companyName, "Bloomberg");
});

test("avature: a search asks the portal's own search for the request's words and reads its first pages only", async (t) => {
  // Twelve jobs a page, as Bloomberg's portal shows them, and more pages than a search has time for.
  const page = fixture("avature.html");
  const calls = serve(t, (url) => {
    const at = /^https:\/\/bloomberg\.avature\.net\/careers\/SearchJobs\/\?search=software%20engineer&jobOffset=(\d+)$/.exec(url);
    const offset = Number(at?.[1] ?? -1);
    const r = text(at ? page.replaceAll("46558", String(90000 + offset)).replaceAll("46557", String(90001 + offset)) : "<html></html>");
    Object.defineProperty(r, "url", { value: url });
    return r;
  });
  const board = (await readAvature("bloomberg/careers", signal(), { words: "software engineer" }))!;
  assert.deepEqual(calls.map((c) => c.url.replace(/^.*\?/, "")), ["search=software%20engineer&jobOffset=0", "search=software%20engineer&jobOffset=2", "search=software%20engineer&jobOffset=4", "search=software%20engineer&jobOffset=6"]);
  assert.equal(board.jobs.length, 8);
  assert.equal(board.companyName, "Bloomberg");
});

test("avature: a job's text is every field its page shows, and nothing around them", () => {
  const detail = avatureJobText(fixture("avature-job.html"))!;
  assert.match(detail.description, /^Product Delivery Manager - Engineering COO Office/);
  assert.match(detail.description, /Salary Range = 110,000 - 210,000 USD/);
  assert.doesNotMatch(detail.description, /Share this job/);
});

// --------------------------------------------------------------- workday

const NOW = new Date("2026-12-11T12:00:00Z");
const WD = "nvidia/wd5/NVIDIAExternalCareerSite";
const WD_SEARCH = "https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/jobs";
const WD_JOB_PATH = "job/US-WA-Remote/Senior-Software-Engineer--Platform-Engineering---EDA-Infrastructure_JR2029683";
const WD_JOB_URL = `https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite/${WD_JOB_PATH}`;

test("workday: a token names the tenant, its data centre and the site", () => {
  const expected = { tenant: "nvidia", host: "https://nvidia.wd5.myworkdayjobs.com", site: "NVIDIAExternalCareerSite" };
  assert.deepEqual(workdaySite("nvidia/wd5/NVIDIAExternalCareerSite"), expected);
  assert.deepEqual(workdaySite("nvidia.wd5/NVIDIAExternalCareerSite"), expected);
  assert.equal(workdaySite("nvidia"), null);
  assert.equal(workdaySite("a.wd1/x/../y"), null);
});

test("workday: posting ages become dates; 30+ days stays unknown", () => {
  assert.equal(workdayPosted("Posted Today", NOW)?.toISOString(), "2026-12-11T12:00:00.000Z");
  assert.equal(workdayPosted("Posted Yesterday", NOW)?.toISOString(), "2026-12-10T12:00:00.000Z");
  assert.equal(workdayPosted("Posted 3 Days Ago", NOW)?.toISOString(), "2026-12-08T12:00:00.000Z");
  assert.equal(workdayPosted("Posted 30+ Days Ago", NOW), null);
});

test("workday: a board is searched for the request's words, with places from each job's address", async (t) => {
  const calls = serve(t, (url) => (url === WD_SEARCH ? json(fixture("workday-search.json")) : undefined));
  const board = await readWorkday(WD, signal(), { words: "platform engineer", now: NOW });
  assert.equal(board?.jobs.length, 3);
  assert.deepEqual(calls.map((c) => c.body), [{ appliedFacets: {}, limit: 20, offset: 0, searchText: "platform engineer" }]);
  const job = board!.jobs[1]!;
  assert.equal(job.externalId, "Senior-Software-Engineer--Platform-Engineering---EDA-Infrastructure_JR2029683");
  assert.equal(job.title, "Senior Software Engineer, Platform Engineering - EDA Infrastructure");
  assert.equal(job.url, WD_JOB_URL);
  assert.equal(job.location, "US, WA, Remote (+5 more)");
  assert.equal(job.remote, true);
  assert.equal(job.description, null);
  assert.equal(job.postedAt?.toISOString(), NOW.toISOString());
});

test("workday: a large board is read three pages deep at most, never in full", async (t) => {
  const page = JSON.parse(fixture("workday-search.json")) as { jobPostings: Record<string, unknown>[] };
  const postings = (from: number) => Array.from({ length: 20 }, (_, i) => ({ ...page.jobPostings[0], externalPath: `/job/US-CA-Santa-Clara/Job_JR${from + i}` }));
  // Workday states the total on the first page only.
  const calls = serve(t, (_url, body) => json({ total: Number(body?.["offset"]) === 0 ? 2700 : 0, jobPostings: postings(Number(body?.["offset"])) }));
  const board = await readWorkday(WD, signal(), { now: NOW });
  assert.equal(board?.jobs.length, 60);
  assert.deepEqual(calls.map((c) => c.body?.["offset"]), [0, 20, 40]);
});

test("workday: a page that fails part way stops the read instead of returning part of the board", async (t) => {
  const postings = (JSON.parse(fixture("workday-search.json")) as { jobPostings: unknown[] }).jobPostings;
  const full = Array.from({ length: 20 }, () => postings[0]);
  serve(t, (_url, body) => (Number(body?.["offset"]) === 0 ? json({ total: 60, jobPostings: full }) : json({}, 500)));
  await assert.rejects(readWorkday(WD, signal(), { now: NOW }), PartialBoardError);
});

test("workday: a missing site is no board", async (t) => {
  serve(t, () => json({ errorCode: "HTTP_404" }, 404));
  assert.equal(await readBoard("workday", WD, signal()), null);
  assert.equal(await readBoard("workday", "not-a-token", signal()), null);
});

test("workday: a job's text comes from the same service at the job's own path", async (t) => {
  const calls = serve(t, (url) => (url === `https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/${WD_JOB_PATH}` ? json(fixture("workday-job.json")) : undefined));
  const detail = await jobText("workday", WD, { externalId: "Senior-Software-Engineer--Platform-Engineering---EDA-Infrastructure_JR2029683", url: WD_JOB_URL }, signal());
  assert.equal(calls.length, 1);
  assert.match(detail?.description ?? "", /^NVIDIA is hiring engineers/);
  assert.equal(detail?.postedAt?.toISOString(), "2026-12-10T00:00:00.000Z");
});

test("workday: never more than two requests at once to one site", async (t) => {
  let running = 0;
  let peak = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    peak = Math.max(peak, ++running);
    await new Promise((resolve) => setTimeout(resolve, 20));
    running--;
    return json(fixture("workday-job.json"));
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const texts = await Promise.all(Array.from({ length: 6 }, () => workdayText(WD, WD_JOB_URL, signal())));
  assert.ok(texts.every((text) => text !== null));
  assert.equal(peak, 2);
});

test("workday: a site that says it is busy is not asked again, and is left alone while other sites are read", async (t) => {
  const calls = serve(t, (url) => (url.startsWith("https://busyco.wd1.") ? json({}, 429, { "retry-after": "1" }) : json(fixture("workday-search.json"))));
  timing.scale = 1;
  t.after(() => {
    timing.scale = 0;
  });
  await assert.rejects(readWorkday("busyco/wd1/careers", signal()), BusyError);
  await assert.rejects(readWorkday("busyco/wd1/other", signal()), BusyError);
  assert.equal(calls.length, 1, "asked once, and not again");
  assert.equal((await readWorkday("calmco/wd1/careers", signal()))?.jobs.length, 3);
});

test("workday: a browser check ends the read at once; Tukole does not try to pass it", async (t) => {
  const calls = serve(t, () => text("<html><body>Enable JavaScript and cookies to continue</body></html>", 403));
  await assert.rejects(readWorkday("checkco/wd3/careers", signal()), ChallengedError);
  assert.equal(calls.length, 1);
});

// --------------------------------------------------------------- dispatch

test("every kind of board can be read by its kind, and the list-only kinds fetch text", async (t) => {
  const asked: string[] = [];
  serve(t, (url) => {
    asked.push(new URL(url).host);
    return undefined;
  });
  for (const [kind, token] of [
    ["smartrecruiters", "acme"], ["recruitee", "acme"], ["personio", "acme"], ["teamtailor", "acme"],
    ["rippling", "acme"], ["kula", "acme"], ["jazzhr", "acme"], ["jobvite", "acme"], ["icims", "careers-acme"],
    ["oracle", "acme.fa.us2/CX_1"], ["successfactors", "career2.successfactors.eu/acme"], ["successfactors", "acme.jobs2web.com"],
    ["ukg", "recruiting.ultipro.com/ACM1000ACME/0aa2b3c4-0000-4000-8000-000000000001"], ["eightfold", "acme/acme.com"],
    ["paylocity", "0aa2b3c4-0000-4000-8000-000000000001"], ["adp", "0aa2b3c4-0000-4000-8000-000000000001"], ["phenom", "acme"],
    ["avature", "acme/careers"], ["workday", "acme/wd5/careers"],
  ] as const) {
    assert.equal(await readBoard(kind, token, signal()), null, kind);
  }
  assert.deepEqual([...new Set(asked)], [
    "api.smartrecruiters.com", "acme.recruitee.com", "acme.jobs.personio.de", "acme.jobs.personio.com",
    "acme.teamtailor.com", "ats.rippling.com", "api.rippling.com", "careers.kula.ai", "app.jazz.co", "jobs.jobvite.com", "careers-acme.icims.com",
    "acme.fa.us2.oraclecloud.com", "career2.successfactors.eu", "acme.jobs2web.com", "recruiting.ultipro.com", "acme.eightfold.ai",
    "recruiting.paylocity.com", "workforcenow.adp.com", "acme.phenompeople.com", "acme.avature.net", "acme.wd5.myworkdayjobs.com",
  ]);
  for (const kind of ["smartrecruiters", "rippling", "jobvite", "icims", "oracle", "ukg", "eightfold", "paylocity", "adp", "phenom", "avature", "workday"] as const) {
    assert.ok(NEEDS_TEXT_REQUEST.has(kind), kind);
  }
  assert.equal(await readBoard("manual", "x", signal()), null);
});

test("a job a few days a week remote is not a remote job; one that says remote is", () => {
  assert.equal(mentionsRemote("Long Beach, CA", "Nurse Practitioner - 4 days in clinic, 1 day remote"), false);
  assert.equal(mentionsRemote("Boston, MA", "Care Coordinator (remote 2 days a week)"), false);
  assert.equal(mentionsRemote("Remote - US", "Nurse Practitioner"), true);
  assert.equal(mentionsRemote("New York, NY", "Telehealth Nurse Practitioner, Remote"), true);
});
