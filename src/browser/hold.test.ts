/**
 * holdingSubmits keeps a form from being sent while Tukole fills it, including when the page's own script sends it
 * (form.submit() on a select's change, form.requestSubmit() on a click), and gives the page its send back after.
 * Pages are served from 127.0.0.1 to Tukole's own headless Chromium; nothing leaves the machine.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { holdingSubmits } from "./forms.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { launchChromium } from "./launch.ts";


const TRAPS = `<!doctype html><html><body>
<form id="f" method="post" action="/send">
  <label for="s">Where did you hear about us?</label>
  <select id="s" name="s" onchange="this.form.submit()"><option value="">Pick</option><option>A friend</option></select>
  <span>Will you relocate?</span>
  <span id="yes" role="button" onclick="document.getElementById('f').requestSubmit()">Yes</span>
  <button id="plain">No</button>
</form></body></html>`;

let server: Server;
let base = "";
let browser: Browser;
const posts: string[] = [];

before(async () => {
  server = createServer((req, res) => {
    if (req.method !== "GET") {
      posts.push(`${req.method} ${req.url}`);
      req.resume();
      return void res.writeHead(200, { "content-type": "text/html" }).end("<p>Sent</p>");
    }
    if (req.url === "/traps") return void res.writeHead(200, { "content-type": "text/html" }).end(TRAPS);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  if (NO_BROWSER) return;
  browser = await launchChromium();
});

after(async () => {
  await browser?.close().catch(() => undefined);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("a page script that sends the form itself sends nothing while Tukole fills, and can send again after", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const page = await browser.newPage();
  try {
    posts.length = 0;
    await page.goto(`${base}/traps`);
    await holdingSubmits(page, async () => {
      await page.selectOption("#s", "A friend");
      await page.click("#yes");
      await page.click("#plain");
      await holdingSubmits(page, () => page.click("#yes"));
      await page.click("#yes");
    });
    await page.waitForTimeout(500);
    assert.deepEqual(posts, [], "no click or choice inside the hold may send the form");

    // Proof the traps are real: with the hold let go, the page's own send works again.
    await Promise.all([page.waitForURL(`${base}/send`), page.click("#yes")]);
    assert.deepEqual(posts, ["POST /send"]);
  } finally {
    await page.close();
  }
});
