// page.evaluate() below runs inside the page, so this file needs the browser's types.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Client } from "@modelcontextprotocol/client";
import { offlineFinder, offlineLinkReader, offlinePostingReader, type OfflineJobs } from "../jobs/finder.ts";
import { createServer as createTukole, type Tukole } from "../server/server.ts";
import { homePaths } from "../store/home.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { connectClient } from "../testing/client.ts";
import { FormBrowser } from "./form-browser.ts";

/**
 * End-to-end 0.3.1 misses regression tests on local 127.0.0.1 pages:
 * - L1: Ramp payroll-tax radio ['New York', 'San Francisco', 'Other'] uses placeChoice for location; never picks "Other".
 * - L2: Stripe Greenhouse React-Select v5 country combobox opens via ArrowDown/toggle, handles >60 options, and ignores hidden intl-tel-input role="option" items.
 * - L3: Stripe >48-char "If located in the US, in what city and state do you reside?" matches location.
 * - BambooHR: "Highest Education Obtained" <select> matches "Bachelor's Degree" from saved "Bachelor's".
 * - W8: Mid-fill React-style DOM re-draw re-reads once with a short timeout and fills remaining fields; a removed field is reported, never dropped silently.
 * - W3: A job page whose Apply button opens a popup tab closes the stray tab when no form is found, without touching other open jobs.
 */

const NOW = new Date();

const factsWithLocation = (location: string): string => `# My facts

## Contact
- Name: Test Candidate
- Email: test@example.invalid
- Phone: 555-555-0100
- Location: ${location}
- LinkedIn: https://www.linkedin.com/in/example-invalid

## Work: Software Engineer | Example Corp | Jan 2023 - Present | Remote
- Built a retry service in Go that cut failed card payments by 25%.

## Education: State University | Bachelor's | 2016 - 2020 | Austin, TX

## Private: form answers
- Authorized to work in the US (Yes or No): Yes
- Will need visa sponsorship now or in the future (Yes or No): No
- Country you live in: United States
- Ever worked at the company before: No
`;

const L1_L3_BAMBOO = `<!doctype html><html><head><meta charset="utf-8"><title>L1 L3 BambooHR</title></head><body>
<h1>Software Engineer at Misses Co</h1>
<form action="/send/l1" method="post">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>

  <fieldset id="ramp-radio">
    <legend>Where do you plan on working from (for payroll tax purposes)? *</legend>
    <label><input type="radio" name="payroll_city" value="New York" required> New York</label>
    <label><input type="radio" name="payroll_city" value="San Francisco"> San Francisco</label>
    <label><input type="radio" name="payroll_city" value="Other"> Other</label>
  </fieldset>

  <div>
    <label for="office-sel">Current location *</label>
    <select id="office-sel" name="office_sel" required>
      <option value="">Select...</option>
      <option value="sf">San Francisco</option>
      <option value="ny">New York</option>
      <option value="other">Other</option>
    </select>
  </div>

  <div>
    <label for="stripe-loc">If located in the US, in what city and state do you reside? *</label>
    <input id="stripe-loc" name="stripe_loc" type="text" required>
  </div>

  <div>
    <label for="remote-q">Are you willing to work from a remote location if needed for this position?</label>
    <input id="remote-q" name="remote_q" type="text">
  </div>

  <div>
    <label for="educationLevelId">Highest Education Obtained *</label>
    <select id="educationLevelId" name="educationLevelId" required>
      <option value="">–Select–</option>
      <option value="hs">High School</option>
      <option value="bs">Bachelor's Degree</option>
      <option value="ms">Master's Degree</option>
    </select>
  </div>

  <button type="submit">Submit Application</button>
</form></body></html>`;

// Stripe question_71225081, in the order shown before typing.
const STRIPE_COUNTRIES = [
  "Australia", "Belgium", "Brazil", "Canada", "Egypt", "France", "Germany", "India",
  "Indonesia", "Ireland", "Israel", "Italy", "Japan", "Malaysia", "Mexico", "New Zealand",
  "Poland", "Portugal", "Romania", "Singapore", "South Korea", "Spain", "Sweden", "Switzerland",
  "Taiwan", "Thailand", "The Netherlands", "UAE", "UK", "US", "Other",
];

const stripeCountry = (countries?: string[]) => `<!doctype html><html><head><meta charset="utf-8"><title>Stripe Country React-Select v5</title>
<style>
  .iti__country-list { display: none; }
  .select__control { display: flex; align-items: center; border: 1px solid #999; padding: 4px 8px; width: 320px; }
  .select__value-container { flex: 1; display: grid; }
  .select__input-container { grid-area: 1 / 1 / 2 / 3; display: grid; grid-template-columns: 0 min-content; }
  .select__input { grid-area: 1 / 2; min-width: 2px; width: 100%; border: 0; outline: 0; background: 0; }
  .select__menu { border: 1px solid #999; max-height: 240px; overflow: auto; background: #fff; width: 320px; }
  .select__option { padding: 4px 8px; cursor: pointer; }
</style></head><body>
<h1>Software Engineer at Stripe Replica</h1>
<form action="/send/l2" method="post">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>

  <!-- Hidden intl-tel-input list with role="option" (must never be read as country choices) -->
  <div class="iti">
    <ul class="iti__country-list" role="listbox">
      <li id="iti-0__item-af" class="iti__country" role="option" data-country-code="af"><span class="iti__country-name">Afghanistan</span><span class="iti__dial-code">+93</span></li>
      <li id="iti-0__item-us" class="iti__country" role="option" data-country-code="us"><span class="iti__country-name">United States</span><span class="iti__dial-code">+1</span></li>
    </ul>
  </div>

  <!-- React-Select v5 country combobox: opens on ArrowDown or Toggle button mousedown, NOT on value set / plain input focus -->
  <div class="select-shell">
    <label id="question_71225081-label" for="question_71225081">Please select the country where you currently reside. *</label>
    <div id="rs-root" class="select__container">
      <div class="select__control">
        <div class="select__value-container">
          <div class="select__placeholder" id="react-select-question_71225081-placeholder">Select...</div>
          <div class="select__single-value" hidden></div>
          <div class="select__input-container" data-value="">
            <input class="select__input" id="question_71225081" role="combobox"
              aria-autocomplete="list" aria-expanded="false" aria-haspopup="true"
              aria-labelledby="question_71225081-label" aria-required="true"
              aria-describedby="react-select-question_71225081-placeholder"
              autocomplete="off" type="text" value="">
          </div>
        </div>
        <div class="select__indicators">
          <button type="button" id="rs-toggle" class="select__dropdown-indicator" aria-label="Toggle flyout">v</button>
        </div>
      </div>
      <input type="hidden" id="country-val" name="country_val" value="">
    </div>
  </div>
  <button type="submit">Submit Application</button>
</form>
<script>
(function() {
  const COUNTRIES = ${JSON.stringify(countries ?? [
    ...Array.from({ length: 180 }, (_, i) => "Country " + String(i + 1).padStart(3, "0")),
    "United Kingdom", "United States", "United States Minor Outlying Islands", "Uruguay", "Uzbekistan",
  ])};
  const root = document.getElementById("rs-root");
  const input = document.getElementById("question_71225081");
  const toggle = document.getElementById("rs-toggle");
  const placeholder = root.querySelector(".select__placeholder");
  const single = root.querySelector(".select__single-value");
  const hidden = document.getElementById("country-val");
  let menu = null;
  window.__itiClicked = 0;
  for (const li of document.querySelectorAll(".iti__country")) li.addEventListener("click", () => { window.__itiClicked++; });

  function close(clear) {
    if (menu) { menu.remove(); menu = null; }
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-controls");
    if (clear) input.value = "";
  }
  function choose(c) {
    hidden.dataset.optionCount = menu.querySelectorAll('[role="option"]').length;
    hidden.value = c;
    single.textContent = c;
    single.hidden = false;
    placeholder.hidden = true;
    close(true);
  }
  function draw() {
    if (menu) { menu.remove(); menu = null; }
    const q = input.value.trim().toLowerCase();
    const list = q ? COUNTRIES.filter((c) => c.toLowerCase().includes(q)) : COUNTRIES;
    menu = document.createElement("div");
    menu.className = "select__menu";
    const ml = document.createElement("div");
    ml.className = "select__menu-list";
    ml.id = "react-select-question_71225081-listbox";
    ml.setAttribute("role", "listbox");
    if (list.length === 0) {
      ml.innerHTML = '<div class="select__menu-notice select__menu-notice--no-options">No options</div>';
      hidden.dataset.noResults ??= input.value;
    }
    list.forEach((c, i) => {
      const opt = document.createElement("div");
      opt.className = "select__option";
      opt.id = "react-select-question_71225081-option-" + i;
      opt.setAttribute("role", "option");
      opt.textContent = c;
      opt.addEventListener("mousedown", (e) => e.preventDefault());
      opt.addEventListener("click", () => choose(c));
      ml.appendChild(opt);
    });
    menu.appendChild(ml);
    root.appendChild(menu);
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", ml.id);
  }
  // The captured menu opens on click. Keep the long-list case toggle/ArrowDown only.
  if (${!!countries}) input.addEventListener("click", draw);
  toggle.addEventListener("mousedown", (e) => { e.preventDefault(); input.focus(); if (menu) close(false); else draw(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); if (!menu) draw(); }
    else if (e.key === "Escape") { close(true); }
    else if (menu && e.key.length === 1) { setTimeout(draw, 0); }
  });
  input.addEventListener("input", () => { if (menu) draw(); });
})();
</script></body></html>`;

const W8_REDRAW = `<!doctype html><html><head><meta charset="utf-8"><title>Redraw Form</title></head><body>
<h1>Engineer at Redraw Co</h1>
<div id="mount"></div>
<script>
  let renders = 0;
  function render(vals = {}) {
    renders++;
    document.getElementById("mount").innerHTML = \`
      <form id="rf" action="/send/w8" method="post">
        <div><label for="fn">First Name *</label><input id="fn" name="first_name" required value="\${vals.fn || ''}"></div>
        <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required value="\${vals.ln || ''}"></div>
        <div><label for="em">Email *</label><input id="em" name="email" type="email" required value="\${vals.em || ''}"></div>
        <div><label for="ph">Phone</label><input id="ph" name="phone" type="tel" value="\${vals.ph || ''}"></div>
        <button type="submit">Submit application</button>
      </form>\`;
    const fn = document.getElementById("fn");
    if (renders === 1) {
      fn.addEventListener("blur", () => {
        render({ fn: fn.value });
      }, { once: true });
    }
  }
  render();
</script></body></html>`;

const W8_DROP_FIELD = `<!doctype html><html><head><meta charset="utf-8"><title>Redraw Removes Field</title></head><body>
<h1>Engineer at Vanish Co</h1>
<div id="mount"></div>
<script>
  let renders = 0;
  function render(vals = {}) {
    renders++;
    document.getElementById("mount").innerHTML = \`
      <form id="rf" action="/send/w8b" method="post">
        <div><label for="fn">First Name *</label><input id="fn" name="first_name" required value="\${vals.fn || ''}"></div>
        <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required value="\${vals.ln || ''}"></div>
        <div><label for="em">Email *</label><input id="em" name="email" type="email" required value="\${vals.em || ''}"></div>
        \${renders === 1 ? '<div><label for="ph">Phone *</label><input id="ph" name="phone" type="tel" required></div>' : ''}
        <button type="submit">Submit application</button>
      </form>\`;
    const fn = document.getElementById("fn");
    if (renders === 1) {
      fn.addEventListener("blur", () => render({ fn: fn.value }), { once: true });
    }
  }
  render();
</script></body></html>`;

const W3_POPUP_JOB = `<!doctype html><html><head><meta charset="utf-8"><title>Popup Job</title></head><body>
<h1>Engineer at Popup Co</h1>
<button type="button" id="open-popup" onclick="window.open('/popup-form','_blank')">Apply now</button>
</body></html>`;

const SIMPLE_FORM = (title: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>
<h1>${title}</h1>
<form action="/send/simple" method="post">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
  <button type="submit">Submit application</button>
</form></body></html>`;

// Reproduces Datadog 6572669 / Instacart 8198282: React/Remix hydration remounts the entire form
// (wiping First Name, Last Name, Email to "") right as the Country combobox is clicked, with a Resume/CV file input below.
const W8_HYDRATE_WIPE = `<!doctype html><html><head><meta charset="utf-8"><title>Hydrate Wipe</title></head><body>
<h1>Engineer at Datadog Replica</h1>
<div id="mount"></div>
<script>
  let renders = 0;
  function render() {
    renders++;
    document.getElementById("mount").innerHTML = \`
      <form id="df" action="/send/dd" method="post">
        <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
        <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
        <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
        <div class="select-shell">
          <label id="country-label" for="country">Country *</label>
          <div class="select__control">
            <div class="select__input-container">
              <input id="country" class="select__input" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="country-label" required>
            </div>
            <button type="button" class="icon-button" aria-label="Toggle flyout">v</button>
          </div>
          <input type="hidden" id="country-val" name="country">
          <div id="country-menu" class="select__menu" style="display:none" role="listbox"></div>
        </div>
        <div><label for="ph">Phone *</label><input id="ph" name="phone" type="tel" required></div>
        <div><label for="res">Resume/CV *</label><input id="res" name="resume" type="file" required></div>
        <div><label for="cl">Cover Letter</label><input id="cl" name="cover_letter" type="file"></div>
        <button type="submit">Submit application</button>
      </form>\`;
    const input = document.getElementById("country");
    const menu = document.getElementById("country-menu");
    const hidden = document.getElementById("country-val");
    const countries = ["Canada +1", "United Kingdom +44", "United States +1", "United States Minor Outlying Islands +1"];
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const hits = q ? countries.filter((c) => c.toLowerCase().includes(q)) : countries;
      menu.innerHTML = hits.map((c) => \`<div role="option" class="select__option">\${c}</div>\`).join("");
      menu.style.display = "block";
      input.setAttribute("aria-expanded", "true");
      input.setAttribute("aria-controls", "country-menu");
      menu.querySelectorAll("[role=option]").forEach((opt) => {
        opt.addEventListener("mousedown", (e) => {
          e.preventDefault();
          hidden.value = opt.textContent;
          input.value = opt.textContent;
          menu.style.display = "none";
          input.setAttribute("aria-expanded", "false");
        });
      });
    };
    if (renders === 1) {
      // Simulate Greenhouse hydration remount wiping earlier inputs when Country is first clicked.
      input.addEventListener("mousedown", () => { setTimeout(render, 0); }, { once: true });
    } else {
      input.addEventListener("click", draw);
      input.addEventListener("input", draw);
    }
  }
  render();
</script></body></html>`;

// Reproduces nested [class*='option'] inside [role='option'] (causing duplicate entries in shownChoices)
// and a LinkedIn Profile box that blurs/redraws after fill.
const NESTED_OPTION_AND_LINKEDIN = `<!doctype html><html><head><meta charset="utf-8"><title>Nested Options & LinkedIn</title></head><body>
<h1>Engineer at Nested Co</h1>
<form action="/send/nested" method="post">
  <div><label for="fn">First Name *</label><input id="fn" name="first_name" required></div>
  <div><label for="ln">Last Name *</label><input id="ln" name="last_name" required></div>
  <div><label for="em">Email *</label><input id="em" name="email" type="email" required></div>
  <div><label for="li">LinkedIn Profile *</label><input id="li" name="linkedin" type="text" required></div>
  <div class="select-shell">
    <label id="deg-label" for="deg">Degree *</label>
    <div class="select__control">
      <div class="select__input-container">
        <input id="deg" class="select__input" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="deg-label" required>
      </div>
    </div>
    <input type="hidden" id="deg-val" name="degree">
    <div id="deg-menu" class="select__menu" style="display:none" role="listbox"></div>
  </div>
  <button type="submit">Submit application</button>
</form>
<script>
  const input = document.getElementById("deg");
  const menu = document.getElementById("deg-menu");
  const hidden = document.getElementById("deg-val");
  const items = ["High School", "Bachelor's Degree", "Master's Degree"];
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const hits = q ? items.filter((c) => c.toLowerCase().includes(q)) : items;
    menu.innerHTML = hits.map((c) => \`<div role="option" class="select__option"><span class="select__option-label">\${c}</span></div>\`).join("");
    menu.style.display = "block";
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", "deg-menu");
    menu.querySelectorAll("[role=option]").forEach((opt) => {
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        hidden.value = opt.textContent.trim();
        input.value = opt.textContent.trim();
        menu.style.display = "none";
        input.setAttribute("aria-expanded", "false");
      });
    });
  };
  input.addEventListener("click", draw);
  input.addEventListener("input", draw);
</script></body></html>`;

let rootDir: string;
let site: Server;
let browser: FormBrowser;
let tukole: Tukole;
let client: Client;
let factsFile: string;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("\n");
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(text) as Record<string, unknown>; } catch {}
  return { ok: !res.isError, text, body };
};

const jobId = async (company: string): Promise<number> => {
  const res = await call("find_jobs", { query: "engineer", limit: 20 });
  const jobs = (res.body?.jobs as { id: number; company: string }[]) ?? [];
  const hit = jobs.find((j) => j.company === company);
  assert.ok(hit, `job not found for ${company}`);
  return hit.id;
};

before(async () => {
  if (NO_BROWSER) return;
  rootDir = await mkdtemp(path.join(tmpdir(), "tukole-misses-"));
  const home = homePaths(path.join(rootDir, "Tukole"));
  await mkdir(home.dir, { recursive: true });
  factsFile = home.factsFile;
  await writeFile(factsFile, factsWithLocation("New York, NY"));

  site = createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const html: Record<string, string> = {
      "/l1-l3-bamboo": L1_L3_BAMBOO,
      "/l1-l3-bamboo-austin": L1_L3_BAMBOO,
      "/l2-stripe": stripeCountry(),
      "/l2-captured": stripeCountry(STRIPE_COUNTRIES),
      "/w8-redraw": W8_REDRAW,
      "/w8-drop": W8_DROP_FIELD,
      "/w3-popup": W3_POPUP_JOB,
      "/popup-form": SIMPLE_FORM("Popup Form"),
      "/tab-a": SIMPLE_FORM("Role A at TabA Co"),
      "/w8-hydrate-wipe": W8_HYDRATE_WIPE,
      "/nested-option": NESTED_OPTION_AND_LINKEDIN,
    };
    const body = html[pathname];
    if (body) return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
    res.writeHead(404).end("not found");
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

  const specs: Array<[string, string, string]> = [
    ["Software Engineer", "/l1-l3-bamboo", "Misses Co"],
    ["Software Engineer", "/l1-l3-bamboo-austin", "Misses Austin Co"],
    ["Software Engineer", "/l2-stripe", "Stripe Replica"],
    ["Software Engineer", "/l2-captured", "Stripe Captured"],
    ["Software Engineer", "/w8-redraw", "Redraw Co"],
    ["Software Engineer", "/w8-drop", "Vanish Co"],
    ["Software Engineer", "/w3-popup", "Popup Co"],
    ["Software Engineer", "/tab-a", "TabA Co"],
    ["Software Engineer", "/w8-hydrate-wipe", "Datadog Replica"],
    ["Software Engineer", "/nested-option", "Nested Co"],
  ];

  const offline: OfflineJobs = {
    jobs: specs.map(([title, route, company]) => ({
      title,
      company,
      location: "New York, NY",
      remote: false,
      url: `${base}${route}`,
      postedAt: NOW.toISOString(),
      pay: null,
      yearsRequired: null,
      flags: [],
      postingRead: true,
      source: { kind: "listing" as const, feed: "fixture" },
      foundBy: ["listings" as const],
      score: 1,
      why: [],
      matched: [],
    })),
    postings: {},
  };

  browser = new FormBrowser({ allowLocal: true, jobSystemHosts: ["127.0.0.1"], download: false, env: process.env });
  tukole = await createTukole({
    home,
    env: { TUKOLE_ALLOW_LOCAL_FORMS: "1" },
    findLive: offlineFinder(offline, () => NOW),
    readPosting: offlinePostingReader(offline),
    readLink: offlineLinkReader(offline, true),
    people: { webSearch: null, fetchText: async () => null },
    browser,
    now: () => NOW,
  });
  client = await connectClient(tukole, "misses-test");
  await call("find_jobs", { query: "engineer", limit: 20 });
});

after(async () => {
  if (NO_BROWSER) return;
  await client?.close().catch(() => undefined);
  await tukole?.close().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  await new Promise<void>((resolve) => site?.close(() => resolve()));
  await rm(rootDir, { recursive: true, force: true }).catch(() => undefined);
});

test("L1 Ramp radio/select location (never Other), L3 >48-char residence label, and BambooHR degree select", { skip: NO_BROWSER }, async () => {
  await writeFile(factsFile, factsWithLocation("New York, NY"));
  const id = await jobId("Misses Co");
  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.ok, true);
  const page = browser.form(id)?.page;
  assert.ok(page);

  const vals = await page.evaluate(() => ({
    payroll: (document.querySelector('input[name="payroll_city"]:checked') as HTMLInputElement | null)?.value ?? "",
    office: (document.getElementById("office-sel") as HTMLSelectElement).value,
    stripeLoc: (document.getElementById("stripe-loc") as HTMLInputElement).value,
    remoteQ: (document.getElementById("remote-q") as HTMLInputElement).value,
    degree: (document.getElementById("educationLevelId") as HTMLSelectElement).value,
  }));
  assert.equal(vals.payroll, "New York", "L1: Ramp radio picks New York from 'New York, NY'");
  assert.equal(vals.office, "ny", "L1: location select picks New York from 'New York, NY'");
  assert.equal(vals.stripeLoc, "New York, NY", "L3: >48-char residence question fills location");
  assert.equal(vals.remoteQ, "", "L3 guard: unrelated remote-location question stays blank");
  assert.equal(vals.degree, "bs", "BambooHR: degree select picks Bachelor's Degree from saved Bachelor's");

  // L1 safety: when saved location is NOT among ['New York', 'San Francisco', 'Other'], NEVER pick 'Other'.
  await writeFile(factsFile, factsWithLocation("Austin, TX"));
  const id2 = await jobId("Misses Austin Co");
  const fill2 = await call("fill_application", { job_id: id2 });
  assert.equal(fill2.ok, true);
  const page2 = browser.form(id2)?.page;
  assert.ok(page2);
  const vals2 = await page2.evaluate(() => ({
    payroll: (document.querySelector('input[name="payroll_city"]:checked') as HTMLInputElement | null)?.value ?? "",
    office: (document.getElementById("office-sel") as HTMLSelectElement).value,
  }));
  assert.equal(vals2.payroll, "", "L1 safety: never picks Other for unmatched location");
  assert.equal(vals2.office, "", "L1 safety: select never picks Other for unmatched location");
  await writeFile(factsFile, factsWithLocation("New York, NY"));
});

test("L2 Stripe Greenhouse React-Select v5 country combobox opens, picks United States past index 60, and ignores hidden intl-tel-input options", { skip: NO_BROWSER }, async () => {
  const id = await jobId("Stripe Replica");
  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.ok, true);
  const page = browser.form(id)?.page;
  assert.ok(page);

  const state = await page.evaluate(() => ({
    country: (document.getElementById("country-val") as HTMLInputElement).value,
    shown: document.querySelector(".select__single-value")?.textContent ?? "",
    itiClicked: (window as unknown as { __itiClicked: number }).__itiClicked,
  }));
  assert.equal(state.country, "United States", "L2: React-Select v5 country combobox picked United States");
  assert.equal(state.shown, "United States");
  assert.equal(state.itiClicked, 0, "L2 safety: never touched hidden intl-tel-input options");
});

test("L2 Stripe captured menu picks US from all 31 choices after United States shows no options", { skip: NO_BROWSER }, async () => {
  const id = await jobId("Stripe Captured");
  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.ok, true);
  const page = browser.form(id)?.page;
  assert.ok(page);
  const country = page.locator("#country-val");
  assert.equal(await country.getAttribute("data-no-results"), "United States");
  assert.equal(await country.inputValue(), "US");
  assert.equal(await country.getAttribute("data-option-count"), "31", "picked from the unfiltered menu");
  assert.equal(await page.locator(".select__single-value").textContent(), "US");

  const question = "Please select the country where you currently reside.";
  const missing = await browser.change(id, question, "Kenya");
  assert.equal(missing.done, false);
  assert.deepEqual(missing.choices, STRIPE_COUNTRIES);
  assert.equal((await browser.change(id, question, "Other")).done, false);
  assert.equal(await country.inputValue(), "US", "no change to Other");
});

test("W8 mid-fill DOM re-draw re-reads once with a short timeout, fills remaining fields, and never drops removed fields silently", { skip: NO_BROWSER }, async () => {
  const t0 = Date.now();
  const id = await jobId("Redraw Co");
  const fill = await call("fill_application", { job_id: id });
  const elapsed = Date.now() - t0;
  assert.equal(fill.ok, true);
  assert.equal(fill.body?.form_found, true);
  assert.ok(elapsed < 20_000, `W8 took ${elapsed}ms (should finish quickly with short timeout, not ~2 min)`);
  const page = browser.form(id)?.page;
  assert.ok(page);
  const vals = await page.evaluate(() => ({
    fn: (document.getElementById("fn") as HTMLInputElement).value,
    ln: (document.getElementById("ln") as HTMLInputElement).value,
    em: (document.getElementById("em") as HTMLInputElement).value,
    ph: (document.getElementById("ph") as HTMLInputElement).value,
  }));
  assert.deepEqual(vals, { fn: "Test", ln: "Candidate", em: "test@example.invalid", ph: "555-555-0100" });

  // When a field genuinely vanishes on redraw, fill still finishes fast and reports the missing field on the user's list.
  const t1 = Date.now();
  const id2 = await jobId("Vanish Co");
  const fill2 = await call("fill_application", { job_id: id2 });
  assert.equal(fill2.ok, true);
  assert.ok(Date.now() - t1 < 20_000, "W8 vanished-field case finished quickly");
  const page2 = browser.form(id2)?.page;
  assert.ok(page2);
  const vals2 = await page2.evaluate(() => ({
    fn: (document.getElementById("fn") as HTMLInputElement).value,
    ln: (document.getElementById("ln") as HTMLInputElement).value,
    em: (document.getElementById("em") as HTMLInputElement).value,
  }));
  assert.deepEqual(vals2, { fn: "Test", ln: "Candidate", em: "test@example.invalid" });
  const reqLeft = (fill2.body?.required_questions_for_the_user as { question: string }[]) ?? [];
  assert.ok(reqLeft.some((q) => /phone/i.test(q.question)), `vanished required Phone must be reported for the user, not dropped silently: ${JSON.stringify(reqLeft)}`);
});

test("W3 popup Apply button closes stray popup tab when no form is found, leaving other open jobs intact", { skip: NO_BROWSER }, async () => {
  const tabAId = await jobId("TabA Co");
  const fillA = await call("fill_application", { job_id: tabAId });
  assert.equal(fillA.ok, true);
  assert.equal(fillA.body?.form_found, true);

  const openUrls = (): string[] => {
    const b = browser as unknown as { windows?: Map<boolean, { context: { pages(): { isClosed(): boolean; url(): string }[] } }> };
    const urls: string[] = [];
    for (const w of b.windows?.values() ?? []) {
      for (const p of w.context.pages()) if (!p.isClosed()) urls.push(new URL(p.url()).pathname);
    }
    return urls;
  };
  const beforeUrls = openUrls();
  assert.ok(beforeUrls.includes("/tab-a"), `expected /tab-a open, got ${JSON.stringify(beforeUrls)}`);

  const popupId = await jobId("Popup Co");
  for (let n = 1; n <= 2; n++) {
    const res = await call("fill_application", { job_id: popupId });
    assert.equal(res.ok, true);
    assert.equal(res.body?.form_found, false);
    assert.equal(browser.form(popupId), null);
    const afterUrls = openUrls();
    assert.deepEqual(afterUrls.filter((u) => u === "/popup-form"), [], `fill ${n}: stray /popup-form tab leaked: ${JSON.stringify(afterUrls)}`);
    assert.ok(afterUrls.includes("/tab-a"), `fill ${n}: other job tab /tab-a must stay open`);
  }
});

test("W8 hydration wipe during combobox re-fills wiped inputs, retries combobox, and keeps Resume/CV recognized", { skip: NO_BROWSER }, async () => {
  const t0 = Date.now();
  const id = await jobId("Datadog Replica");
  const fill = await call("fill_application", { job_id: id });
  const elapsed = Date.now() - t0;
  assert.equal(fill.ok, true);
  assert.equal(fill.body?.form_found, true);
  assert.ok(elapsed < 15_000, `W8 hydration wipe took ${elapsed}ms (should recover quickly, not hang on detached mark)`);
  const page = browser.form(id)?.page;
  assert.ok(page);

  const vals = await page.evaluate(() => ({
    fn: (document.getElementById("fn") as HTMLInputElement).value,
    ln: (document.getElementById("ln") as HTMLInputElement).value,
    em: (document.getElementById("em") as HTMLInputElement).value,
    country: (document.getElementById("country-val") as HTMLInputElement).value,
    ph: (document.getElementById("ph") as HTMLInputElement).value,
  }));
  assert.deepEqual(
    vals,
    { fn: "Test", ln: "Candidate", em: "test@example.invalid", country: "United States +1", ph: "555-555-0100" },
    "W8 hydration wipe: previously-filled text boxes must be re-filled and interrupted combobox retried",
  );

  const fields = (fill.body?.fields as { question: string; note: string }[]) ?? [];
  const resField = fields.find((f) => /resume\/cv/i.test(f.question));
  assert.ok(resField, `Resume/CV field present in report: ${JSON.stringify(fields)}`);
  assert.match(resField.note, /no resume is approved for this job yet/i, `Resume/CV must stay recognized as the resume box after redraw, got: ${resField.note}`);
});

test("Combobox aria-controls listbox with nested option-class children never duplicates options and LinkedIn Profile keeps typed URL", { skip: NO_BROWSER }, async () => {
  const id = await jobId("Nested Co");
  const fill = await call("fill_application", { job_id: id });
  assert.equal(fill.ok, true);
  const page = browser.form(id)?.page;
  assert.ok(page);

  const vals = await page.evaluate(() => ({
    li: (document.getElementById("li") as HTMLInputElement).value,
    deg: (document.getElementById("deg-val") as HTMLInputElement).value,
  }));
  assert.equal(vals.li, "https://www.linkedin.com/in/example-invalid");
  assert.equal(vals.deg, "Bachelor's Degree", "nested span.select__option-label must not duplicate option text");
});
