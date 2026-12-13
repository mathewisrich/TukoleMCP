import assert from "node:assert/strict";
import { test } from "node:test";
import { afterPress, denies, formChanges, pickApplication } from "./form-browser.ts";

test("what a page changed after the review is named by question, never by answer", () => {
  const shown = new Map<string, string | null>([["Email", "test@example.com"], ["Phone", "555-555-0100"], ["Gender", "Female"]]);
  assert.deepEqual(formChanges(shown, new Map(shown)), []);
  const now = new Map<string, string | null>([["Email", "someone-else@example.org"], ["Gender", "Female"], ["Share with partners", "ticked"], ["How did you hear?", null]]);
  const changes = formChanges(shown, now);
  assert.deepEqual(changes, [
    "changed by the page: Email",
    "added by the page: Share with partners (already answered)",
    "added by the page: How did you hear?",
    "removed by the page: Phone",
  ]);
  assert.doesNotMatch(changes.join(" "), /example|555|Female/);
});

test("only words that deny the send itself count as a refusal after the press", () => {
  for (const said of [
    "Your application could not be submitted. Please try again later.",
    "We were unable to process this. Your application was not sent.",
    "Something went wrong.",
    "There was a problem submitting your application.",
    "Your session has expired. Reload the page and start again.",
    "Too many requests. Slow down.",
    "Submission failed. Nothing was sent.",
    "Oops! We hit a snag. Give it another go in a few minutes.",
    "Your application could not be submitted.",
    "This position is no longer accepting applications.",
    "Session timed out.",
    "Your application has not yet been sent.",
  ]) assert.equal(denies(said), true, said);
  for (const said of [
    "We have your details. Please check your email for next steps.",
    "Thanks for applying, we are unable to reply to every applicant.",
    "Your application is in. We will not share your details with anyone.",
    "Got it! You must confirm your email address within 24 hours.",
    "No errors were found.",
    "You're all set! If you have not received our email within 10 minutes, check your spam folder.",
    "Thank you! You cannot submit another application for this role for 6 months.",
    "We've got it. If you spot an error in your details, email us.",
    "Your data is never sent to third parties.",
    "Something went wrong? Contact support.",
  ]) assert.equal(denies(said), false, said);
});

test("after the press the wire decides first: a refusal, a lost answer and a send are told apart", () => {
  const base = { wrote: true, moved: false, formGone: false, marked: [] as string[], newLines: [] as string[] };
  // Nothing went over the wire and the page stayed: nothing was sent.
  assert.equal(afterPress({ ...base, wrote: false, answer: undefined }).problems.length, 1);
  // A 4xx is the site turning it down.
  for (const answer of [400, 403, 422, 429]) {
    const r = afterPress({ ...base, answer });
    assert.equal(r.lost, null, String(answer));
    assert.ok(r.problems.length > 0, String(answer));
  }
  // A 500, 502, 503 or 504, or no answer at all, may come after the site saved it: not confirmed, never turned down.
  for (const answer of [500, 502, 503, 504, null]) {
    const r = afterPress({ ...base, answer, newLines: ["Your application could not be submitted."] });
    assert.deepEqual(r.problems, [], String(answer));
    assert.equal(r.lost, answer ?? 0);
  }
  // Under 400 with the form gone: a footer line is no refusal, an alert that denies the send is.
  assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, newLines: ["Having trouble? Try again later or contact support."] }).problems, []);
  assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, marked: ["Something went wrong, please try again later"] }).problems, ["Something went wrong, please try again later"]);
  // The same form shown again at the post's address, its boxes marked: it has moved but not gone, and it did not go in.
  assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, marked: ["Email: This field is required."] }).problems, ["Email: This field is required."]);
  // A send by GET leaves no request to read: with the form gone, only a marked box or an alert says it did not go in.
  assert.deepEqual(afterPress({ ...base, wrote: false, answer: undefined, moved: true, formGone: true, newLines: ["Please try again later."] }).problems, []);
  assert.deepEqual(afterPress({ ...base, wrote: false, answer: undefined, moved: true, formGone: true, marked: ["Something went wrong, please try again later"] }).problems, ["Something went wrong, please try again later"]);
  // The form gone, or shown again under other words, and the page says in a plain sentence that the application could
  // not be submitted: it did not go in. A loose line ("Something went wrong") alone still does not decide it.
  for (const line of ["We could not submit your application. Please try again.", "Your application could not be submitted. Please check the answers below."]) {
    assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, newLines: ["Something went wrong", line] }).problems, [line], line);
  }
  assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, newLines: ["Something went wrong", "If your application could not be submitted, contact us."] }).problems, []);
  // Refusals in other words, with the form gone.
  for (const line of ["There was a problem submitting your application.", "Unable to submit application.", "Error: could not save your application.", "This job is no longer accepting applications.", "Sorry, we couldn't process your application."]) {
    assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, newLines: [line] }).problems, [line], line);
  }
  // The same words inside a longer sentence are about something else. The site kept the application, so it stays
  // sent, not confirmed, and is not sent a second time.
  for (const line of [
    "We could not send your application confirmation email. Check the address on your profile.",
    "We could not submit your application to our talent community, which is optional.",
    "Contact us in case your application was not received.",
    "Your application has not been processed yet. That takes about a week.",
    "Other openings: Data Analyst (this position has been filled).",
    "Similar jobs: Platform Engineer, no longer accepting applications.",
    "Report any problem submitting your application to help@example.com.",
  ]) {
    assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, newLines: ["Your application was saved.", line] }).problems, [], line);
  }
  // A box that came up after the press and speaks of something else is not about the send either.
  for (const box of [
    "We could not send your application confirmation email.",
    "Saved! Something went wrong sending your confirmation email.",
    "We couldn't send your confirmation email. Please try again later.",
    "Your application was submitted, but we couldn't send a confirmation email.",
  ]) {
    assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, marked: [box], newLines: ["Your application was saved.", box] }).problems, [], box);
  }
  // A box that says only that it failed still refuses the send.
  for (const box of ["Something went wrong. Please try again later.", "We could not submit your application. Please contact support.", "Your session has expired. Please sign in again."]) {
    assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, marked: [box], newLines: [box] }).problems, [box], box);
  }
  // A box with a title line and a body line reaches here as one string; the page's lines tell the two apart.
  assert.deepEqual(
    afterPress({ ...base, answer: 200, moved: true, formGone: true, marked: ["Something went wrong Please try again later."], newLines: ["Something went wrong", "Please try again later."] }).problems,
    ["Something went wrong Please try again later."],
  );
  assert.deepEqual(
    afterPress({ ...base, answer: 200, moved: true, formGone: true, marked: ["Email not sent We couldn't send your confirmation email. Please try again later."], newLines: ["Your application was saved.", "Email not sent", "We couldn't send your confirmation email. Please try again later."] }).problems,
    [],
  );
  // A box that says both "you're all set" and a refusal word: it may have gone in, so it is kept, not refused.
  assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, marked: ["You are all set. Applications sent by post cannot be processed."] }).problems, []);
  assert.deepEqual(afterPress({ ...base, answer: 200, moved: true, formGone: true, newLines: ["Thanks for your interest.", "Unfortunately your application could not be submitted."] }).problems, ["Unfortunately your application could not be submitted."]);
  // A send by GET whose own answer is 404 at the form's target: turned down.
  assert.ok(afterPress({ ...base, answer: 404, moved: true, formGone: true, newLines: ["Not Found"] }).problems.length > 0);
  // Under 400 with the form still there: the words decide.
  assert.deepEqual(afterPress({ ...base, answer: 200, newLines: ["Your session has expired."] }).problems, ["Your session has expired."]);
  assert.deepEqual(afterPress({ ...base, answer: 200, newLines: ["We have your details."] }).problems, []);
});

test("the application is found without reading its body", () => {
  const w = (o: Partial<{ carries: boolean; navigates: boolean; multipart: boolean; toTarget: boolean }>, name: string) => ({ carries: false, navigates: false, multipart: false, toTarget: false, ...o, name });
  const beacon = w({}, "beacon");
  // A resume makes the body unreadable: the form's own frame load, a multipart write, then the form's target, is the application.
  assert.equal(pickApplication([beacon, w({ navigates: true }, "post")])?.name, "post");
  assert.equal(pickApplication([beacon, w({ multipart: true }, "upload")])?.name, "upload");
  assert.equal(pickApplication([beacon, w({ toTarget: true }, "action")])?.name, "action");
  assert.equal(pickApplication([w({ multipart: true }, "upload"), w({ carries: true }, "email")])?.name, "email");
  // Two writes and nothing to tell them apart: not picked, so the words decide.
  assert.equal(pickApplication([beacon, w({}, "other")]), undefined);
  assert.equal(pickApplication([beacon])?.name, "beacon");
});

test("an answer from the chat that states a status is held back, and an ordinary phrase with such a word is not", async () => {
  const { privateAnswer } = await import("./form-browser.ts");
  for (const said of ["I'm on a TN", "I am a US national", "I need my employer to file a petition for me", "I'm a lawful resident", "She/her", "I was in the Marines for four years", "I use a wheelchair", "DACA recipient", "I am a woman"]) {
    assert.equal(privateAnswer(said), true, said);
  }
  for (const said of ["Ten-year veteran engineer", "I am a veteran of the payments industry", "Black-box and white-box testing", "Open source sponsorship via GitHub Sponsors", "I optimized the visa-free travel checker", "I race bikes on weekends", "Nashville, TN"]) {
    assert.equal(privateAnswer(said), false, said);
  }
});
