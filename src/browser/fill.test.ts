/**
 * The filler's privacy rule, end to end: the user's work-authorization, sponsorship, citizenship, gender,
 * pronouns, race, veteran and disability answers are only ever picked from a list with exactly one matching
 * choice. They are never typed into a box, whatever the box asks and whatever answers are saved or
 * remembered. Also the read-back after the fill, and phones typed with the user's own country code.
 * A page set from memory; every request is aborted.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fillForm, heldWrong, livesIn, withCode } from "./fill.ts";
import { findWayIn, pickOption, readFields, refuseCookies } from "./forms.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { launchChromium } from "./launch.ts";
import { applyWords, questionKey } from "./match.ts";


/** Questions worded as live forms word them, each in a box that takes typing. */
const PRIVATE_BOXES: readonly (readonly [id: string, label: string, tag: "input" | "textarea"])[] = [
  ["pronouns-long", "What are your preferred gender pronouns? (She/Her/Hers; He/Him/His; They/Them/Theirs, etc.)", "input"],
  ["pronouns", "Pronouns", "input"],
  ["gender", "Gender", "input"],
  ["gender-identity", "How do you describe your gender identity?", "textarea"],
  ["veteran", "Are you a protected veteran?", "input"],
  ["race", "Race/Ethnicity", "input"],
  ["hispanic", "Are you Hispanic/Latino?", "input"],
  ["disability", "Do you have a disability?", "textarea"],
  ["authorized", "Are you legally authorized to work in the United States?", "input"],
  ["sponsorship", "Will you now or in the future require visa sponsorship?", "input"],
  ["citizenship", "Country of citizenship", "input"],
  ["countries", "In what countries are you legally authorized to work?", "input"],
  ["resident", "Since obtaining your most recent citizenship, did you afterwards become a permanent resident in any other country/region?", "textarea"],
];

/** Boxes that once matched a rule they should not have. */
const WRONG_RULE_BOXES: readonly (readonly [id: string, label: string, tag: "input" | "textarea"])[] = [
  ["eid", "If you currently work, or have previously worked, at Northwind or a company acquired by Northwind, please provide your Employee ID (EID). This information is required for former/current employees.", "input"],
  ["pronunciation", "Name Pronunciation", "input"],
  ["open-source", "Share 2–3 of your open-source contributions with links (GitHub PRs, issues, or projects you maintain), and a quick note on your role and what each one involved.", "textarea"],
];

const box = ([id, label, tag]: readonly [string, string, "input" | "textarea"]): string =>
  `<label for="${id}">${label} *</label>${tag === "input" ? `<input id="${id}" required>` : `<textarea id="${id}" required></textarea>`}`;

const PAGE = `<!doctype html><form id="f" action="https://example.invalid/apply" method="post">
  <label for="full">Full name *</label><input id="full" required>
  ${PRIVATE_BOXES.map(box).join("\n  ")}
  ${WRONG_RULE_BOXES.map(box).join("\n  ")}
  <fieldset><legend>Which countries are you legally authorized to work in?</legend>
    <label><input type="checkbox" name="wc" value="us"> United States</label>
    <label><input type="checkbox" name="wc" value="ca"> Canada</label>
    <label><input type="checkbox" name="wc" value="uk"> United Kingdom</label></fieldset>
  <label for="gender-list">Gender</label><select id="gender-list"><option value="">Select</option><option>Male</option><option>Female</option><option>Decline to self-identify</option></select>
  <label for="phone">Phone *</label>
  <div class="phone"><button type="button" aria-label="Select country calling code: Netherlands">NL</button><input id="phone" type="tel" value="+31"></div>
  <label for="mobile">Mobile phone</label>
  <div class="phone"><button type="button" aria-label="Select country. Currently United States"><span>+1</span></button><input id="mobile" type="tel"></div>
  <button type="submit">Submit application</button>
</form>
<script>window.submitted = 0; document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); window.submitted++; });</script>`;

/** Every saved answer, the private ones included, with values easy to spot if they leak. */
const ANSWERS = new Map<string, { label: string; value: string }>([
  ["full_name", { label: "Full name", value: "Test Candidate" }],
  ["phone", { label: "Phone", value: "555-555-0100" }],
  ["location", { label: "Location", value: "Austin, TX" }],
  ["country", { label: "Country you live in", value: "United States" }],
  ["github", { label: "GitHub", value: "https://github.com/test-candidate-example" }],
  ["employed_before", { label: "Ever worked at the company", value: "No" }],
  ["authorized_to_work", { label: "Authorized to work in the US", value: "Yes" }],
  ["requires_sponsorship", { label: "Will need visa sponsorship", value: "No" }],
  ["authorized_countries", { label: "Countries authorized to work in", value: "United States" }],
  ["citizenship", { label: "Country of citizenship", value: "United States" }],
  ["resident_elsewhere", { label: "Permanent resident of another country", value: "No" }],
  ["gender", { label: "Gender", value: "Female" }],
  ["pronouns", { label: "Pronouns", value: "She/Her" }],
  ["veteran", { label: "Veteran status", value: "I am not a protected veteran" }],
  ["hispanic_latino", { label: "Hispanic or Latino", value: "No" }],
  ["race", { label: "Race or ethnicity", value: "Asian" }],
  ["disability", { label: "Disability", value: "No" }],
]);

test("no private answer is ever typed into a box, even with every answer saved and remembered", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    let requests = 0;
    await page.route("**/*", (route) => {
      requests++;
      return route.abort();
    });
    await page.setContent(PAGE);
    const fields = await readFields(page);
    // As if each private question had been answered before: such an answer must still never be typed in.
    // (The other boxes get no remembered answer: the saved No, full name and GitHub link must simply not go in.)
    const remembered = new Map<string, string>(PRIVATE_BOXES.map(([, label]) => [questionKey(label), "Female"]));
    remembered.set(questionKey("Which countries are you legally authorized to work in?"), "United States");
    const report = await fillForm(page, fields, ANSWERS, remembered);

    for (const [id, label] of [...PRIVATE_BOXES, ...WRONG_RULE_BOXES]) {
      assert.equal(await page.inputValue(`#${id}`), "", `“${label.slice(0, 60)}” got something typed into it`);
      const line = report.find((r) => r.label === label);
      assert.ok(line, `no report line for “${label.slice(0, 60)}”`);
      assert.equal(line.action, "needs_you", label);
    }
    // The private lines say why they were left, and never carry the saved value.
    for (const [, label] of PRIVATE_BOXES) {
      const line = report.find((r) => r.label === label)!;
      assert.match(line.note, /work-authorization|personal question|yours/, label);
      assert.doesNotMatch(line.note, /Female|She\/Her|Asian|protected veteran/, label);
    }
    // A tick-box question about where the user may work is theirs to tick, even with a remembered answer.
    assert.equal(await page.locator("input[name='wc']:checked").count(), 0, "a country was ticked for a work-authorization question");
    // The same private answer is still picked from a list that has exactly one matching choice.
    assert.equal(await page.inputValue("#gender-list"), "Female");
    assert.equal(report.find((r) => r.label === "Gender" && r.kind === "select")?.action, "filled");
    // A phone box set to another country gets the number with the user's own code, not read as a Dutch or Brazilian number.
    assert.equal(await page.inputValue("#phone"), "+1 555-555-0100");
    // A box already set to the user's own country takes the number as saved (Kula read "+1 555…" as "1 (555) 555-010").
    assert.equal(await page.inputValue("#mobile"), "555-555-0100");
    assert.equal(await page.inputValue("#full"), "Test Candidate");
    assert.equal(await page.evaluate(() => (window as unknown as { submitted: number }).submitted), 0);
    assert.equal(requests, 0);
  } finally {
    await browser.close();
  }
});

test("an answer the box did not keep, or kept wrong, is reported as left for the user", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    // A box that throws away what is typed when it loses focus (Lever's place box, a list behind a cookie
    // modal), and one that rewrites the number as another country's (Recruitee: +55 55 5501 00).
    await page.setContent(`<form>
      <label for="first">First name</label><input id="first">
      <label for="city">Current location</label><input id="city">
      <label for="phone">Phone</label><input id="phone" type="tel">
      </form><script>
        document.getElementById("city").addEventListener("blur", (e) => { e.target.value = ""; });
        document.getElementById("phone").addEventListener("blur", (e) => { e.target.value = "+55 55 5501 00"; });
      </script>`);
    const fields = await readFields(page);
    const report = await fillForm(page, fields, ANSWERS);
    const line = (label: string) => report.find((r) => r.label === label)!;
    assert.equal(line("First name").action, "needs_you", "no first name was saved");
    assert.equal(line("Current location").action, "needs_you");
    assert.match(line("Current location").note, /did not keep/);
    assert.equal(line("Phone").action, "needs_you");
    assert.match(line("Phone").note, /\+55 55 5501 00/);
    // A wrong number is taken out again, so it never waits in the form.
    assert.equal(await page.inputValue("#phone"), "");
  } finally {
    await browser.close();
  }
});

test("a page that clears name and email in place when another field opens is filled again once", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    // Datadog's Greenhouse form: the same inputs stay, and their words are wiped once when Country is opened.
    await page.setContent(`<form action="https://example.invalid/apply" method="post">
      <label for="fn">First Name</label><input id="fn" required>
      <label for="ln">Last Name</label><input id="ln" required>
      <label for="pf">Preferred First Name</label><input id="pf">
      <label for="em">Email</label><input id="em" type="email" required>
      <label id="country-label" for="country">Country</label>
      <input id="country" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="country-label">
      <div id="country-menu" role="listbox" style="display:none"></div>
    </form><script>
      let wiped = false;
      const countries = ["Canada +1", "United States +1"];
      const input = document.getElementById("country");
      const menu = document.getElementById("country-menu");
      input.addEventListener("mousedown", () => {
        if (wiped) return;
        wiped = true;
        for (const id of ["fn", "ln", "pf", "em"]) document.getElementById(id).value = "";
      });
      const draw = () => {
        menu.innerHTML = countries.map((c) => '<div role="option">' + c + '</div>').join("");
        menu.style.display = "block";
        input.setAttribute("aria-expanded", "true");
        menu.querySelectorAll("[role=option]").forEach((opt) => opt.addEventListener("mousedown", (e) => {
          e.preventDefault();
          input.value = opt.textContent;
          menu.style.display = "none";
        }));
      };
      input.addEventListener("click", draw);
      input.addEventListener("input", draw);
    </script>`);
    const answers = new Map([
      ...ANSWERS,
      ["first_name", { label: "First name", value: "Taylor" }],
      ["last_name", { label: "Last name", value: "Example" }],
      ["email", { label: "Email", value: "taylor@example.invalid" }],
    ]);
    const report = await fillForm(page, await readFields(page), answers, new Map());
    const line = (label: string) => report.find((r) => r.label === label);
    assert.equal(await page.inputValue("#fn"), "Taylor");
    assert.equal(await page.inputValue("#ln"), "Example");
    assert.equal(await page.inputValue("#em"), "taylor@example.invalid");
    assert.equal(line("First Name")?.action, "filled");
    assert.equal(line("Email")?.action, "filled");
    assert.equal(line("Preferred First Name")?.action, "filled");
  } finally {
    await browser.close();
  }
});

test("a phone number goes in with the user's own country code, and only the same number reads back right", () => {
  assert.equal(withCode("555-555-0100", "+1"), "+1 555-555-0100");
  assert.equal(withCode("1 (555) 555-0100", "+1"), "+1 (555) 555-0100");
  assert.equal(withCode("+44 20 7946 0000", "+1"), "+44 20 7946 0000");
  const phone = { how: "phone" as const, value: "+1 555-555-0100", code: "+1" };
  assert.equal(heldWrong(phone, "+1 555 555 0100"), null);
  assert.equal(heldWrong(phone, "(555) 555-0100"), null);
  assert.equal(heldWrong(phone, "+55 55 5501 00"), "wrong");
  assert.equal(heldWrong(phone, ""), "empty");
  // A month picker that shows this month instead of the one wanted holds a wrong answer (Kula: "Dec 2026").
  const date = { how: "date" as const, value: "09/01/2018", day: new Date(2018, 8, 1) };
  assert.equal(heldWrong(date, "Sep 2018"), null);
  assert.equal(heldWrong(date, "09/2018"), null);
  assert.equal(heldWrong(date, "Dec 2026"), "wrong");
  assert.equal(heldWrong({ how: "text", value: "University of Texas at Austin" }, "University of Te"), "cut");
});

test("a click while filling never sends the form, even through buttons with no type", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    // A Yes/No drawn as two <button>s with no type inside the form: each is a submit button, and this page does not
    // stop the click from sending. So is the Decline button of a "cookie" notice inside the form.
    await page.setContent(`<form id="f" action="https://example.invalid/apply" method="post">
      <label for="first">First name</label><input id="first">
      <fieldset><legend>Have you worked at Acme before?</legend>
        <div class="yesno"><button>Yes</button><button>No</button></div></fieldset>
      <div class="cookie-note">We use cookies. <button>Decline</button></div>
      </form><script>
        window.sent = 0;
        document.addEventListener("submit", (e) => { e.preventDefault(); window.sent++; });
        for (const b of document.querySelectorAll(".yesno button")) b.addEventListener("click", () => {
          for (const o of document.querySelectorAll(".yesno button")) o.setAttribute("aria-pressed", String(o === b));
        });
      </script>`);
    // A button inside the application form is never taken for a cookie banner's, whatever the words around it.
    assert.equal(await refuseCookies(page), "");
    const fields = await readFields(page);
    const yesno = fields.find((f) => f.kind === "yesno");
    assert.ok(yesno, `the Yes/No was not read; the reader saw ${fields.map((f) => `${f.label} (${f.kind})`).join(" | ")}`);
    const report = await fillForm(page, fields, ANSWERS);
    assert.equal(report.find((r) => r.kind === "yesno")?.action, "filled");
    assert.equal(await page.getAttribute(".yesno button:nth-child(2)", "aria-pressed"), "true");
    // Picked on its own too (the form browser's change() does this).
    await pickOption(page, yesno, "Yes");
    assert.equal(await page.evaluate(() => (window as unknown as { sent: number }).sent), 0, "a click while filling sent the form");
    // The hold is let go afterwards: the form's own submit still works when the user presses it.
    await page.evaluate(() => (document.getElementById("f") as HTMLFormElement).requestSubmit());
    assert.equal(await page.evaluate(() => (window as unknown as { sent: number }).sent), 1);
  } finally {
    await browser.close();
  }
});

test("a remembered answer is never put into a private question, and a country is ticked only where the user lives", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    const questions = ["Are you a U.S. permanent resident?", "What is your military status?", "Do you identify as part of the LGBTQ+ community?"];
    await page.setContent(`<form>
      ${questions.map((q, i) => `<label for="p${i}">${q}</label><select id="p${i}"><option value="">Select</option><option>Yes</option><option>No</option></select>`).join("\n")}
      <label for="text0">Do you currently hold an H-1B?</label><input id="text0">
      <fieldset><legend>Which countries would you be willing to relocate to?</legend>
        <label><input type="checkbox" name="move" value="us"> United States</label><label><input type="checkbox" name="move" value="ca"> Canada</label></fieldset>
      <fieldset><legend>Country of residence</legend>
        <label><input type="checkbox" name="home" value="us"> United States</label><label><input type="checkbox" name="home" value="ca"> Canada</label></fieldset>
      </form>`);
    const fields = await readFields(page);
    const remembered = new Map<string, string>([...questions, "Do you currently hold an H-1B?"].map((q) => [questionKey(q), "No"]));
    const report = await fillForm(page, fields, ANSWERS, remembered);
    for (const [i, question] of questions.entries()) {
      assert.equal(await page.inputValue(`#p${i}`), "", `${question} was answered for the user`);
      const line = report.find((r) => r.label === question)!;
      assert.equal(line.action, "needs_you");
      assert.equal(line.ask, false, `${question} offered to be remembered`);
      assert.doesNotMatch(line.note, /answered|No\b/, question);
    }
    assert.equal(await page.inputValue("#text0"), "");
    assert.equal(await page.locator("input[name='move']:checked").count(), 0, "the user's country was ticked as a place to move to");
    assert.deepEqual(await page.locator("input[name='home']:checked").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)), ["us"]);
  } finally {
    await browser.close();
  }
});

test("a list known only by its choices is never ticked or picked from a remembered answer, nor is a remembered private choice", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(`<form>
      <fieldset><legend>Which of these describe you</legend>
        <label><input type="checkbox" name="who" value="white"> White</label>
        <label><input type="checkbox" name="who" value="asian"> Asian</label>
        <label><input type="checkbox" name="who" value="black"> Black or African American</label></fieldset>
      <label for="bg">Which best describes you?</label>
      <select id="bg"><option value="">Select</option><option>Caucasian</option><option>Middle Eastern</option><option>Indigenous</option></select>
      <label for="one">Select one</label>
      <select id="one"><option value="">Select</option><option>Asian</option><option>Something else</option></select>
      <fieldset><legend>Tell us about yourself</legend>
        <label><input type="checkbox" name="self" value="asian"> Asian</label>
        <label><input type="checkbox" name="self" value="other"> Something else</label></fieldset>
    </form>`);
    const fields = await readFields(page);
    const remembered = new Map<string, string>([
      [questionKey("Which of these describe you"), "Asian"],
      [questionKey("Which best describes you?"), "Caucasian"],
      [questionKey("Select one"), "Asian"],
      [questionKey("Tell us about yourself"), "Asian"],
    ]);
    const report = await fillForm(page, fields, ANSWERS, remembered);
    assert.equal(await page.locator("input:checked").count(), 0, "a private box was ticked from a remembered answer");
    assert.equal(await page.inputValue("#bg"), "", "a list known by its choices was picked from a remembered answer");
    assert.equal(await page.inputValue("#one"), "", "a remembered private choice was picked");
    for (const question of ["Which of these describe you", "Which best describes you?", "Select one", "Tell us about yourself"]) {
      const line = report.find((r) => r.label === question);
      assert.equal(line?.action, "needs_you", question);
      assert.match(line!.note, /personal question/, question);
      assert.doesNotMatch(line!.note, /Asian|Caucasian/, question);
    }
  } finally {
    await browser.close();
  }
});

test("a country question is the user's home only when it asks where they live", () => {
  for (const q of ["Country", "Country of residence", "Which country are you based in?", "In which country do you currently reside?"]) assert.equal(livesIn(q), true, q);
  for (const q of ["Which countries would you be willing to relocate to?", "Which countries are you open to working in?", "Countries you would travel to", "a list of 8 tick boxes"]) assert.equal(livesIn(q), false, q);
  // A box that kept only the last seven digits lost the area code.
  assert.equal(heldWrong({ how: "phone", value: "555-555-0100", code: "+1" }, "555-0100"), "wrong");
  assert.equal(heldWrong({ how: "phone", value: "555-0100", code: null }, "555-0100"), null);
});

test("an application form's own send button is never taken for the way into it", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    // The filler looks for a way in when it does not see a form yet, or first of all when it remembers the words of a
    // site's way in ("Apply"). The form's own "Apply" (a button with no type, so a submit button) must not be it.
    await page.setContent(`<form action="https://example.invalid/apply" method="post"><label for="n">Name</label><input id="n"><label for="e">Email</label><input id="e" type="email"><button>Apply</button></form>`);
    assert.equal(await findWayIn(page, applyWords), null);
    await page.setContent(`<form action="https://example.invalid/apply" method="post"><label for="r">Resume</label><input id="r" type="file"><button type="submit">Apply now</button></form>`);
    assert.equal(await findWayIn(page, applyWords), null);
    // A link, or a form with nothing to fill that only opens the application page, still is.
    await page.setContent(`<form action="https://example.invalid/jobs/1/apply" method="get"><button>Apply for this job</button></form>`);
    assert.equal((await findWayIn(page, applyWords))?.words, "Apply for this job");
    await page.setContent(`<form><label for="n">Name</label><input id="n"><label for="e">Email</label><input id="e"><button>Apply now</button></form><a href="https://example.invalid/jobs/1/apply">Apply now</a>`);
    assert.equal((await findWayIn(page, applyWords))?.href, "https://example.invalid/jobs/1/apply");
    // A renamed Teamtailor apply button, and not a share button beside it.
    await page.setContent(`<button class="z-career-floating-job-apply-button">Drive for 725</button><button>Share page</button>`);
    assert.equal((await findWayIn(page, applyWords))?.words, "Drive for 725");
    await page.setContent(`<button class="z-career-floating-job-apply-button">Apply with LinkedIn</button>`);
    assert.equal(await findWayIn(page, applyWords), null);
    // "Send søknad" and "Send application" inside a form that already has answers are the submit, never the way in.
    const filled = `<form action="https://example.invalid/apply" method="post">
      <label for="n">Name</label><input id="n" value="Taylor Example">
      <label for="e">Email</label><input id="e" type="email" value="taylor@example.invalid">
      <button type="button">LABEL</button></form>`;
    await page.setContent(filled.replace("LABEL", "Send søknad"));
    assert.equal(await findWayIn(page, applyWords), null);
    await page.setContent(filled.replace("LABEL", "Send application"));
    assert.equal(await findWayIn(page, applyWords), null);
    await page.setContent(`<form action="https://example.invalid/send" method="post"><label for="e">Email</label><input id="e" type="email"><button type="button">Send søknad</button></form>`);
    assert.equal(await findWayIn(page, applyWords), null);
    await page.setContent(`<form action="https://example.invalid/send" method="post"><label for="e">Email</label><input id="e" type="email"><button type="button" class="z-career-floating-job-apply-button">Send</button></form>`);
    assert.equal(await findWayIn(page, applyWords), null);
    await page.setContent(`<button type="button">Send søknad</button>`);
    assert.equal((await findWayIn(page, applyWords))?.words, "Send søknad");
    await page.setContent(filled.replace("LABEL", "Send søknad").replace('type="button"', 'type="button" class="z-career-floating-job-apply-button"'));
    assert.equal(await findWayIn(page, applyWords), null);
    await page.setContent(`<form action="https://example.invalid/send" method="post"><label for="e">E-mail</label><input id="e" type="email"><button type="button">Postuler</button></form>`);
    assert.equal(await findWayIn(page, applyWords), null);
    await page.setContent(`<div><label for="a">Fornavn</label><input id="a"><label for="b">Etternavn</label><input id="b"><button type="button">Send søknad!</button></div>`);
    assert.equal(await findWayIn(page, applyWords), null);
    await page.setContent(`<div><label for="p">Prénom</label><input id="p"><label for="n2">Nom de famille</label><input id="n2"><button type="button">Postuler</button></div>`);
    assert.equal(await findWayIn(page, applyWords), null);
    await page.setContent(`<button type="button">Postuler</button>`);
    assert.equal((await findWayIn(page, applyWords))?.words, "Postuler");
    // A way in already pressed scores below zero, so its apply class cannot be pressed again.
    await page.setContent(`<button class="z-career-floating-job-apply-button">Drive for 725</button>`);
    assert.equal(await findWayIn(page, () => -1), null);
  } finally {
    await browser.close();
  }
});

test("a renamed Teamtailor button points at the job's application page, and an iCIMS off-host Apply does not", { skip: NO_BROWSER }, async () => {
  const { accountWallUrl } = await import("./form-browser.ts");
  assert.equal(accountWallUrl("https://abudhabi-nyu.icims.com/jobs/18833/chemist/login?loginOnly=1"), true);
  assert.equal(accountWallUrl("https://abudhabi-nyu.icims.com/jobs/18833/chemist/job"), false);
  assert.equal(accountWallUrl("https://www.udst.edu.qa/admissions/how-apply"), false);
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("https://jobs.example.invalid/**", (route) => route.fulfill({
      status: 200,
      contentType: "text/html",
      body: `<button class="z-career-floating-job-apply-button">Drive for 725</button>`,
    }));
    await page.goto("https://jobs.example.invalid/jobs/1722099-delivery-driver");
    assert.equal((await findWayIn(page, applyWords))?.href, "https://jobs.example.invalid/jobs/1722099-delivery-driver/applications/new");
    await page.route("https://careers.example.icims.com/**", (route) => route.fulfill({
      status: 200,
      contentType: "text/html",
      body: `<a href="https://www.example.edu/admissions/how-apply">Apply for this job</a><a href="https://careers.example.icims.com/jobs/4916/chemistry/login?loginOnly=1">Apply</a>`,
    }));
    await page.goto("https://careers.example.icims.com/jobs/4916/chemistry/job");
    const way = await findWayIn(page, applyWords);
    assert.equal(way?.words, "Apply");
    assert.match(way?.href ?? "", /\/login/);
  } finally {
    await browser.close();
  }
});

test("a link to this posting's own apply page is the way in, in any language", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("https://jobs.example.invalid/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      const body = path === "/job/1"
        ? `<a href="/job/1/apply">Jetzt los</a><a href="/job/2/apply">Andere Stelle</a>`
        : `<a href="/job/2/apply">Jetzt los</a>`;
      return route.fulfill({ status: 200, contentType: "text/html", body });
    });
    await page.goto("https://jobs.example.invalid/job/1");
    assert.equal((await findWayIn(page, applyWords))?.href, "https://jobs.example.invalid/job/1/apply");
    await page.goto("https://jobs.example.invalid/job/9");
    assert.equal(await findWayIn(page, applyWords), null);
  } finally {
    await browser.close();
  }
});

test("the first school's month and year go into the first education entry only", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    // Greenhouse's education block (start-month--0, start-year--0), a second school, and a job's dates worded the same.
    const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m) => `<option>${m}</option>`).join("");
    const entry = (cls: string, prefix: string, n: number): string => `<div class="${cls}">
      <label for="${prefix}start-month--${n}">Start date month</label><select id="${prefix}start-month--${n}"><option value="">Select</option>${MONTHS}</select>
      <label for="${prefix}start-year--${n}">Start date year</label><input id="${prefix}start-year--${n}" type="number">
      <label for="${prefix}end-month--${n}">End date month</label><select id="${prefix}end-month--${n}"><option value="">Select</option>${MONTHS}</select>
      <label for="${prefix}end-year--${n}">End date year</label><input id="${prefix}end-year--${n}" type="number"></div>`;
    await page.setContent(`<form action="https://example.invalid/apply" method="post">
      ${entry("education--container", "", 0)}${entry("education--container", "", 1)}${entry("employment--container", "job-", 0)}</form>`);
    const answers = new Map([
      ...ANSWERS,
      ["education_start_month", { label: "First school on your resume: start month", value: "August" }],
      ["education_start_year", { label: "First school on your resume: start year", value: "2018" }],
      ["education_end_month", { label: "First school on your resume: end month", value: "May" }],
      ["education_end_year", { label: "First school on your resume: end (or expected) year", value: "2022" }],
    ]);
    // A remembered "start date year" from another form is never put into any entry.
    const remembered = new Map([["start date year", "1999"], ["end date year", "1999"]]);
    const report = await fillForm(page, await readFields(page), answers, remembered);
    const values = async (prefix: string, n: number): Promise<string[]> =>
      Promise.all(["start-month", "start-year", "end-month", "end-year"].map((part) => page.inputValue(`#${prefix}${part}--${n}`)));
    assert.deepEqual(await values("", 0), ["August", "2018", "May", "2022"]);
    assert.deepEqual(await values("", 1), ["", "", "", ""], "a second school took the first school's dates");
    assert.deepEqual(await values("job-", 0), ["", "", "", ""], "a job took the school's dates");
    assert.equal(report.filter((r) => r.action === "filled").length, 4);
  } finally {
    await browser.close();
  }
});

test("first fill replaces a site's geo-IP prefill in location and address while keeping other prefilled fields", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(`<form action="https://example.invalid/apply" method="post">
      <label for="fn">First name</label><input id="fn" value="Preset First">
      <label for="loc">Location</label><input id="loc" value="Cleveland, United States of America">
      <label for="addr">Address</label><input id="addr" value="999 GeoIP Ave">
    </form>`);
    const answers = new Map([
      ...ANSWERS,
      ["first_name", { label: "First name", value: "Test" }],
      ["home_address", { label: "Address", value: "100 Example Street" }],
    ]);
    await fillForm(page, await readFields(page), answers, new Map());
    assert.equal(await page.inputValue("#fn"), "Preset First", "non-geo prefill untouched");
    assert.equal(await page.inputValue("#loc"), "Austin, TX", "geo-IP location replaced");
    assert.equal(await page.inputValue("#addr"), "100 Example Street", "geo-IP address replaced");
    // No street address saved: a city the site guessed becomes the saved location, and an invented street is cleared.
    await page.setContent(`<form action="https://example.invalid/apply" method="post">
      <label for="city">Address</label><input id="city" value="Cleveland, United States of America">
      <label for="street">Address</label><input id="street" value="999 GeoIP Ave">
    </form>`);
    const guessed = await fillForm(page, await readFields(page), ANSWERS, new Map());
    assert.equal(await page.inputValue("#city"), "Austin, TX");
    assert.equal(guessed.find((r) => r.label === "Address" && r.answerKey === "location")?.note, "your saved location; the site had guessed a place");
    assert.equal(await page.inputValue("#street"), "");
    assert.match(guessed.find((r) => r.note.includes("cleared"))?.note ?? "", /cleared/);
  } finally {
    await browser.close();
  }
});

test("a phone box with maxlength=10 gets digits only instead of being truncated and wiped", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(`<form action="https://example.invalid/apply" method="post">
      <label for="p10">Phone</label><input id="p10" type="tel" maxlength="10">
      <label for="p6">Mobile phone</label><input id="p6" type="tel" maxlength="6">
    </form>`);
    const report = await fillForm(page, await readFields(page), ANSWERS, new Map());
    assert.equal(await page.inputValue("#p10"), "5555550100");
    assert.equal(report.find((r) => r.label === "Phone")?.action, "filled");
    // A box too short even for 10 digits is still caught and emptied so a broken number is never submitted.
    assert.equal(await page.inputValue("#p6"), "");
    assert.equal(report.find((r) => r.label === "Mobile phone")?.action, "needs_you");
  } finally {
    await browser.close();
  }
});

test("bare saved links get https:// in url inputs so browser validation passes at submit, while plain text inputs stay as saved", { skip: NO_BROWSER }, async () => {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    await page.setContent(`<form action="https://example.invalid/apply" method="post">
      <label for="li">LinkedIn Profile</label><input id="li" type="url" required>
      <label for="web">Website</label><input id="web" type="url">
      <label for="gh">GitHub</label><input id="gh" type="url">
      <label for="txt">Portfolio</label><input id="txt" type="text">
    </form>`);
    const answers = new Map([
      ["linkedin", { label: "linkedin", value: "linkedin.com/in/example-invalid" }],
      ["website", { label: "website", value: "example.invalid" }],
      ["github", { label: "github", value: "https://github.com/example-invalid" }],
    ]);
    const report = await fillForm(page, await readFields(page), answers, new Map());
    assert.equal(await page.inputValue("#li"), "https://linkedin.com/in/example-invalid");
    assert.equal(await page.inputValue("#web"), "https://example.invalid");
    assert.equal(await page.inputValue("#gh"), "https://github.com/example-invalid");
    assert.equal(await page.inputValue("#txt"), "example.invalid");
    const valid = await page.evaluate(() => ({
      li: (document.getElementById("li") as HTMLInputElement).checkValidity(),
      web: (document.getElementById("web") as HTMLInputElement).checkValidity(),
      gh: (document.getElementById("gh") as HTMLInputElement).checkValidity(),
    }));
    assert.deepEqual(valid, { li: true, web: true, gh: true });
    assert.equal(report.filter((r) => r.action === "filled").length, 4);
  } finally {
    await browser.close();
  }
});
