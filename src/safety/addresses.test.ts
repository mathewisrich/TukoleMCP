import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAddress, isLocalHost, NotReadable } from "./addresses.ts";

test("only public https pages are opened", () => {
  assert.equal(checkAddress("https://example.com/a", false).href, "https://example.com/a");
  for (const bad of ["http://example.com", "https://localhost/x", "https://127.0.0.1/", "https://192.168.1.5/", "https://10.0.0.2/", "https://printer.local/", "https://intranet/", "file:///etc/passwd", "nonsense"]) {
    assert.throws(() => checkAddress(bad, false), NotReadable, bad);
  }
});

test("LinkedIn, Indeed, Glassdoor, ZipRecruiter and Workday are never opened", () => {
  for (const bad of [
    "https://www.linkedin.com/jobs/view/1",
    "https://media.licdn.com/x.png",
    "https://www.indeed.com/viewjob?jk=1",
    "https://www.glassdoor.com/job-listing/x",
    "https://www.ziprecruiter.com/c/x",
    "https://acme.wd5.myworkdayjobs.com/careers/job/1",
    "https://wd1.myworkdaysite.com/recruiting/acme/careers",
  ]) {
    assert.throws(() => checkAddress(bad, false), NotReadable, bad);
    // Not even when the tests allow pages on this machine.
    assert.throws(() => checkAddress(bad, true), NotReadable, bad);
  }
  assert.throws(() => checkAddress("https://www.linkedin.com/in/someone", false), /never opens www\.linkedin\.com/);
});

test("pages on this machine open only when local pages are allowed", () => {
  assert.throws(() => checkAddress("http://127.0.0.1:8080/form", false), NotReadable);
  assert.equal(checkAddress("http://127.0.0.1:8080/form", true).port, "8080");
  assert.throws(() => checkAddress("http://192.168.1.5/form", true), NotReadable);
});

test("this machine and its local network are told apart from the public web", () => {
  for (const local of ["localhost", "app.localhost", "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "169.254.169.254", "0.0.0.0", "printer.local", "db.internal", "intranet", "[::1]"]) {
    assert.equal(isLocalHost(local), true, local);
  }
  for (const host of ["example.com", "boards.greenhouse.io", "172.32.0.1", "11.0.0.1", "8.8.8.8"]) assert.equal(isLocalHost(host), false, host);
});
