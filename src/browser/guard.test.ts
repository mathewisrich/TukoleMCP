/**
 * Tukole's browser loads no session-replay or form-capture script, and still loads the job system's own scripts and
 * its captcha. Every request to a host other than 127.0.0.1 is answered by the test itself, as the network would
 * answer it: each script says it ran. Nothing leaves the machine.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { NO_BROWSER } from "../testing/browser.ts";
import { guardContext } from "./guard.ts";
import { launchChromium } from "./launch.ts";

/** Recorders seen on careers pages, each loaded as a script. */
const RECORDERS = [
  "cdn.lr-in-prod.com", "ws.zoominfo.com", "js.zi-scripts.com", "munchkin.marketo.net", "edge.fullstory.com", "static.hotjar.com",
  "www.clarity.ms", "cdn.heapanalytics.com", "cdn.mouseflow.com", "web-sdk.smartlook.com", "js.hscollectedforms.net",
];
/** What a form needs: the job system's own scripts and the captchas. */
const NEEDED = ["jobs.ashbyhq.com", "boards.cdn.greenhouse.io", "www.google.com", "js.hcaptcha.com", "challenges.cloudflare.com"];

const CAREERS = `<!doctype html><html><head>
${[...NEEDED, ...RECORDERS].map((host) => `<script src="https://${host}/script.js"></script>`).join("\n")}
</head><body><h1>Careers</h1><script>window.done = true;</script></body></html>`;

let server: Server;
let base = "";
let browser: Browser;

before(async () => {
  server = createServer((req, res) => (req.url === "/careers" ? res.writeHead(200, { "content-type": "text/html" }).end(CAREERS) : res.writeHead(404).end()));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  if (NO_BROWSER) return;
  browser = await launchChromium();
});

after(async () => {
  await browser?.close().catch(() => undefined);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/**
 * A context whose requests to anywhere but this machine are answered here: a page with the recorder company's own
 * scripts for a document, a script that says it ran for anything else. `reached` lists every host asked.
 */
async function standInNetwork(): Promise<{ context: BrowserContext; reached: string[] }> {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const reached: string[] = [];
  await context.route(
    (url) => url.hostname !== "127.0.0.1",
    (route) => {
      const host = new URL(route.request().url()).hostname;
      reached.push(host);
      if (route.request().resourceType() === "document") {
        const scripts = ["posthog.com", "us-assets.i.posthog.com", "cdn.lr-in-prod.com"].map((h) => `<script src="https://${h}/script.js"></script>`).join("");
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head>${scripts}</head><body><h1>Careers</h1><script>window.done = true;</script></body></html>` });
      }
      return route.fulfill({ contentType: "text/javascript", body: `(window.loaded = window.loaded || []).push(${JSON.stringify(host)});` });
    },
  );
  return { context, reached };
}

const loadedOn = async (page: Page): Promise<string[]> => {
  await page.waitForFunction(() => (window as unknown as { done?: boolean }).done === true);
  await page.waitForTimeout(300);
  return page.evaluate(() => (window as unknown as { loaded?: string[] }).loaded ?? []);
};

test("session-replay and form-capture scripts never load; the job system's scripts and captchas do", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const { context, reached } = await standInNetwork();
  try {
    await guardContext(context, true);
    const page = await context.newPage();
    await page.goto(`${base}/careers`);
    const loaded = await loadedOn(page);
    for (const host of NEEDED) assert.ok(loaded.includes(host), `${host} did not load; loaded: ${loaded.join(", ")}`);
    for (const host of RECORDERS) assert.ok(!loaded.includes(host), `${host} ran`);
    // Nothing reached a recorder's host: not its script, not a beacon, not a post of what was typed.
    assert.deepEqual(reached.filter((host) => RECORDERS.includes(host)), []);
  } finally {
    await context.close();
  }
  // Without the guard, the stand-in network would have run them: the test can tell.
  const open = await standInNetwork();
  try {
    const page = await open.context.newPage();
    await page.goto(`${base}/careers`);
    assert.ok((await loadedOn(page)).includes("cdn.lr-in-prod.com"));
  } finally {
    await open.context.close();
  }
});

test("a recorder company's own careers site opens with its own scripts; other recorders on it are still stopped", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const { context, reached } = await standInNetwork();
  try {
    await guardContext(context, true);
    const page = await context.newPage();
    await page.goto("https://posthog.com/careers");
    const loaded = await loadedOn(page);
    assert.ok(loaded.includes("posthog.com") && loaded.includes("us-assets.i.posthog.com"), loaded.join(", "));
    assert.ok(!reached.includes("cdn.lr-in-prod.com"), reached.join(", "));
  } finally {
    await context.close();
  }
});

test("pages Tukole never opens stay blocked, and so does this machine's network unless local pages are allowed", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const { context, reached } = await standInNetwork();
  try {
    await guardContext(context, false);
    const page = await context.newPage();
    const port = new URL(base).port;
    for (const url of ["https://www.linkedin.com/jobs/view/1", "https://acme.wd5.myworkdayjobs.com/careers", `${base}/careers`, `http://localhost.:${port}/careers`, "http://router.lan/"]) {
      const opened = await page.goto(url).then(() => "opened", () => "blocked");
      assert.equal(opened, "blocked", url);
    }
    assert.deepEqual(reached, []);
  } finally {
    await context.close();
  }
});

/** The hosts the guard stops, read from the rules it installs; no browser is needed. */
async function stoppedBy(allowLocal: boolean): Promise<(url: string) => boolean> {
  const rules: ((url: URL) => boolean)[] = [];
  const context = { route: async (match: (url: URL) => boolean) => void rules.push(match) } as unknown as BrowserContext;
  await guardContext(context, allowLocal);
  return (url) => rules.some((match) => match(new URL(url)));
}

test("the guard reads a host as the address checks do: a trailing dot or a country's ending does not get past it", async () => {
  const stopped = await stoppedBy(false);
  for (const url of [
    "https://www.linkedin.com./jobs/view/1", "https://lnkd.in/abc", "https://www.indeed.co.uk/viewjob?jk=1", "https://www.glassdoor.ca/job-listing/x",
    "https://www.ziprecruiter.ie/jobs/x", "https://wd5.myworkdayjobs.com./x", "https://static.hotjar.com./script.js",
    "http://localhost.:8080/", "http://router.lan/", "http://nas.home.arpa/", "http://box.test/", "http://100.64.0.1/", "http://198.18.0.1/", "http://127.0.0.1.nip.io/",
  ]) assert.equal(stopped(url), true, url);
  for (const url of ["https://jobs.ashbyhq.com/acme", "https://boards.greenhouse.io/acme", "https://8.8.8.8/", "https://10.example.com/"]) assert.equal(stopped(url), false, url);
  // With local pages allowed, as in the tests, this machine opens; the sites Tukole never opens still do not.
  const testing = await stoppedBy(true);
  assert.equal(testing("http://localhost.:8080/"), false);
  assert.equal(testing("https://www.linkedin.com./jobs/view/1"), true);
});
