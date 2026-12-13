import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseOption, chooseOwnOption, isPersonCheck, isPrivateQuestion, jobInUS, KEPT_EMPTY, keptEmpty, PERSON_CHECK_LEFT, planField, resumeField, tickLists, type FormField } from "./match.ts";

const field = (label: string, kind = "text", options: string[] = []): FormField => ({ index: 0, label, kind, required: false, options });
/** A job in the US: a work-authorization question that names no place is then about the US. */
const US_JOB = { inUS: true };
const key = (label: string, kind?: string): string | null => {
  const plan = planField(field(label, kind), US_JOB);
  return plan.action === "fill" ? plan.answerKey : null;
};

test("ordinary contact fields map to the right saved answer", () => {
  assert.equal(key("First Name *"), "first_name");
  assert.equal(key("Last name"), "last_name");
  assert.equal(key("Full name"), "full_name");
  assert.equal(key("Name"), "full_name");
  assert.equal(key("Email address", "email"), "email");
  assert.equal(key("Phone number", "tel"), "phone");
  assert.equal(key("LinkedIn Profile URL"), "linkedin");
  assert.equal(key("GitHub"), "github");
  assert.equal(key("Portfolio or website"), "website");
  assert.equal(key("Current location"), "location");
});

test("the two plain eligibility questions use the user's own answers; any other wording is left", () => {
  assert.equal(key("Are you legally authorized to work in the United States?", "radio"), "authorized_to_work");
  assert.equal(key("Will you now or in the future require visa sponsorship?", "select"), "requires_sponsorship");
  assert.equal(key("Do you require visa sponsorship?", "combobox"), "requires_sponsorship");
  for (const [label, kind] of [
    ["Are you authorized to work in the US without sponsorship?", "radio"],
    ["Can you work in the US without needing sponsorship?", "radio"],
    ["What is your current visa status?", "text"],
    ["Work authorization", "text"],
    ["Are you a US citizen?", "radio"],
  ] as const) {
    const plan = planField(field(label, kind));
    assert.equal(plan.action, "leave", label);
    assert.match(plan.action === "leave" ? plan.reason : "", /work-authorization/);
  }
});

test("gender and veteran status use the user's own answers; other personal questions are left", () => {
  assert.equal(key("Gender", "select"), "gender");
  assert.equal(key("Are you a protected veteran?", "select"), "veteran");
  assert.equal(key("Are you Hispanic/Latino?", "select"), "hispanic_latino");
  assert.equal(key("Race", "select"), "race");
  assert.equal(key("Race/Ethnicity", "combobox"), "race");
  assert.equal(key("Disability status", "select"), "disability");
  // Still nobody's to guess: pay, age, orientation.
  assert.equal(planField(field("What are your salary expectations?", "text")).action, "leave");
  assert.equal(planField(field("Sexual orientation", "select")).action, "leave");
});

test("a choice is taken for the user's own answer only when exactly one says the same", () => {
  assert.equal(chooseOwnOption("authorized_to_work", ["Yes, I am authorized", "No"], "Yes", "Are you authorized to work in the United States?"), "Yes, I am authorized");
  assert.equal(chooseOwnOption("requires_sponsorship", ["Yes", "No"], "yes"), "Yes");
  assert.equal(chooseOwnOption("requires_sponsorship", ["Yes, now", "Yes, in the future", "No"], "Yes"), null);
  assert.equal(chooseOwnOption("veteran", ["I am a protected veteran", "I am not a protected veteran", "I don't wish to answer"], "No"), "I am not a protected veteran");
  assert.equal(chooseOwnOption("gender", ["Man", "Woman", "Decline to self-identify"], "Male"), "Man");
  assert.equal(chooseOwnOption("gender", ["Male", "Female"], ""), null);
});

test("files, tick boxes and personal questions are left for the person", () => {
  for (const [label, kind] of [
    ["Resume/CV", "file"],
    ["Cover letter", "file"],
    ["Sexual orientation", "select"],
    ["What are your salary expectations?", "text"],
    ["I agree to the privacy policy", "checkbox"],
    ["Why do you want to work here?", "textarea"],
    ["", "text"],
  ] as const) {
    assert.equal(planField(field(label, kind)).action, "leave", label);
  }
});

test("an option is chosen only on an exact match", () => {
  assert.equal(chooseOption(["Yes", "No"], "yes"), "Yes");
  assert.equal(chooseOption(["Yes", "No"], "No."), "No");
  assert.equal(chooseOption(["Yes, I am authorized", "No"], "Yes"), null);
  assert.equal(chooseOption(["Yes", "No"], ""), null);
});

test("the resume goes in the job system's resume field, never the autofill helper or the cover letter", () => {
  const file = (label: string, name: string, index: number): FormField => ({ index, label, kind: "file", required: false, options: [], name });
  assert.equal(resumeField([file("Resume", "", 0), file("Resume", "_systemfield_resume", 1)])?.index, 1);
  assert.equal(resumeField([file("Attach", "resume", 0), file("Attach", "cover_letter", 1)])?.index, 0);
  assert.equal(resumeField([file("Resume/CV", "resume-upload-input", 0)])?.index, 0);
  assert.equal(resumeField([file("Resume/CV", "upload1", 0), file("Cover letter", "upload2", 1)])?.index, 0);
  // Two unnamed candidates: do not guess.
  assert.equal(resumeField([file("Resume", "a", 0), file("CV", "b", 1)]), null);
  assert.equal(resumeField([file("Portfolio", "work", 0)]), null);
});

test("race, Hispanic or Latino and disability are picked only when one choice says the same", () => {
  const races = ["American Indian or Alaska Native", "Asian", "Black or African American", "Hispanic or Latino", "White", "Two or More Races", "Decline to self-identify"];
  assert.equal(chooseOwnOption("race", races, "Black or African American"), "Black or African American");
  assert.equal(chooseOwnOption("race", races, "Black"), "Black or African American");
  assert.equal(chooseOwnOption("race", ["Asian", "White"], "Black or African American"), null);
  assert.equal(chooseOwnOption("hispanic_latino", ["Yes", "No", "Decline to self-identify"], "No"), "No");
  assert.equal(chooseOwnOption("hispanic_latino", ["Hispanic or Latino", "Not Hispanic or Latino"], "No"), "Not Hispanic or Latino");
  assert.equal(chooseOwnOption("disability", ["Yes, I have a disability", "No, I do not have a disability", "I do not want to answer"], "No"), "No, I do not have a disability");
  assert.equal(chooseOwnOption("disability", ["Yes, I have a disability", "No, I do not have a disability", "I do not want to answer"], "Prefer not to say"), "I do not want to answer");
});

test("the user's own finished answer to an open question may be kept and typed in again", () => {
  const plan = planField({ index: 0, label: "Why Anthropic?", kind: "textarea", required: true, options: [] });
  assert.equal(plan.action, "leave");
  assert.equal(plan.action === "leave" && plan.own, true);
  assert.equal(plan.action === "leave" && plan.ask, undefined);
});

test("a search box choice is picked only when one choice says the same as the answer", async () => {
  const { searchChoice } = await import("./forms.ts");
  assert.equal(searchChoice(["United States +1", "United States Minor Outlying Islands +1", "United Kingdom +44"], "United States"), 0);
  assert.equal(searchChoice(["Canada", "United States"], "united states"), 1);
  assert.equal(searchChoice(["New York, NY", "New York Mills, MN"], "New York"), -1);
  assert.equal(searchChoice(["Yes, I agree", "No"], "Maybe"), -1);
  assert.equal(searchChoice(["United States"], ""), -1);
});

test("country searches and selections use the same names in both directions", async () => {
  const { searchTextsFor } = await import("./match.ts");
  const { chooserFor } = await import("./fill.ts");
  const choose = chooserFor("country");
  for (const names of [
    ["United States", "US", "USA", "U.S."],
    ["United Kingdom", "UK"],
    ["United Arab Emirates", "UAE"],
    ["Netherlands", "The Netherlands"],
  ]) {
    for (const saved of names) {
      const searches = searchTextsFor("country", saved);
      assert.equal(searches[0], saved);
      for (const label of names) {
        assert.ok(searches.includes(label), saved + " should search for " + label);
        assert.equal(choose(["Australia", label, "Other"], saved), 1);
      }
    }
  }
  assert.equal(choose(["United States +1", "Canada +1"], "U.S."), 0);
  assert.equal(choose(["United States Minor Outlying Islands", "Other"], "United States"), -1);
  assert.equal(choose(["US", "USA"], "United States"), -1);
  assert.equal(choose(["UK", "Other"], "Canada"), -1);
  assert.equal(choose(["Other"], "Other"), -1);
  assert.equal(chooserFor("school")(["US"], "United States"), -1);
});

test("a real application form is told apart from a newsletter box", async () => {
  const { looksLikeApplication, applyWords } = await import("./match.ts");
  const f = (label: string, kind = "text") => ({ index: 0, label, kind, required: false, options: [] });
  assert.equal(looksLikeApplication([f("Get industry insights and updates from Stripe", "checkbox"), f("Enter your company website")]), false);
  assert.equal(looksLikeApplication([f("Search jobs")]), false);
  assert.equal(looksLikeApplication([f("First Name"), f("Last Name"), f("Email"), f("Resume/CV", "file")]), true);
  assert.equal(looksLikeApplication([f("Full name"), f("Email address")]), true);
  assert.equal(looksLikeApplication([f("Company name"), f("Work email")]), false);
  assert.ok(applyWords("Apply for this role") > applyWords("Apply"));
  assert.ok(applyWords("Apply now") > 0);
  assert.ok(applyWords("Apply for This Job") > 0);
  assert.equal(applyWords("Submit application"), 0);
  assert.equal(applyWords("Apply with LinkedIn"), 0);
  assert.equal(applyWords("Apply with Seek"), 0);
  assert.equal(applyWords("See all jobs"), 0);
  assert.equal(applyWords("Apply filters"), 0);
  assert.ok(applyWords("Solliciteren") > 0);
  assert.equal(applyWords("Solliciteren met Indeed"), 0);
  assert.ok(applyWords("Postuler") > 0);
  assert.ok(applyWords("Bewerben") > 0);
  assert.ok(applyWords("Auf diese Stelle bewerben") > 0);
  assert.equal(applyWords("Mit WhatsApp bewerben"), 0);
  assert.ok(applyWords("Send søknad!") > 0);
  assert.equal(applyWords("Drive for 725"), 0);
});

test("a saved detail is tried in a search-and-pick box, and a city is matched by its state", async () => {
  const { placeChoice, searchTextsFor } = await import("./match.ts");
  const plan = planField(field("Location (City)", "combobox"));
  assert.equal(plan.action === "fill" && plan.answerKey, "location");
  assert.equal(planField(field("Who is your current or previous employer?", "text")).action, "fill");
  assert.equal(planField(field("Please select the country where you currently reside.", "combobox")).action, "fill");
  assert.deepEqual(searchTextsFor("location", "Syracuse, NY"), ["Syracuse, NY", "Syracuse"]);
  assert.equal(placeChoice(["Syracuse, Sicily, Italy", "Syracuse, New York, United States", "Syracuse, Utah, United States"], "Syracuse, NY"), 1);
  assert.equal(placeChoice(["Syracuse, Sicily, Italy", "Syracuse, Utah, United States"], "Syracuse, NY"), -1);
});

test("the standing answer to 'have you worked here before' fits each company's wording", async () => {
  const { chooseOwnOption } = await import("./match.ts");
  for (const label of ["Have you previously been employed at Affirm for any length of time?", "Are you currently a Twitch employee?", "Have you ever been employed by Stripe or a Stripe affiliate?", "Are you a current employee with Amazon or any Amazon subsidiary (outside of Twitch)?", "Have you previously been employed by Amazon or any Amazon subsidiary?"]) {
    const plan = planField(field(label, "combobox"));
    assert.equal(plan.action === "fill" && plan.answerKey, "employed_before", label);
  }
  assert.equal(planField(field("Have you previously applied to Amazon or any Amazon subsidiary?", "combobox")).action, "leave");
  assert.equal(chooseOwnOption("employed_before", ["I have not previously been employed at Affirm", "I have been employed at Affirm as a full-time employee", "I have been employed at Affirm as an intern"], "No"), "I have not previously been employed at Affirm");
  assert.equal(chooseOwnOption("employed_before", ["Yes", "No"], "No"), "No");
});

test("'legally eligible to begin employment' is the plain authorization question", () => {
  const plan = planField(field("If offered employment by Amazon, would you be legally eligible to begin employment immediately?", "combobox"), US_JOB);
  assert.equal(plan.action === "fill" && plan.answerKey, "authorized_to_work");
});

test("plain citizenship questions use the user's own saved words", () => {
  for (const [label, key] of [
    ["In which country/region do you have citizenship?", "citizenship"],
    ["For the sole purpose of determining export licensing requirements, please provide your country of citizenship or legal permanent residence, whichever is most recent.", "citizenship"],
    ["Since obtaining your most recent citizenship, did you afterwards become a permanent resident in any other country/region?", "resident_elsewhere"],
  ] as const) {
    const plan = planField(field(label, "combobox"));
    assert.equal(plan.action === "fill" && plan.answerKey, key, label);
    assert.equal(plan.action === "fill" && plan.sensitive, true);
  }
});

test("the sponsorship question is still plain after a sentence about work authorization", () => {
  const plan = planField(field("Zip may agree to sponsor individuals to obtain work authorization (such as H-1B, TN or O-1 visa status). Will you now or in the future require sponsorship to work in the United States?", "yesno"));
  assert.equal(plan.action === "fill" && plan.answerKey, "requires_sponsorship");
  assert.equal(planField(field("Are you authorized to work in the US without sponsorship?", "select")).action, "leave");
});

test("a list with no such city falls back to the user's state, and Other fits Other (please specify)", async () => {
  const { placeChoice } = await import("./match.ts");
  assert.equal(placeChoice(["New York, United States", "Syracuse, Italy", "Nyandarua, Kenya"], "Syracuse, NY"), 0);
  assert.equal(placeChoice(["Syracuse, Italy", "Cork, Ireland"], "Syracuse, NY"), -1);
  assert.equal(chooseOption(["I'm a user", "LinkedIn", "Other (please specify)"], "Other"), "Other (please specify)");
  assert.equal(chooseOption(["Yes and I am local", "Yes but I would need to relocate"], "Yes"), null);
});

test("a list of kinds of work status takes only the choice naming the status the user chose", () => {
  const list = ["I am a U.S. citizen or permanent resident (Green Card holder)", "I am authorized to work in the U.S. under CPT (Curricular Practical Training) for the duration of my academic program", "I currently hold OPT and will require H-1B sponsorship in the future", "I currently hold STEM OPT and will require H-1B sponsorship in the future", "I am not currently authorized to work in the U.S."];
  const saved = "I am a U.S. citizen or permanent resident (Green Card holder)";
  assert.equal(chooseOwnOption("work_status", list, saved), list[0]);
  assert.equal(chooseOwnOption("work_status", list, "I am on CPT"), list[1]);
  assert.equal(chooseOwnOption("work_status", list, "I currently hold OPT"), list[2]);
  assert.equal(chooseOwnOption("work_status", list, "I currently hold STEM OPT"), list[3]);
  assert.equal(chooseOwnOption("work_status", ["Yes", "No"], saved), null);
  assert.equal(chooseOwnOption("work_status", list, "something else"), null);
});

test("a question about someone else's name is never filled with the user's own", () => {
  const ask = (label: string) => planField({ index: 0, label, kind: "text", required: false, options: [] });
  assert.notEqual((ask("If you were referred by someone, please put their full name here.") as { answerKey?: string }).answerKey, "full_name");
  assert.notEqual((ask("Referrer name") as { answerKey?: string }).answerKey, "full_name");
  assert.equal((ask("Full name") as { answerKey?: string }).answerKey, "full_name");
});

test("a list known only by its choices is planned as private: never a standing or remembered answer", () => {
  for (const [label, options] of [
    ["Which best describes you?", ["Caucasian", "Middle Eastern", "Indigenous", "Multiracial"]],
    ["Which of these describe you", ["White", "Asian", "Black or African American"]],
    ["Select one", ["Male", "Female", "Non-binary"]],
  ] as const) {
    const plan = planField({ index: 0, label, kind: "select", required: false, options: [...options] });
    assert.equal(plan.action, "leave", label);
    assert.match((plan as { reason: string }).reason, /personal question/, label);
    assert.equal((plan as { ask?: true }).ask, undefined, label);
  }
  // An ordinary list is still one to answer once and have remembered.
  const plain = planField({ index: 0, label: "Which best describes you?", kind: "select", required: false, options: ["Student", "Professional"] });
  assert.equal((plain as { ask?: true }).ask, true);
});

test("a question listing countries the user may work in is picked from their own saved list, never typed", () => {
  const ask = (kind: string) => planField({ index: 0, label: "In what countries are you legally authorized to work in?", kind, required: true, options: [] }) as { action: string; answerKey?: string; sensitive?: true };
  assert.equal(ask("combobox").action, "fill");
  assert.equal(ask("combobox").answerKey, "authorized_countries");
  assert.equal(ask("combobox").sensitive, true);
  // In a box that takes typing, it is the user's to write.
  assert.equal(ask("text").action, "leave");
});

/** Private questions copied from live forms, each of which has a saved answer the filler may pick from a list. */
const PRIVATE_QUESTIONS: readonly (readonly [label: string, key: string])[] = [
  ["What are your preferred gender pronouns? (She/Her/Hers; He/Him/His; They/Them/Theirs, etc.)", "pronouns"],
  ["Pronouns", "pronouns"],
  ["Gender", "gender"],
  ["What is your gender?", "gender"],
  ["Are you a protected veteran?", "veteran"],
  ["Veteran Status:", "veteran"],
  ["Race/Ethnicity", "race"],
  ["Are you Hispanic/Latino?", "hispanic_latino"],
  ["Disability status", "disability"],
  ["Are you legally authorized to work in the United States?", "authorized_to_work"],
  ["Will you now or in the future require visa sponsorship?", "requires_sponsorship"],
  ["Country of citizenship", "citizenship"],
  ["In what countries are you legally authorized to work?", "authorized_countries"],
  ["Since obtaining your most recent citizenship, did you afterwards become a permanent resident in any other country/region?", "resident_elsewhere"],
];
/** Every kind of field that takes typing, as the field reader names them. */
const TYPED_KINDS = ["text", "textarea", "email", "tel", "url", "number", "date", "prefilled", "password"];

test("no private answer is ever planned for a box that takes typing, whatever it asks", () => {
  for (const [label, wanted] of PRIVATE_QUESTIONS) {
    for (const kind of TYPED_KINDS) {
      const plan = planField(field(label, kind));
      assert.equal(plan.action, "leave", `${label} (${kind})`);
      // The form browser keeps the value of such a field out of what a model sees by these words.
      assert.match(plan.action === "leave" ? plan.reason : "", /work-authorization|personal question/, `${label} (${kind})`);
      assert.equal(plan.action === "leave" && !!(plan.ask || plan.own), false, `${label} (${kind}) must not be remembered`);
    }
    // The same question with a list of choices uses the user's own saved answer.
    for (const kind of ["select", "radio", "yesno", "combobox"]) {
      const plan = planField(field(label, kind), US_JOB);
      assert.equal(plan.action === "fill" && plan.answerKey, wanted, `${label} (${kind})`);
      assert.equal(plan.action === "fill" && plan.sensitive, true, `${label} (${kind})`);
    }
    assert.equal(isPrivateQuestion(label), true, label);
  }
});

test("pronouns are read before gender, and a pronouns box never gets the gender answer", () => {
  assert.equal(key("What are your preferred gender pronouns? (She/Her/Hers; He/Him/His; They/Them/Theirs, etc.)", "select"), "pronouns");
  assert.equal(key("Gender pronouns", "combobox"), "pronouns");
  assert.equal(key("What are your preferred gender pronouns?", "text"), null);
});

test("a former employee's ID, how to say a name, and a long question naming GitHub are not standing answers", () => {
  assert.equal(key("If you currently work, or have previously worked, at Northwind or a company acquired by Northwind, please provide your Employee ID (EID).", "text"), null);
  assert.equal(key("Have you previously worked at Northwind?", "text"), null);
  assert.equal(key("Have you previously worked at Northwind?", "select"), "employed_before");
  assert.equal(key("Name Pronunciation"), null);
  assert.equal(key("Phonetic spelling of your name"), null);
  // How to say a name is not a personal question like pronouns: once answered, it may be remembered and typed again.
  const pronounce = planField(field("Name Pronunciation | How do you pronounce your name?"));
  assert.equal(pronounce.action === "leave" && pronounce.ask, true);
  assert.equal(isPrivateQuestion("Name Pronunciation | How do you pronounce your name?"), false);
  assert.equal(key("Share 2–3 of your open-source contributions with links (GitHub PRs, issues, or projects you maintain), and a quick note on your role.", "textarea"), null);
  assert.equal(key("GitHub profile URL"), "github");
  assert.equal(key("Please share a link to your GitHub profile so we can see your work", "text"), "github");
});

test("a question naming mobile apps is not the phone box", () => {
  // Seen on a live Ashby form: a phone number must never be typed into this box.
  assert.equal(key("Have you contributed to a mobile app(s) and/or several features that reached at least 100,000 users?", "text"), null);
  assert.equal(key("Do you have a minimum of 2 years of mobile engineering experience, not including internships?", "yesno"), null);
  assert.equal(key("Mobile phone", "tel"), "phone");
  assert.equal(key("Mobile", "tel"), "phone");
  assert.equal(key("Cell"), "phone");
  assert.equal(key("Phone number (we will only call you about this application)"), "phone");
});

test("a phone box already set to the user's country takes the number as saved; one set elsewhere gets the code", async () => {
  const { phoneSetTo } = await import("./forms.ts");
  const us = ["united states", "united states of america", "usa", "us"];
  assert.equal(phoneSetTo("Select country. Currently United States +1", "+1", us), true);
  assert.equal(phoneSetTo("United States: +1", "+1", us), true);
  assert.equal(phoneSetTo("+31", "+1", us), false);
  assert.equal(phoneSetTo("Select country calling code: Netherlands", "+1", us), false);
  assert.equal(phoneSetTo("+12", "+1", us), false);
  assert.equal(phoneSetTo("United States Minor Outlying Islands", "+1", us), false);
  assert.equal(phoneSetTo("a country list", "+1", us), false);
});

test("a phone's country code comes from the user's saved country, or a place in a US state", async () => {
  const { ownDiallingCode } = await import("./match.ts");
  assert.equal(ownDiallingCode("United States"), "+1");
  assert.equal(ownDiallingCode("Kenya"), "+254");
  assert.equal(ownDiallingCode("", "Austin, TX"), "+1");
  assert.equal(ownDiallingCode("", "Austin, Texas, United States"), "+1");
  assert.equal(ownDiallingCode("", "Austin"), null);
  assert.equal(ownDiallingCode("", ""), null);
  // A saved country Tukole has no code for is not overruled by the place.
  assert.equal(ownDiallingCode("Atlantis", "Austin, TX"), null);
});

test("the user's saved country is matched only to the choice naming that country alone", () => {
  const list = ["I am legally authorized to work in the US.", "I am legally authorized to work in Canada.", "I am legally authorized to work in both the US and Canada.", "No, I am not legally authorized to work in either the US or Canada."];
  assert.equal(chooseOwnOption("authorized_countries", list, "United States"), list[0]);
  assert.equal(chooseOwnOption("authorized_countries", list, "Kenya"), null);
});

test("every private question is the user's alone: never remembered, never a standing answer, kept from a model", async () => {
  const { isOpenQuestion } = await import("./match.ts");
  // The first three are seen on live forms (Greenhouse, Recruitee). None may be answered once and remembered,
  // typed or picked again, or read back to a model.
  for (const label of [
    "What is your military status?",
    "Do you identify as part of the LGBTQ+ community?",
    "If you selected valid work permit, please specify which type",
    "Are you a U.S. permanent resident?",
    "Do you have any immigration restrictions?",
    "Do you identify as transgender?",
    "Sex",
    "Nationality",
    "Do you currently hold an H-1B?",
    "Are you on OPT or CPT?",
    "Do you have a green card?",
    "Do you hold permanent residence in the United States?",
    "Are you a U.S. person as defined by ITAR/EAR?",
    "This role is subject to export control regulations. Please confirm your status.",
    "How old are you?",
    "Marital status",
    "Religion",
    "Why are you applying? Please also describe your visa situation.",
  ]) {
    for (const kind of ["text", "textarea", "select", "radio", "combobox", "yesno"]) {
      const plan = planField(field(label, kind, kind === "select" || kind === "radio" ? ["Yes", "No"] : []));
      assert.equal(plan.action, "leave", `${label} (${kind})`);
      assert.match(plan.action === "leave" ? plan.reason : "", /work-authorization|personal question/, `${label} (${kind})`);
      assert.equal(plan.action === "leave" && !!(plan.ask || plan.own), false, `${label} (${kind}) must not be remembered`);
    }
    assert.equal(isPrivateQuestion(label), true, label);
    assert.equal(isOpenQuestion({ label, kind: "textarea" }), false, label);
  }
  // A list whose choices name a private matter is private, whatever its label reads (an unlabelled EEO group).
  const unlabelled = planField(field("Please select", "radio", ["I am a protected veteran", "I am not a protected veteran", "I don't wish to answer"]));
  assert.equal(unlabelled.action === "fill" ? unlabelled.sensitive : unlabelled.action === "leave" && /work-authorization|personal question/.test(unlabelled.reason), true);
  const byOptions = planField(field("How did you hear about us?", "select", ["Company website", "Veterans job fair"]));
  assert.equal(byOptions.action === "leave" && !byOptions.ask, true);
  // Ordinary words that only look alike are not private.
  for (const label of ["Would you like to opt in to text messages about your application?", "Experience with CPT coding?", "Name Pronunciation", "Essex office or remote?", "Years of experience with mobile apps"]) {
    assert.equal(isPrivateQuestion(label), false, label);
  }
});

test("a disability accommodation question and sponsorship for another country are not the saved answers", () => {
  // The saved disability answer is about the user's status, not what the interview needs.
  const accommodation = planField(field("Will you require any reasonable accommodations during the interview process due to a disability?", "select", ["Yes", "No"]));
  assert.equal(accommodation.action, "leave");
  assert.match(accommodation.action === "leave" ? accommodation.reason : "", /personal question/);
  // The saved sponsorship answer is about the US.
  for (const label of ["Will you require sponsorship now or in the future to work in a country other than the US?", "Will you need visa sponsorship to work outside your home country?"]) {
    const plan = planField(field(label, "select", ["Yes", "No"]));
    assert.equal(plan.action, "leave", label);
    assert.match(plan.action === "leave" ? plan.reason : "", /work-authorization/, label);
  }
  // The plain questions still use the saved answers.
  assert.equal(key("Disability status", "select"), "disability");
  assert.equal(key("Will you now or in the future require visa sponsorship?", "select"), "requires_sponsorship");
});

test("a saved work-authorization answer is used only for the US", () => {
  const plain = field("Will you now or in the future require visa sponsorship?", "select", ["Yes", "No"]);
  // No place named: about the job's country, so used only when the job is in the US.
  assert.equal(planField(plain, US_JOB).action, "fill");
  assert.equal(planField(plain, { inUS: false }).action, "leave");
  assert.equal(planField(plain).action, "leave");
  for (const label of [
    "Are you legally authorized to work in South Africa?",
    "Will you now or in the future require sponsorship to work in South Korea?",
    "Are you legally authorized to work in this country?",
    "Are you authorized to work in the Philippines?",
  ]) assert.equal(planField(field(label, "select", ["Yes", "No"]), label.includes("this country") ? {} : US_JOB).action, "leave", label);
  assert.equal(key("Are you legally authorized to work in the United States?", "select"), "authorized_to_work");
});

test("the same private questions in other words are still private", () => {
  for (const label of [
    "Do you have authorization to work in the United States?",
    "Are you legally able to work in the United States?",
    "Are you allowed to work in the US?",
    "Are you eligible for employment in the United States?",
    "Have you ever served in the U.S. Armed Forces?",
  ]) assert.equal(isPrivateQuestion(label), true, label);
});

test("a choice that claims citizenship or a visa is never taken for a plain yes or no", () => {
  assert.equal(chooseOwnOption("authorized_to_work", ["Yes, I am a U.S. citizen or permanent resident", "No"], "Yes"), null);
  assert.equal(chooseOwnOption("requires_sponsorship", ["No, I am a U.S. citizen or green card holder", "Yes"], "No"), null);
  assert.equal(chooseOwnOption("requires_sponsorship", ["Yes", "No"], "No"), "No");
});

test("a robot check is never planned, whatever its box", () => {
  for (const label of ["I'm not a robot", "Type the characters you see in the picture", "What is 3 + 4?", "Are you human?"]) {
    for (const kind of ["checkbox", "text"]) assert.equal(planField(field(label, kind), US_JOB).action, "leave", `${label} (${kind})`);
  }
  // "Human resources" is not a check that a person is there.
  const hr = planField(field("Human resources contact email", "text"), US_JOB);
  assert.notEqual(hr.action === "leave" ? hr.reason : null, PERSON_CHECK_LEFT);
});

test("a state code that is also a country's code says the US only with a sign of it", () => {
  for (const place of ["Bengaluru, KA, IN", "Berlin, BE, DE", "Toronto, CA", "Tel Aviv, IL", "Toronto, ON", "London, UK"]) assert.equal(jobInUS(place), false, place);
  for (const place of ["Austin, TX", "New York, NY", "Seattle, WA", "Portland, OR", "Austin, TX, US", "Chicago, IL, United States", "San Francisco, California"]) assert.equal(jobInUS(place), true, place);
  // "San Francisco, CA" alone could be Canada's code, and five digits are no ZIP code in "10115 Berlin, DE".
  for (const place of ["San Francisco, CA", "San Francisco, CA 94105", "10115 Berlin, DE", "Casablanca 20000, MA"]) assert.equal(jobInUS(place), false, place);
});

test("a longer Yes or No choice is taken only when it is the only one and repeats the question", () => {
  const q = "Are you legally authorized to work in the United States?";
  assert.equal(chooseOwnOption("authorized_to_work", ["Yes, I am authorized to work in the United States", "No"], "Yes", q), "Yes, I am authorized to work in the United States");
  for (const options of [
    ["Yes, I am authorized to work in the U.S. for any employer", "Yes, but I will require sponsorship now or in the future", "No"],
    ["Yes - citizen", "Yes - permanent resident", "Yes - other", "No"],
    ["Yes, without restrictions", "No"],
    ["Yes, I hold an Employment Authorization Document", "No"],
  ]) assert.equal(chooseOwnOption("authorized_to_work", options, "Yes", q), null, options.join(" | "));
  assert.equal(chooseOwnOption("requires_sponsorship", ["Yes", "No, I am a U.S. citizen or permanent resident", "No, I have permanent work authorization"], "No", "Will you require sponsorship?"), null);
  // Without the question, only a plain Yes or No is taken.
  assert.equal(chooseOwnOption("authorized_to_work", ["Yes, I am authorized to work in the United States", "No"], "Yes"), null);
});

test("a work-authorization question about another office names a place", () => {
  assert.equal(planField(field("Are you authorized to work at our Toronto office?", "select", ["Yes", "No"]), US_JOB).action, "leave");
});

test("a check that a person is there is known in plain words, and a question about robots or human work is not one", () => {
  for (const label of ["Please verify that you are a real person", "Verify you're not automated", "I am a real person", "3 + 4 = ?", "What is the sum of 2 and 5?", "Enter the security code shown", "Prove you are a person", "Bot protection: write the third letter of “career”", "Are you human?", "Not a robot"]) {
    assert.equal(isPersonCheck({ label }), true, label);
  }
  for (const label of ["Describe your experience with robots", "Robot Framework experience?", "Human-centered design experience?", "Are you a human resources professional?", "Human factors experience (years)", "Have you worked with trading bots?", "Favorite robot?", "I am a person with a disability", "5+ years of Python"]) {
    assert.equal(isPersonCheck({ label }), false, label);
  }
});

test("a robot check's words count wherever they stand in the label", () => {
  for (const label of [
    "Security code", "Security Code *", "Verify security code", "Confirm the security code", "Required security question", "Step 3: Security check", "Security code verification",
    "Please complete the security check to access the form", "Security question: What is the capital of France?", "Enter the security code we sent to your email",
    "Anti-spam", "Required anti-spam field", "This question is for anti-spam purposes", "Please pass the bot check first", "What colour is the sky? (anti-spam)", "Spam protection question",
    "3 + 4", "3+4", "What is 3 + 4?", "Please add 3+4", "Math question: 3+4", "Add 3+4 and enter the result", "Enter 3+4 below", "3 + 4 is:", "Type the total of 2+2 in this box",
    "10 + 2 = ?", "10 + 2", "10+2", "Add 10+2", "Enter 10+2 below", "1+2+3", "3+4 days is how many?",
    "Are you human?", "Are you a real person?", "Are you a human or a robot?", "Are you a real person or a script?", "Are you a human visitor?", "Are you a human? If so, type yes.",
    "Can you read the security code?", "Have you entered the security code?", "Type the first word of this sentence", "Type the text you see",
    "Security check-in code", "Experience with our bot check", "Anti spam: what color is grass?",
  ]) assert.equal(isPersonCheck({ label }), true, label);
});

test("an ordinary question that carries a robot check's words is no robot check when the whole label is a known one", () => {
  for (const label of [
    // Vetting the applicant agrees to or has been through, and their own work on such systems.
    "Are you willing to undergo a background and security check?", "Have you passed a security check in the last five years?", "Background and security check consent",
    "I consent to a background and security check", "Have you passed a background security check?", "Do you consent to a security check?",
    "Experience with security code review?", "Security code review experience (years)", "Describe your experience with anti-spam systems", "Anti-spam systems experience (years)",
    "Experience with anti-spam", "Years of experience in bot protection", "Have you built anti-spam systems?", "Have you built bot protection or fraud systems?",
    // A school level, a pattern of work, years written as a sum.
    "Percentage in 10+2", "Year of passing 10+2", "10+2 percentage", "10+2 board", "Education: 10+2+3", "Percentage in 10 + 2", "Marks in 10+2 (%)", "10+2 board name", "Percentage in 10+2 (or equivalent)",
    "Can you work a 4+4 shift pattern?", "Shift: 2+2+3", "Rotation 14+14 (offshore)", "Shift pattern (4+4 or 5+2)", "Which rotation do you prefer, 14+14 or 21+21?", "Work schedule: 5+2", "Can you work a 14+14 rotation offshore?",
    "Total experience 5+3 years", "Notice period: 1+1 months", "Are you enrolled in a 3+2 program?",
    // A kind of person.
    "Are you a people manager?", "Are you a person with a disability?", "Are you a people person?", "* Are you a people leader? (optional)",
  ]) assert.equal(isPersonCheck({ label }), false, label);
  // Such a question is planned like any other, so it can be answered.
  const plan = planField(field("Are you willing to undergo a background and security check?", "select", ["Yes", "No"]), US_JOB);
  assert.notEqual(plan.action === "leave" ? plan.reason : null, PERSON_CHECK_LEFT);
});

test("anything more in the label than a known ordinary question leaves it a robot check", () => {
  for (const label of [
    // A word, a number or an ending after it.
    "Are you a person with a disability? Type yes", "Percentage in 10+2 (to stop spam)", "Shift pattern 2+2+3 totals", "Rotation 2+2 = ?", "Rotation 14+14: what is it?",
    "Can you work a 4+4 shift pattern, type yes", "Rotation 14+14 and enter it below", "Bot protection experience: input 7", "Experience with anti-spam: type 5",
    "Have you passed a security check? Tick to confirm", "Experience with anti-spam (spam check)", "Total experience 5+3 years is?", "10+2 board (answer)",
    // Words before it.
    "Type yes: are you a person with a disability?", "So, are you a person with a disability?", "Spam check: have you passed a background security check?", "Answer: shift 2+2+3",
    "Quick test: rotation 14+14", "School maths: 10+2 percentage", "Input 7. Experience with anti-spam",
    // The check on this page, not vetting or the applicant's work.
    "Have you passed the security check?", "Are you willing to complete the security check?", "Bot check experience", "Experience with security code", "Have you used the security code?",
    // Another kind of person, and a sum with no word that says what it counts.
    "Are you a person with a pulse?", "Are you a person who can count?", "Are you a person who enjoys ambiguity?", "Are you people or robots?", "Shift check: 1+1", "Years: 2 + 2",
    // An ordinary question that is not listed: left for the user, never guessed at.
    "Compensation: 150 + 30", "Describe a security question you resolved", "Team structure 1+1", "Experience: 5 + 3 years across two roles", "Bot protection vendors you have used",
  ]) assert.equal(isPersonCheck({ label }), true, label);
  // A field the page names a captcha is one whatever its label says.
  assert.equal(isPersonCheck({ label: "Percentage in 10+2", name: "captcha_answer" }), true);
});

test("a box the form asks everyone to leave empty is left empty, and is no robot check for the user to clear", () => {
  for (const label of [
    "Leave this field empty", "If you are human, leave this field blank", "Do not fill in this field", "Please leave this box blank (spam filter)", "Leave this field empty if you're human:",
    "Don’t fill this out if you’re human:", "This field should be left blank", "Do not check this box", "If you are a human seeing this field, please leave it empty.", "Anti-spam: leave this field empty",
  ]) {
    assert.equal(keptEmpty({ label }), true, label);
    assert.equal(isPersonCheck({ label }), false, label);
    for (const kind of ["text", "checkbox"]) assert.deepEqual(planField(field(label, kind), US_JOB), { action: "leave", reason: KEPT_EMPTY }, `${label} (${kind})`);
  }
  // A condition of the box's own makes it an ordinary question.
  for (const label of [
    "Middle name (leave this blank if none)", "If not applicable, leave this field blank", "Enter your middle name or leave this field blank", "Leave this field blank if you do not have a portfolio",
    "Salary expectations: you may leave this field blank", "Do not check this box if you want updates", "Why did you leave this role?",
  ]) assert.equal(keptEmpty({ label }), false, label);
  // It is never one of a list of boxes that may be ticked.
  const boxes = ["Python", "Go", "Rust", "Do not check this box"].map((label, index) => ({ ...field(`Which languages do you use: ${label}`, "checkbox"), index }));
  boxes[3] = { ...boxes[3]!, label: "Do not check this box" };
  assert.deepEqual(tickLists(boxes).flatMap((list) => list.boxes.map((box) => box.index)), [0, 1, 2]);
});

test("a longer choice that only repeats the question is taken, U.S. and sponsorship included", () => {
  const sponsor = "Will you now or in the future require sponsorship for employment visa status?";
  const authorized = "Are you legally authorized to work in the United States?";
  assert.equal(chooseOwnOption("requires_sponsorship", ["Yes", "No, I will not require it"], "No", sponsor), "No, I will not require it");
  assert.equal(chooseOwnOption("requires_sponsorship", ["Yes, I will require sponsorship", "No, I will not require sponsorship"], "No", sponsor), "No, I will not require sponsorship");
  assert.equal(chooseOwnOption("authorized_to_work", ["Yes, I'm authorized to work in the U.S.", "No, I'm not authorized to work in the U.S."], "Yes", authorized), "Yes, I'm authorized to work in the U.S.");
  // A status the question does not say is still a claim the user never made.
  assert.equal(chooseOwnOption("authorized_to_work", ["Yes, I am a U.S. citizen", "No"], "Yes", authorized), null);
  assert.equal(chooseOwnOption("requires_sponsorship", ["Yes", "No, I hold a green card"], "No", sponsor), null);
});

test("payroll choices use whole places and refuse ambiguous or unrelated towns", async () => {
  const { placeChoice, searchTextsFor } = await import("./match.ts");
  const options = ["New York City, New York, United States", "New York, United States", "New York Mills, New York, United States"];
  for (const name of ["ny", "New York", "newyork"]) {
    assert.equal(searchTextsFor("location", name)[0], "New York");
    assert.equal(placeChoice(options, name), 1);
  }
  for (const name of ["New York, NY", "NYC", "new york city"]) assert.equal(placeChoice(options, name), 0);
  assert.equal(placeChoice(["New York Mills, New York, United States"], "ny"), -1);
  assert.equal(placeChoice(["London, Greater London, England, United Kingdom"], "London, UK"), 0);
  assert.equal(placeChoice(["Toronto, Ontario, Canada"], "Toronto, ON"), 0);
  assert.equal(placeChoice(["Austin, Texas, United States", "Austin, Minnesota, United States"], "Austin"), -1);
  assert.equal(placeChoice(["New York City, New York, United States"], "Brooklyn, NY"), -1);
  assert.equal(placeChoice(["NJ", "NY"], "New York"), 1);
  assert.equal(placeChoice(["York, PA", "New York, NY"], "York"), 0);
});

test("batch 1b matching: standalone First/Last, standalone Province, geo-IP prefilled address/location, and pay requirements/financial expectations", async () => {
  const { isOpenQuestion } = await import("./match.ts");
  // #3 standalone Province -> state
  assert.equal(key("Province"), "state");
  // #4 standalone First / Last (Personio)
  assert.equal(key("First"), "first_name");
  assert.equal(key("Last"), "last_name");
  // #5 geo-IP prefilled location / address replaced on initial plan; other prefilled boxes left untouched
  assert.deepEqual(planField(field("Location", "prefilled")), { action: "fill", answerKey: "location" });
  assert.deepEqual(planField(field("Address", "prefilled")), { action: "fill", answerKey: "home_address" });
  assert.equal(planField(field("First Name", "prefilled")).action, "leave");
  // #10a pay requirements / financial expectations treated as pay (private, never drafted as open essay)
  assert.equal(isPrivateQuestion("Please share your ANNUAL pay requirements in USD"), true);
  assert.equal(isPrivateQuestion("What are your financial expectations?"), true);
  assert.equal(isOpenQuestion({ label: "What are your pay requirements?", kind: "text" }), false);
  assert.equal(isOpenQuestion({ label: "Financial expectations", kind: "text" }), false);
});

test("wrong-fill guards: password/passcode, signature/initials/BambooHR, alternate contact, and referral questions", () => {
  // Password / passcode boxes are left blank with a clear reason and never remembered.
  for (const [label, kind] of [
    ["Portfolio Password", "text"],
    ["Application Passcode", "text"],
    ["Secret Passphrase", "text"],
    ["Email", "password"],
  ] as const) {
    const plan = planField(field(label, kind));
    assert.equal(plan.action, "leave", `${label} (${kind})`);
    assert.match(plan.reason, /password|passcode/i, label);
    assert.equal(plan.ask, undefined, label);
  }
  assert.equal(key("Portfolio URL"), "website");

  // Signature, initials, and name-to-sign / BambooHR attestation boxes go on the user's list, never filled.
  for (const label of [
    "Electronic Signature (Type your full name to sign and attest)",
    "Applicant Initials",
    "Initials",
    "Signature",
    "Digital Signature",
    "Please type your [FULL NAME] below",
    "Please type your full name below",
    "Type your legal name to certify",
    "Enter your full name to attest",
  ]) {
    const plan = planField(field(label, "text"));
    assert.equal(plan.action, "leave", label);
    assert.match(plan.reason, /signature|initials|attest|signing/i, label);
    assert.equal(plan.ask, undefined, label);
  }
  // Ordinary name boxes and "Initial start date" are not mistaken for signatures/initials.
  for (const label of ["Full Name", "Legal Name", "Your Name", "First & Last Name"]) assert.equal(key(label), "full_name", label);
  assert.equal(key("First Name"), "first_name");
  assert.notEqual((planField(field("Initial start date", "text")) as { reason?: string }).reason?.match(/signature|initials/i)?.[0], "initials");

  // Alternate / secondary / other email or phone never copies primary email/phone.
  for (const [label, kind] of [
    ["Alternate Email", "email"],
    ["Secondary Email Address", "email"],
    ["Other Email", "text"],
    ["Email (alternate)", "email"],
    ["Secondary Phone Number", "tel"],
    ["Alternate Phone", "tel"],
    ["Other Phone", "text"],
    ["Backup Phone", "tel"],
  ] as const) {
    const plan = planField(field(label, kind));
    assert.equal(plan.action, "leave", label);
    assert.match(plan.reason, /alternate|secondary|other|primary/i, label);
  }
  assert.equal(key("Email", "email"), "email");
  assert.equal(key("Primary Email", "email"), "email");
  assert.equal(key("Phone Number", "tel"), "phone");
  assert.equal(key("Mobile Phone", "tel"), "phone");

  // Referral questions never take employed_before (or the user's own name/email).
  for (const [label, kind] of [
    ["Were you referred by a current employee?", "select"],
    ["Were you referred by an Acme employee?", "combobox"],
    ["Employee referral", "select"],
    ["Who referred you?", "text"],
    ["Referral Name", "text"],
    ["Are you related to a current employee?", "select"],
  ] as const) {
    const plan = planField(field(label, kind));
    assert.equal(plan.action, "leave", label);
    assert.notEqual((plan as { answerKey?: string }).answerKey, "employed_before", label);
  }
  // Genuine prior-employment questions still match employed_before.
  for (const label of [
    "Are you currently a Twitch employee?",
    "Are you a current employee with Amazon or any Amazon subsidiary?",
    "Have you previously been employed at Affirm for any length of time?",
    "Were you ever an Example Corp employee?",
  ]) {
    const plan = planField(field(label, "select"));
    assert.equal(plan.action === "fill" && plan.answerKey, "employed_before", label);
  }
});

test("0.3.1 misses: L3 >48-char residence label and degreeChoice for select/radio", async () => {
  const { degreeChoice } = await import("./match.ts");
  // L3: Stripe >48-char residence question matches location; unrelated remote-location / relocate questions do not.
  assert.equal(key("If located in the US, in what city and state do you reside?"), "location");
  assert.equal(key("What city and state do you currently reside in? (If located in the US)"), "location");
  assert.equal(key("Are you willing to work from a remote location if needed for this position?"), null);
  assert.equal(key("If you are open to relocation, what city would you move to?"), null);

  // BambooHR degree select matching: exact and degree/diploma/apostrophe forms, never guessing when ambiguous.
  const bamboo = ["–Select–", "High School", "Bachelor's Degree", "Master's Degree", "Doctorate"];
  assert.equal(degreeChoice(bamboo, "Bachelor's"), "Bachelor's Degree");
  assert.equal(degreeChoice(bamboo, "Master's"), "Master's Degree");
  assert.equal(degreeChoice(bamboo, "Ph.D."), "Doctorate");
  assert.equal(degreeChoice(["High School", "Bachelor's", "Master's"], "Bachelor's Degree"), "Bachelor's");
  assert.equal(degreeChoice(["High School", "Bachelor's Degree (BA/BS)", "Master's Degree"], "Bachelor's"), "Bachelor's Degree (BA/BS)");
  assert.equal(degreeChoice(["Bachelor of Arts", "Bachelor of Science"], "Bachelor's"), null);
  assert.equal(degreeChoice(["B.A.", "Master's Degree"], "B.S."), null);
});

test("plain 'Do you currently have unrestricted work authorization' question uses authorized_to_work while guards stay intact", () => {
  // Ashby Baseten wording and close plain equivalents
  for (const q of [
    "Do you currently have unrestricted work authorization in the United States?",
    "Do you have work authorization in the United States?",
    "Do you currently have legal work authorization in the U.S.?",
    "Do you have authorization to work in the United States?",
    "Do you have the legal right to work in the United States?",
  ]) {
    const plan = planField(field(q, "yesno", ["Yes", "No"]));
    assert.deepEqual(plan, { action: "fill", answerKey: "authorized_to_work", sensitive: true }, q);
  }
  // No place named: fills only when the job is in the US
  assert.deepEqual(
    planField(field("Do you currently have unrestricted work authorization?", "yesno", ["Yes", "No"]), { inUS: true }),
    { action: "fill", answerKey: "authorized_to_work", sensitive: true },
  );
  assert.equal(
    planField(field("Do you currently have unrestricted work authorization?", "yesno", ["Yes", "No"]), { inUS: false }).action,
    "leave",
  );
  // Meaning-flipping, status-claiming, other-country, sponsorship-mixed and open status wordings stay left
  for (const q of [
    "Do you have a restriction on your work authorization?",
    "Do you have permanent work authorization in the United States?",
    "Do you have temporary work authorization in the United States?",
    "Do you currently have unrestricted work authorization in Canada?",
    "Do you have the legal right to work in the UK?",
    "Do you currently have unrestricted work authorization in the United States without needing sponsorship?",
    "Do you have a valid work permit or work authorization in the United States?",
    "What is your current work authorization in the United States?",
  ]) {
    assert.equal(planField(field(q, "yesno", ["Yes", "No"]), { inUS: true }).action, "leave", q);
  }
});
