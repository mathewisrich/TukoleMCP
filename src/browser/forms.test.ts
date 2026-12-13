import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fillForm } from "./fill.ts";
import { readFields, unanswered } from "./forms.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { launchChromium } from "./launch.ts";
import { fieldFor } from "./match.ts";


const FORM = `<!doctype html><form id="f" action="https://example.invalid/submit" method="post">
  <label for="a">First Name *</label><input id="a" required>
  <label>Last Name <input name="last"></label>
  <label for="c">Email</label><input id="c" type="email">
  <label for="d">Phone</label><input id="d" type="tel">
  <input aria-label="LinkedIn Profile" type="url">
  <label for="g">Resume/CV</label><input id="g" type="file" style="display:none">
  <label for="h">Why do you want to work here?</label><textarea id="h"></textarea>
  <fieldset><legend>Are you legally authorized to work in the United States?</legend>
    <label><input type="radio" name="auth" value="1"> Yes</label>
    <label><input type="radio" name="auth" value="0"> No</label></fieldset>
  <label for="s">Will you require visa sponsorship?</label>
  <select id="s"><option value="">Select</option><option>Yes</option><option>No</option></select>
  <label for="l">Location (City)</label><input id="l" role="combobox">
  <label for="k">Gender</label><select id="k"><option>Decline</option><option>Male</option></select>
  <label for="co">Current company</label><input id="co">
  <label for="rl">Are you open to relocation?</label><select id="rl"><option value="">Select</option><option>Yes</option><option>No</option></select>
  <label for="iv">Have you interviewed here before?</label><input id="iv" role="combobox">
  <ul id="opts" style="display:none"><li role="option">Yes</li><li role="option">No</li></ul>
  <label><input type="checkbox" name="agree"> I agree to the privacy policy</label>
  <input type="hidden" name="token" value="x">
  <button type="submit">Submit application</button>
</form>
<script>
  const iv = document.getElementById("iv"), opts = document.getElementById("opts");
  iv.addEventListener("focus", () => { opts.style.display = "block"; });
  opts.addEventListener("click", (e) => { iv.dataset.chosen = e.target.textContent; opts.style.display = "none"; });
  window.submitted = 0; document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); window.submitted++; });</script>`;

test("a form is read, the saved details are typed in, and nothing else is touched", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    // No request may leave the page during the test.
    let requests = 0;
    await page.route("**/*", (route) => {
      requests++;
      return route.abort();
    });
    await page.setContent(FORM);

    const fields = await readFields(page);
    assert.deepEqual(
      fields.map((f) => [f.label, f.kind]),
      [
        ["First Name", "text"],
        ["Last Name", "text"],
        ["Email", "email"],
        ["Phone", "tel"],
        ["LinkedIn Profile", "url"],
        ["Resume/CV", "file"],
        ["Why do you want to work here?", "textarea"],
        ["Are you legally authorized to work in the United States?", "radio"],
        ["Will you require visa sponsorship?", "select"],
        ["Location (City)", "combobox"],
        ["Gender", "select"],
        ["Current company", "text"],
        ["Are you open to relocation?", "select"],
        ["Have you interviewed here before?", "combobox"],
        ["I agree to the privacy policy", "checkbox"],
      ],
    );
    assert.equal(fields[0]!.required, true);
    assert.deepEqual(fields[7]!.options, ["Yes", "No"]);

    const answers = new Map([
      ["first_name", { label: "First name", value: "Test" }],
      ["last_name", { label: "Last name", value: "Candidate" }],
      ["email", { label: "Email", value: "test@example.com" }],
      ["phone", { label: "Phone", value: "" }],
      ["linkedin", { label: "LinkedIn", value: "https://linkedin.com/in/test-candidate" }],
      ["location", { label: "Location", value: "Austin, TX" }],
      ["authorized_to_work", { label: "Authorized", value: "Yes" }],
      ["requires_sponsorship", { label: "Sponsorship", value: "Yes" }],
      ["gender", { label: "Gender", value: "Male" }],
    ]);
    // Answers given once before, including two that must never be used: eligibility and a personal question.
    const remembered = new Map([
      ["current company", "Acme"],
      ["are you open to relocation", "yes"],
      ["have you interviewed here before", "No"],
      ["will you require visa sponsorship", "No"],
      ["gender", "Male"],
    ]);
    const folder = mkdtempSync(path.join(os.tmpdir(), "tukole-test-"));
    after(() => rmSync(folder, { recursive: true, force: true }));
    const pdf = path.join(folder, "Resume_Acme.pdf");
    writeFileSync(pdf, "%PDF-1.4 test");
    const report = await fillForm(page, fields, answers, remembered, undefined, pdf, { jobInUS: true });
    assert.equal(report[5]!.note, "attached Resume_Acme.pdf");
    assert.deepEqual(report.filter((f) => f.action === "filled").map((f) => f.answerKey ?? f.label), [
      "first_name", "last_name", "email", "linkedin", "Resume/CV", "authorized_to_work", "requires_sponsorship", "gender", "Current company", "Are you open to relocation?", "Have you interviewed here before?",
    ]);
    assert.deepEqual(report.filter((f) => f.ask).map((f) => f.label), ["Are you open to relocation?", "Have you interviewed here before?"]);
    assert.match(report[3]!.note, /not saved your phone/);

    const state = await page.evaluate(() => ({
      first: (document.getElementById("a") as HTMLInputElement).value,
      last: (document.querySelector("[name=last]") as HTMLInputElement).value,
      email: (document.getElementById("c") as HTMLInputElement).value,
      essay: (document.getElementById("h") as HTMLTextAreaElement).value,
      authChosen: document.querySelectorAll("[name=auth]:checked").length,
      sponsorship: (document.getElementById("s") as HTMLSelectElement).value,
      location: (document.getElementById("l") as HTMLInputElement).value,
      gender: (document.getElementById("k") as HTMLSelectElement).selectedIndex,
      agreed: (document.querySelector("[name=agree]") as HTMLInputElement).checked,
      company: (document.getElementById("co") as HTMLInputElement).value,
      relocate: (document.getElementById("rl") as HTMLSelectElement).value,
      interviewed: document.getElementById("iv")!.dataset["chosen"],
      files: (document.getElementById("g") as HTMLInputElement).files?.length,
      submitted: (window as unknown as { submitted: number }).submitted,
    }));
    assert.deepEqual(state, {
      first: "Test", last: "Candidate", email: "test@example.com", essay: "",
      authChosen: 1, sponsorship: "Yes", location: "", gender: 1, agreed: false, company: "Acme", relocate: "Yes", interviewed: "No", files: 1, submitted: 0,
    });
    assert.equal(requests, 0);
  } finally {
    await browser.close();
  }
});

// Greenhouse's uploads, as its job boards draw them: the group around the file box says it is required (and its label
// has the star); the file box itself says nothing.
const UPLOADS = `<!doctype html><style>.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}</style>
<form action="https://example.invalid/apply" method="post">
  ${["resume|Resume/CV<span class=\"required\">*</span>|true", "cover_letter|Cover Letter|false", "portfolio|Portfolio<span>*</span>|"]
    .map((row) => {
      const [id, label, required] = row.split("|");
      return `<div role="group" aria-labelledby="upload-label-${id}"${required ? ` aria-required="${required}"` : ""} class="file-upload">
    <div id="upload-label-${id}" class="label upload-label">${label}</div>
    <div class="file-upload__wrapper"><div class="secondary-button"><div>
      <button type="button" class="btn btn--pill">Attach</button><label class="visually-hidden" for="${id}">Attach</label>
      <input id="${id}" class="visually-hidden" type="file" accept=".pdf,.doc,.docx,.txt,.rtf">
    </div></div><button type="button" class="btn btn--pill">Enter manually</button></div>
  </div>`;
    })
    .join("\n  ")}
  <button type="submit">Submit application</button>
</form>`;

test("an upload is required when the group around it says so, and stays a gap until a file is attached", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(UPLOADS);
    const fields = await readFields(page);
    assert.deepEqual(fields.map((f) => [f.label, f.kind, f.required]), [
      ["Resume/CV", "file", true],
      ["Cover Letter", "file", false],
      ["Portfolio", "file", true],
    ]);
    // Submit is refused while these are empty, and names each one.
    assert.deepEqual(await unanswered(page), ["Resume/CV (a file to attach)", "Portfolio (a file to attach)"]);

    const folder = mkdtempSync(path.join(os.tmpdir(), "tukole-test-"));
    after(() => rmSync(folder, { recursive: true, force: true }));
    const pdf = path.join(folder, "Resume.pdf");
    writeFileSync(pdf, "%PDF-1.4 test");
    await page.setInputFiles("#resume", pdf);
    assert.deepEqual(await unanswered(page), ["Portfolio (a file to attach)"]);
    await page.setInputFiles("#portfolio", pdf);
    assert.deepEqual(await unanswered(page), []);
  } finally {
    await browser.close();
  }
});

test("a question in the user's words finds one field, or none", () => {
  const labels = ["First Name", "Last Name", "Are you open to relocation for this role?", "What is the address from which you plan on working?", ""];
  assert.equal(fieldFor(labels, "are you open to relocation for this role"), 2);
  assert.equal(fieldFor(labels, "address"), 3);
  assert.equal(fieldFor(labels, "name"), -1);
  assert.equal(fieldFor(labels, "salary"), -1);
  assert.equal(fieldFor(labels, ""), -1);
});

test("a date box gets the day the answer names, or thirty days from now when the answer is in words", async () => {
  const { dayFor } = await import("./forms.ts");
  const today = new Date(2026, 10, 18);
  assert.equal(dayFor("3 to 4 weeks after an offer, so I can give notice", today).toDateString(), new Date(2026, 11, 18).toDateString());
  assert.equal(dayFor("01/15/2027", today).toDateString(), new Date(2027, 0, 15).toDateString());
});

test("on a page that is not a job system Tukole knows, the private answers are left for the user", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(FORM);
    const answers = new Map([
      ["first_name", { label: "First name", value: "Test" }],
      ["authorized_to_work", { label: "Authorized", value: "Yes" }],
      ["requires_sponsorship", { label: "Sponsorship", value: "No" }],
      ["gender", { label: "Gender", value: "Male" }],
    ]);
    const report = await fillForm(page, await readFields(page), answers, new Map(), undefined, undefined, { jobInUS: true, unknownSite: "careers.example.com" });
    assert.deepEqual(report.filter((f) => f.heldForSite).map((f) => f.answerKey).sort(), ["authorized_to_work", "gender", "requires_sponsorship"]);
    assert.equal(report.find((f) => f.answerKey === "first_name")?.action, "filled");
    const state = await page.evaluate(() => ({
      authChosen: document.querySelectorAll("[name=auth]:checked").length,
      sponsorship: (document.getElementById("s") as HTMLSelectElement).value,
      gender: (document.getElementById("k") as HTMLSelectElement).selectedIndex,
    }));
    assert.deepEqual(state, { authChosen: 0, sponsorship: "", gender: 0 });
  } finally {
    await browser.close();
  }
});

test("batch 1b: dayFor parses YYYY-MM-DD in local time and fillText respects yyyy-mm-dd / dd/mm/yyyy / mm/yyyy placeholders", { skip: NO_BROWSER }, async () => {
  const { dayFor, fillText } = await import("./forms.ts");
  const d = dayFor("2026-03-01", new Date(2026, 0, 1));
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate()], [2026, 2, 1]);

  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(`<!doctype html><form>
      <label for="d1">Start ISO</label><input id="d1" class="datepicker" placeholder="yyyy-mm-dd">
      <label for="d2">Start EU</label><input id="d2" class="datepicker" placeholder="dd/mm/yyyy">
      <label for="d3">Start US</label><input id="d3" class="datepicker" placeholder="mm/dd/yyyy">
      <label for="d4">Start Month</label><input id="d4" class="datepicker" placeholder="mm/yyyy">
    </form>`);
    const fields = await readFields(page);
    for (const f of fields) await fillText(page, f.index, "2026-03-01");
    assert.deepEqual(
      await Promise.all(["#d1", "#d2", "#d3", "#d4"].map((s) => page.inputValue(s))),
      ["2026-03-01", "01/03/2026", "03/01/2026", "03/2026"],
    );
  } finally {
    await browser.close();
  }
});

test("batch 1b: Teamtailor cookie decline, BambooHR file-input label, Personio header language switcher & * (required)", { skip: NO_BROWSER }, async () => {
  const { refuseCookies } = await import("./forms.ts");
  const { resumeField } = await import("./match.ts");
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(`<!doctype html>
      <dialog id="cookie-alert" open aria-label="Cookies">
        <button type="button" onclick="this.closest('dialog').removeAttribute('open');window.__declined=true">Decline all non-necessary cookies</button>
        <button type="button" onclick="document.getElementById('cookie-prefs').showModal()">Cookie preferences</button>
      </dialog>
      <dialog id="cookie-prefs"><p>Preferences</p></dialog>
      <header><div class="language-selector"><button type="button" role="combobox" aria-label="Select language, current: English">English</button></div></header>
      <form>
        <label for="em">Email<span aria-hidden="true">*</span><span> (required)</span></label><input id="em" type="email">
        <fieldset><legend>Resume</legend><input id="res" type="file" aria-label="file-input" required></fieldset>
      </form>`);
    const refused = await refuseCookies(page);
    assert.equal(refused, "Decline all non-necessary cookies");
    assert.equal(await page.evaluate(() => (window as any).__declined === true && !document.getElementById("cookie-prefs")!.hasAttribute("open")), true);

    const fields = await readFields(page);
    assert.equal(fields.some((f) => /select language/i.test(f.label)), false, "header language switcher ignored");
    const email = fields.find((f) => f.kind === "email");
    assert.equal(email?.label, "Email");
    assert.equal(email?.required, true);
    const resume = resumeField(fields);
    assert.equal(resume?.label, "Resume");
  } finally {
    await browser.close();
  }
});

test("a French, Norwegian or German cookie banner is refused", { skip: NO_BROWSER }, async () => {
  const { refuseCookies } = await import("./forms.ts");
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(`<dialog open aria-label="Cookies"><p>Ce site utilise des cookies.</p><button type="button" onclick="this.closest('dialog').removeAttribute('open')">Refuser les cookies facultatifs</button></dialog>`);
    assert.equal(await refuseCookies(page), "Refuser les cookies facultatifs");
    await page.setContent(`<dialog open aria-label="Informasjonskapsler"><p>Denne nettsiden bruker informasjonskapsler.</p><button type="button" onclick="this.closest('dialog').removeAttribute('open')">Avslå alle ikke-nødvendige informasjonskapsler</button></dialog>`);
    assert.equal(await refuseCookies(page), "Avslå alle ikke-nødvendige informasjonskapsler");
    await page.setContent(`<dialog open><p>Wir verwenden Cookies.</p><button type="button" onclick="this.closest('dialog').removeAttribute('open')">Notwendigen zustimmen</button></dialog>`);
    assert.equal(await refuseCookies(page), "Notwendigen zustimmen");
  } finally {
    await browser.close();
  }
});

test("leading stars, role=group aria-labelledby, CookieScript necessary button, Breezy h3 questions and Rippling PhoneInput combobox", { skip: NO_BROWSER }, async () => {
  const { refuseCookies } = await import("./forms.ts");
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(`<!doctype html>
      <div id="cookiescript_injected" class="cookie-banner" role="dialog" aria-label="Cookies">
        <p>We use cookies.</p>
        <button type="button" id="ck-nec" onclick="this.parentElement.remove();window.__refused=true">Agree to necessary</button>
        <button type="button" id="ck-all">Agree to all</button>
      </div>
      <form>
        <div><label for="sc">*School</label><input id="sc" type="text"></div>
        <div><span id="addr-lbl">*Address</span><input id="addr" aria-labelledby="addr-lbl" type="text" value="GeoIP City"></div>
        <div role="group" aria-labelledby="li-lbl"><span id="li-lbl">*LinkedIn Profile</span><input id="li" type="text"></div>
        <div class="dropzone"><label for="ph"><svg><title>Photo</title></svg></label><input id="ph" type="file"><span>Photo</span></div>
        <div class="PhoneInput">
          <label for="tel">Phone number</label>
          <input id="cc" role="combobox" aria-label="Search" value="+1">
          <input id="tel" type="tel">
        </div>
        <ul class="questions">
          <li class="question"><div><h3><span>Current Company</span><span class="required">*</span></h3><input id="co" type="text"></div></li>
          <li class="question">
            <h3><span>Gender</span></h3>
            <ul>
              <li><label><input type="radio" name="gender" value="female"><span>Female</span></label></li>
              <li><label><input type="radio" name="gender" value="male"><span>Male</span></label></li>
            </ul>
          </li>
        </ul>
      </form>`);
    assert.equal(await refuseCookies(page), "Agree to necessary");
    assert.equal(await page.evaluate(() => (window as any).__refused === true), true);

    const fields = await readFields(page);
    assert.deepEqual(
      fields.map((f) => [f.label, f.kind, f.required]),
      [
        ["School", "text", true],
        ["Address", "prefilled", true],
        ["LinkedIn Profile", "text", true],
        ["", "file", false],
        ["Phone number", "tel", false],
        ["Current Company", "text", true],
        ["Gender", "radio", false],
      ],
    );
    assert.equal(await page.inputValue("#cc"), "+1", "Rippling PhoneInput country combobox skipped and untouched");
  } finally {
    await browser.close();
  }
});

test("Rippling custom questions wrapped 6-7 levels above input/combobox with preceding <p> prompt are labelled, while trailing helper <p> is ignored", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(`<!doctype html>
      <form action="https://example.invalid/submit" method="post">
        <div class="marginY--36">
          <div class="paddingX--16">
            <div class="marginBottom--4"><p class="css-i4dt0z">Do you have a Highschool Diploma?</p></div>
          </div>
          <div class="css-2a15f5" data-testid="field">
            <div class="wrap-a"><div class="wrap-b"><div class="wrap-c">
              <div id="field-55" role="combobox" aria-label="Select" aria-required="true" tabindex="0">Select</div>
            </div></div></div>
          </div>
        </div>
        <div class="marginY--36">
          <div class="paddingX--16">
            <div class="marginBottom--4"><p class="css-i4dt0z">What is your LinkedIn Profile?</p></div>
          </div>
          <div class="css-2a15f5" data-testid="field">
            <div class="wrap-a"><div class="wrap-b">
              <input id="field-73" name="CH-Y056Q8A" type="text" required>
            </div></div>
          </div>
        </div>
        <div class="marginY--36">
          <div data-testid="field">
            <input id="field-help" name="custom_notes" type="text">
            <p class="help">Trailing helper text should not replace field name</p>
          </div>
        </div>
        <button type="submit">Submit application</button>
      </form>
      <ul id="diploma-menu" role="listbox" style="display:none"><li role="option">Yes</li><li role="option">No</li></ul>
      <script>
        const cb = document.getElementById("field-55");
        const menu = document.getElementById("diploma-menu");
        cb.addEventListener("click", () => {
          cb.setAttribute("aria-controls", "diploma-menu");
          cb.setAttribute("aria-expanded", "true");
          menu.style.display = "block";
        });
        menu.querySelectorAll("[role=option]").forEach((opt) => {
          opt.addEventListener("click", () => {
            cb.textContent = opt.textContent;
            menu.style.display = "none";
          });
        });
      </script>`);

    const fields = await readFields(page);
    assert.deepEqual(
      fields.map((f) => [f.label, f.kind, f.required]),
      [
        ["Do you have a Highschool Diploma?", "combobox", true],
        ["What is your LinkedIn Profile?", "text", true],
        ["custom_notes", "text", false],
      ],
    );

    const answers = new Map([
      ["linkedin", { label: "LinkedIn", value: "https://linkedin.com/in/test-candidate" }],
    ]);
    const remembered = new Map([["do you have a highschool diploma", "Yes"]]);
    await fillForm(page, fields, answers, remembered, undefined, undefined, { jobInUS: true });
    assert.equal(await page.textContent("#field-55"), "Yes");
    assert.equal(await page.inputValue("#field-73"), "https://linkedin.com/in/test-candidate");
  } finally {
    await browser.close();
  }
});

test("Ashby Baseten replica: 'unrestricted work authorization' yes/no fills from authorized_to_work and voluntary EEO radios fill with required=false", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("https://jobs.ashbyhq.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: `<!doctype html><html><body>
          <form>
            <div class="_fieldEntry_1jxsh_28 ashby-application-form-field-entry" data-field-path="6851a721-0abe-4ebd-a1e7-4aa1f55d7001">
              <label class="_heading_f7cvd_52 _required_f7cvd_91 _label_1jxsh_42 ashby-application-form-question-title" for="6851a721-0abe-4ebd-a1e7-4aa1f55d7001">Do you currently have unrestricted work authorization in the United States?</label>
              <div class="_container_1svni_28 _yesno_1jxsh_149 ashby-application-form-input-yesno">
                <button type="button" id="auth-yes" class="ashby-application-form-input-yesno-option" aria-pressed="false" data-option="yes">Yes</button>
                <button type="button" id="auth-no" class="ashby-application-form-input-yesno-option" aria-pressed="false" data-option="no">No</button>
                <input type="checkbox" tabindex="-1" name="6851a721-0abe-4ebd-a1e7-4aa1f55d7001">
              </div>
            </div>
            <fieldset class="_container_1258i_28 _fieldEntry_1jxsh_28 ashby-application-form-input-radio-group">
              <label class="_heading_f7cvd_52  _label_1jxsh_42 ashby-application-form-question-title" for="_systemfield_eeoc_gender">Gender</label>
              <div><input type="radio" id="g0" name="eeoc_gender"><label for="g0">Male</label></div>
              <div><input type="radio" id="g1" name="eeoc_gender"><label for="g1">Female</label></div>
              <div><input type="radio" id="g2" name="eeoc_gender"><label for="g2">Decline to self-identify</label></div>
            </fieldset>
            <fieldset class="_container_1258i_28 _fieldEntry_1jxsh_28 ashby-application-form-input-radio-group">
              <label class="_heading_f7cvd_52  _label_1jxsh_42 ashby-application-form-question-title" for="_systemfield_eeoc_race">Race</label>
              <div><input type="radio" id="r0" name="eeoc_race"><label for="r0">Hispanic or Latino</label></div>
              <div><input type="radio" id="r1" name="eeoc_race"><label for="r1">White (Not Hispanic or Latino)</label></div>
              <div><input type="radio" id="r2" name="eeoc_race"><label for="r2">Black or African American (Not Hispanic or Latino)</label></div>
              <div><input type="radio" id="r3" name="eeoc_race"><label for="r3">Decline to self-identify</label></div>
            </fieldset>
            <fieldset class="_container_1258i_28 _fieldEntry_1jxsh_28 ashby-application-form-input-radio-group">
              <label class="_heading_f7cvd_52  _label_1jxsh_42 ashby-application-form-question-title" for="_systemfield_eeoc_veteran_status">Veteran Status</label>
              <div><input type="radio" id="v0" name="eeoc_vet"><label for="v0">I identify as one or more of the classifications of protected veteran listed above</label></div>
              <div><input type="radio" id="v1" name="eeoc_vet"><label for="v1">I am not a protected veteran</label></div>
              <div><input type="radio" id="v2" name="eeoc_vet"><label for="v2">I decline to self-identify for protected veteran status</label></div>
            </fieldset>
          </form>
          <script>
            document.querySelectorAll(".ashby-application-form-input-yesno-option").forEach((btn) => {
              btn.addEventListener("click", () => {
                btn.parentElement.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
              });
            });
          </script>
        </body></html>`,
      }),
    );
    await page.goto("https://jobs.ashbyhq.com/baseten/test/application");
    const fields = await readFields(page);
    assert.deepEqual(
      fields.map((f) => [f.label, f.kind, f.required]),
      [
        ["Do you currently have unrestricted work authorization in the United States?", "yesno", true],
        ["Gender", "radio", false],
        ["Race", "radio", false],
        ["Veteran Status", "radio", false],
      ],
    );
    const answers = new Map([
      ["authorized_to_work", { label: "Authorized to work in the US", value: "Yes" }],
      ["gender", { label: "Gender", value: "Male" }],
      ["race", { label: "Race", value: "Black or African American" }],
      ["veteran", { label: "Veteran status", value: "No" }],
    ]);
    const report = await fillForm(page, fields, answers, new Map(), undefined, undefined, { jobInUS: true });
    assert.equal(report.find((r) => r.label.includes("unrestricted work authorization"))?.action, "filled");
    assert.equal(report.find((r) => r.label.includes("unrestricted work authorization"))?.answerKey, "authorized_to_work");
    assert.equal(await page.getAttribute("#auth-yes", "aria-pressed"), "true");
    assert.equal(await page.isChecked("#g0"), true);
    assert.equal(await page.isChecked("#r2"), true);
    assert.equal(await page.isChecked("#v1"), true);
  } finally {
    await browser.close();
  }
});
