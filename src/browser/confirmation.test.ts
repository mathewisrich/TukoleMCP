import assert from "node:assert/strict";
import { test } from "node:test";
import { looksSubmitted } from "./confirmation.ts";

test("a submitted application is recognised from the job system's own confirmation", () => {
  const form = "https://jobs.lever.co/acme/1/apply";
  assert.equal(looksSubmitted(form, "https://jobs.lever.co/acme/1/thanks", ""), true);
  assert.equal(looksSubmitted(form, form, "Thank you for applying to Acme."), true);
  assert.equal(looksSubmitted(form, form, "Your application has been submitted"), true);
  assert.equal(looksSubmitted(form, form, "Submit application"), false);
  assert.equal(looksSubmitted(form, form, "Thanks for visiting our careers page"), false);
});

test("a line that says the application did not go, or the job is closed, is never a confirmation", () => {
  for (const text of [
    "Thank you for your interest in Acme. Unfortunately this position is no longer accepting applications.",
    "Your application could not be successfully submitted. Please fix the errors below.",
    "We were not able to process this. The form was not successfully submitted.",
    "Thanks for your interest! Subscribe to our newsletter.",
    "Your application was not submitted.",
  ]) assert.equal(looksSubmitted("https://jobs.example.com/apply", "https://jobs.example.com/apply", text), false, text);
  assert.equal(looksSubmitted("https://x.example/apply", "https://x.example/apply", "Application submitted! Our team will review it shortly."), true);
});

test("only a whole thank-you part of the address counts, and never one with an error in it", () => {
  assert.equal(looksSubmitted("https://x.example/apply", "https://x.example/jobs/1/thanks", ""), true);
  assert.equal(looksSubmitted("https://x.example/apply", "https://x.example/confirmation-required", ""), false);
  assert.equal(looksSubmitted("https://x.example/apply", "https://x.example/success?error=1", ""), false);
  assert.equal(looksSubmitted("https://x.example/apply", "https://x.example/careers/success-stories", ""), false);
});
