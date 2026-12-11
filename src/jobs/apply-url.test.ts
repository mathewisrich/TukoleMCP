import assert from "node:assert/strict";
import { test } from "node:test";
import { applyUrl } from "./apply-url.ts";

test("each job board's form address", () => {
  assert.equal(applyUrl("ashby", "https://jobs.ashbyhq.com/acme/123"), "https://jobs.ashbyhq.com/acme/123/application");
  assert.equal(applyUrl("ashby", "https://jobs.ashbyhq.com/acme/123/application"), "https://jobs.ashbyhq.com/acme/123/application");
  assert.equal(applyUrl("lever", "https://jobs.lever.co/acme/abc/"), "https://jobs.lever.co/acme/abc/apply");
  assert.equal(applyUrl("greenhouse", "https://boards.greenhouse.io/acme/jobs/1?gh_jid=1"), "https://boards.greenhouse.io/acme/jobs/1?gh_jid=1");
});

test("a job brought in by a link is sent to its system's form when the link says which system it is on", () => {
  assert.equal(applyUrl("manual", "https://jobs.lever.co/acme/abc"), "https://jobs.lever.co/acme/abc/apply");
  assert.equal(applyUrl("manual", "https://apply.workable.com/acme/j/ABC123/"), "https://apply.workable.com/acme/j/ABC123/apply");
  assert.equal(applyUrl("manual", "https://careers.example.com/jobs/42"), "https://careers.example.com/jobs/42");
});
