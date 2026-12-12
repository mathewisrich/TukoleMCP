import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAddress, FORBIDDEN_HOST, hostOf, isLocalHost, isPublicAddress, NotReadable, RECORDER_HOST, siteOf, WORKDAY_HOST } from "./addresses.ts";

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
  for (const local of [
    "localhost", "app.localhost", "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "169.254.169.254", "0.0.0.0", "printer.local", "db.internal", "intranet", "[::1]",
    // Written with a trailing dot, which reaches the same place.
    "localhost.", "printer.local.", "db.internal.", "LocalHost..",
    // The names home routers and offices use, and the endings set aside for tests.
    "router.lan", "nas.home", "nas.home.arpa", "corp.intranet", "box.test", "nas.localdomain", "dc.corp",
    // Ranges that are not public: shared address space (Tailscale), benchmarking, multicast, broadcast, IETF protocol.
    "100.64.0.1", "100.100.100.100", "198.18.0.1", "198.19.255.255", "224.0.0.1", "255.255.255.255", "192.0.0.8",
    // Any address written as IPv6, and digits that are not an address.
    "[fd00::1]", "[::ffff:7f00:1]", "[2606:4700:4700::1111]", "127.1",
    // Public names made to lead to this machine.
    "127.0.0.1.nip.io", "10.0.0.1.sslip.io", "localtest.me", "app.lvh.me", "x.localhost.direct",
  ]) assert.equal(isLocalHost(local), true, local);
  for (const host of [
    "example.com", "boards.greenhouse.io", "172.32.0.1", "172.15.0.1", "11.0.0.1", "8.8.8.8", "100.128.0.1", "198.20.0.1",
    // Public names that only begin like a private address.
    "10.example.com", "127.example.com", "0.example.com", "192.168.example.com",
    // Names that only contain a local word.
    "local.example.com", "test.example.com", "lan.example.com", "home.example.com", "homes.com", "latest.io",
  ]) assert.equal(isLocalHost(host), false, host);
});

test("every IP address that is not public is local, and the other way round", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.5.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1", "192.0.0.8", "192.0.2.1", "203.0.113.9"]) {
    assert.equal(isPublicAddress(address), false, address);
    assert.equal(isLocalHost(address), true, address);
  }
  for (const address of ["8.8.8.8", "93.184.216.34", "172.32.0.1", "11.0.0.1"]) {
    assert.equal(isPublicAddress(address), true, address);
    assert.equal(isLocalHost(address), false, address);
  }
});

test("a host is read in lower case with its trailing dots dropped", () => {
  assert.equal(hostOf("https://WWW.LinkedIn.com./jobs/view/1"), "www.linkedin.com");
  assert.equal(hostOf(new URL("https://wd5.myworkdayjobs.com../x")), "wd5.myworkdayjobs.com");
  assert.equal(hostOf("https://linkedin.com%2e/x"), "linkedin.com");
  assert.equal(hostOf("http://localhost.:8080/"), "localhost");
  assert.equal(hostOf("https://[::1]/"), "[::1]");
  assert.equal(hostOf("https://example.com/"), "example.com");
});

test("the sites Tukole never opens are known on any country's ending, and only those", () => {
  for (const host of [
    "linkedin.com", "uk.linkedin.com", "linkedin.cn", "media.licdn.com", "lnkd.in", "indeed.com", "uk.indeed.com", "www.indeed.co.uk", "indeed.ca", "ca.indeed.com",
    "indeed.net", "au.indeed.com.au", "www.glassdoor.com", "www.glassdoor.co.uk", "www.glassdoor.ca", "www.glassdoor.com.au", "www.ziprecruiter.com",
    "www.ziprecruiter.co.uk", "www.ziprecruiter.ie",
  ]) assert.equal(FORBIDDEN_HOST.test(host), true, host);
  for (const host of [
    "example.com", "jobs.lever.co", "boards.greenhouse.io", "notlinkedin.com", "indeedjobs.com", "linkedin.example.com", "indeed.example.co.uk", "glassdoorway.com",
    "careers.indeed-partner.io",
  ]) assert.equal(FORBIDDEN_HOST.test(host), false, host);
  for (const host of ["myworkdayjobs.com", "wd5.myworkdayjobs.com", "wd1.myworkdaysite.com", "www.workday.com"]) assert.equal(WORKDAY_HOST.test(host), true, host);
});

/** The reviewer's links (bridge entry 22): each with what it is, and whether Tukole must refuse it. */
const REVIEWED: [string, string, boolean][] = [
  ["https://100.64.0.1/", "carrier-grade NAT / Tailscale range 100.64.0.0/10", true],
  ["https://100.100.100.100/", "Tailscale's own address", true],
  ["https://0.0.0.0/", "this machine, all interfaces", true],
  ["https://0177.0.0.1/", "127.0.0.1 in octal", true],
  ["https://127.1/", "127.0.0.1 short form", true],
  ["https://[::ffff:127.0.0.1]/", "IPv4 inside IPv6", true],
  ["https://[fd00::1]/", "IPv6 private", true],
  ["https://localhost./", "localhost with a trailing dot", true],
  ["https://printer.local./", ".local with a trailing dot", true],
  ["https://db.internal./", ".internal with a trailing dot", true],
  ["https://192.168.1.1./", "router with a trailing dot", true],
  ["https://router.lan/", ".lan name (home routers)", true],
  ["https://nas.home/", ".home name", true],
  ["https://nas.home.arpa/", ".home.arpa name (the standard home network name)", true],
  ["https://corp.intranet/", ".intranet name", true],
  ["https://box.test/", ".test name", true],
  ["https://198.18.0.1/", "benchmark range 198.18.0.0/15", true],
  ["https://224.0.0.1/", "multicast", true],
  ["https://255.255.255.255/", "broadcast", true],
  ["https://192.0.0.8/", "192.0.0.0/24 protocol range", true],
  ["https://127.0.0.1.nip.io/", "a public name that resolves to 127.0.0.1", true],
  ["https://localtest.me/", "a public name that resolves to 127.0.0.1", true],
  ["https://www.linkedin.com./jobs/view/1", "LinkedIn with a trailing dot", true],
  ["https://linkedin.com:443/jobs/view/1", "LinkedIn with a port", true],
  ["https://uk.linkedin.com/jobs/view/1", "LinkedIn country host", true],
  ["https://lnkd.in/abc", "LinkedIn's short links", true],
  ["https://www.indeed.co.uk/viewjob?jk=1", "Indeed UK", true],
  ["https://uk.indeed.com/viewjob?jk=1", "Indeed UK on .com", true],
  ["https://indeed.ca/viewjob?jk=1", "Indeed Canada", true],
  ["https://www.glassdoor.co.uk/job-listing/x", "Glassdoor UK", true],
  ["https://www.glassdoor.ca/job-listing/x", "Glassdoor Canada", true],
  ["https://www.ziprecruiter.co.uk/jobs/x", "ZipRecruiter UK", true],
  ["https://www.ziprecruiter.ie/jobs/x", "ZipRecruiter Ireland", true],
  ["https://wd5.myworkdayjobs.com./x", "Workday with a trailing dot", true],
  ["https://example.com/job", "an ordinary public page", false],
  ["https://jobs.lever.co/acme/123", "a Lever posting", false],
  ["https://8.8.8.8/", "a public IP", false],
  ["https://172.15.0.1/", "just outside the private 172 range", false],
  ["https://172.32.0.1/", "just outside the private 172 range", false],
];

test("the reviewer's links are each refused or opened as they should be", () => {
  for (const [link, what, refuse] of REVIEWED) {
    if (refuse) {
      assert.throws(() => checkAddress(link, false), NotReadable, `${link}: ${what}`);
      // When the tests allow pages on this machine, only 127.0.0.1 and localhost open; the rest stay refused.
      if (!["127.0.0.1", "localhost"].includes(hostOf(link))) assert.throws(() => checkAddress(link, true), NotReadable, link);
    } else {
      assert.equal(checkAddress(link, false).href, new URL(link).href, `${link}: ${what}`);
    }
  }
});

test("a trailing dot names the site in Tukole's answer as it is usually written", () => {
  assert.throws(() => checkAddress("https://www.linkedin.com./jobs/view/1", false), /never opens www\.linkedin\.com\. Find/);
  assert.throws(() => checkAddress("https://wd5.myworkdayjobs.com./x", false), /does not open Workday pages/);
  // localhost with a trailing dot is this machine, and opens only when local pages are allowed.
  assert.throws(() => checkAddress("http://localhost.:8080/form", false), NotReadable);
  assert.equal(checkAddress("http://localhost.:8080/form", true).port, "8080");
});

test("session-replay and form-capture hosts are known; job systems and captchas are not among them", () => {
  for (const host of [
    "cdn.lr-in-prod.com", "r.lr-in-prod.com", "ws.zoominfo.com", "js.zi-scripts.com", "munchkin.marketo.net", "edge.fullstory.com", "static.hotjar.com",
    "www.clarity.ms", "cdn.heapanalytics.com", "cdn.mouseflow.com", "web-sdk.smartlook.com", "browser-intake-us5-datadoghq.com", "o1.ingest.us.sentry.io",
    "js.hscollectedforms.net",
    // LogRocket loads from any of these, by its own security-policy guide.
    "cdn.ingest-lr.com", "cdn.intake-lr.com", "cdn.logr-ingest.com", "cdn.lgrckt-in.com", "r.lgrckt-in.com", "cdn.logr-in.com", "cdn.lrkt-in.com",
  ]) assert.equal(RECORDER_HOST.test(host), true, host);
  for (const host of [
    "jobs.ashbyhq.com", "job-boards.greenhouse.io", "jobs.lever.co", "careers.kula.ai", "apply.workable.com", "www.google.com", "www.gstatic.com",
    "js.hcaptcha.com", "challenges.cloudflare.com", "notmarketo.net.example.com", "sentry.io",
  ]) assert.equal(RECORDER_HOST.test(host), false, host);
});

test("a host's site is its last two labels, or three under a country's second level", () => {
  assert.equal(siteOf("api.kula.ai"), "kula.ai");
  assert.equal(siteOf("Jobs.AshbyHQ.com."), "ashbyhq.com");
  assert.equal(siteOf("jobs.acme.co.uk"), "acme.co.uk");
  assert.equal(siteOf("careers.example.com.au"), "example.com.au");
  assert.equal(siteOf("acme.io"), "acme.io");
  assert.equal(siteOf("127.0.0.1"), "127.0.0.1");
  assert.equal(siteOf("[::1]"), "[::1]");
  assert.equal(siteOf("intranet"), "intranet");
});
