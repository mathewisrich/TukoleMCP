/**
 * holdingSubmits keeps a form from being sent while Tukole fills it, including when the page's own script sends it
 * (form.submit() on a select's change, form.requestSubmit() on a click, or fetch, XMLHttpRequest and sendBeacon on a
 * click), and gives the page its send back after. Pages are served from 127.0.0.1 to Tukole's own headless Chromium;
 * a request to any other host is answered by the test itself, so nothing leaves the machine.
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { holdingSubmits } from "./forms.ts";
import { NO_BROWSER } from "../testing/browser.ts";
import { launchChromium } from "./launch.ts";
import { heldSends } from "./send-hold.ts";


const TRAPS = `<!doctype html><html><body>
<form id="f" method="post" action="/send">
  <label for="s">Where did you hear about us?</label>
  <select id="s" name="s" onchange="this.form.submit()"><option value="">Pick</option><option>A friend</option></select>
  <span>Will you relocate?</span>
  <span id="yes" role="button" onclick="document.getElementById('f').requestSubmit()">Yes</span>
  <button id="plain">No</button>
</form></body></html>`;

/**
 * Buttons whose scripts send by themselves: the whole form with fetch (as Kula's send button does), answers by
 * XMLHttpRequest and by sendBeacon, all to the form's own host. Then what may still go while a form is filled: the
 * resume uploaded on its own, a search box loading its choices, and a request to another site (a captcha's check).
 */
const SCRIPT_SENDS = `<!doctype html><html><body>
<form id="g">
  <label for="fn">First name</label><input id="fn" name="first_name" value="Test">
  <label for="em">Email</label><input id="em" name="email" value="test@example.com">
  <label for="cv">Resume</label><input id="cv" name="resume" type="file">
  <button type="button" id="fetch-send">Apply for this position</button>
  <span id="xhr-send" role="button">Yes</span>
  <span id="beacon-send" role="button">No</span>
  <button type="button" id="upload">Upload</button>
  <button type="button" id="search">Find school</button>
  <button type="button" id="elsewhere">Check</button>
</form>
<script>
  const form = document.getElementById("g");
  const on = (id, f) => document.getElementById(id).addEventListener("click", f);
  on("fetch-send", () => fetch("/send-fetch", { method: "POST", body: new FormData(form) }).catch(() => {}));
  on("xhr-send", () => { const x = new XMLHttpRequest(); x.open("POST", "/send-xhr?email=test%40example.com"); x.setRequestHeader("content-type", "application/json"); x.send(JSON.stringify({ first_name: "Test" })); });
  on("beacon-send", () => navigator.sendBeacon("/send-beacon", "first_name=Test"));
  on("upload", () => { const d = new FormData(); d.append("file", document.getElementById("cv").files[0]); fetch("/upload", { method: "POST", body: d }); });
  on("search", () => fetch("/api/schools/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q: "State" }) }));
  on("elsewhere", () => fetch("https://captcha.example.com/verify", { method: "POST", body: "token=x" }));
</script></body></html>`;

const SHADOW_TRAPS = `<!doctype html><html><body>
<button id="mount-dyn" type="button">Mount</button>
<shadow-traps></shadow-traps>
<script>
customElements.define("shadow-traps", class extends HTMLElement {
  connectedCallback() {
    const s = this.attachShadow({ mode: "open" });
    s.innerHTML = '<form method="get" action="/shadow-send"><input name="q" value="ok"><button id="s-yes">Yes</button></form>';
  }
});
document.getElementById("mount-dyn").addEventListener("click", () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const s = host.attachShadow({ mode: "open" });
  s.innerHTML = '<form method="get" action="/shadow-send"><input name="dyn" value="ok"><button id="dyn-yes">Yes</button></form>';
});
</script></body></html>`;

let server: Server;
let base = "";
let browser: Browser;
const posts: string[] = [];
const shadowGets: string[] = [];

before(async () => {
  server = createServer((req, res) => {
    const pathOnly = (req.url ?? "/").split("?")[0]!;
    if (req.method !== "GET") {
      posts.push(`${req.method} ${req.url}`);
      req.resume();
      return void res.writeHead(200, { "content-type": "text/html" }).end("<p>Sent</p>");
    }
    if (pathOnly === "/traps") return void res.writeHead(200, { "content-type": "text/html" }).end(TRAPS);
    if (pathOnly === "/script-sends") return void res.writeHead(200, { "content-type": "text/html" }).end(SCRIPT_SENDS);
    if (pathOnly === "/shadow-traps") return void res.writeHead(200, { "content-type": "text/html" }).end(SHADOW_TRAPS);
    if (pathOnly === "/shadow-send") {
      shadowGets.push(req.url ?? "/");
      return void res.writeHead(200, { "content-type": "text/html" }).end("<p>Sent</p>");
    }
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

test("a page script's own send by fetch, XMLHttpRequest or sendBeacon is held while Tukole fills, and logged; uploads, choices and other sites still go", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const page = await browser.newPage();
  const elsewhere: string[] = [];
  try {
    // Any host but this machine is answered here, as the network would: nothing leaves the machine.
    await page.route((url) => url.hostname !== "127.0.0.1", (route) => {
      elsewhere.push(`${route.request().method()} ${new URL(route.request().url()).hostname}`);
      return route.fulfill({ status: 200, body: "ok" });
    });
    posts.length = 0;
    await page.goto(`${base}/script-sends`);
    await holdingSubmits(page, async () => {
      await page.setInputFiles("#cv", { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 made up") });
      for (const id of ["fetch-send", "xhr-send", "beacon-send", "upload", "search", "elsewhere"]) await page.click(`#${id}`);
    });
    await page.waitForTimeout(300);
    assert.deepEqual(posts.filter((p) => p.includes("/send-")), [], "a script sent the form while it was held");
    assert.deepEqual(posts.sort(), ["POST /api/schools/search", "POST /upload"]);
    assert.deepEqual(elsewhere, ["POST captcha.example.com"]);
    assert.deepEqual(heldSends(page).map((h) => `${h.method} ${h.url.replace(base, "")}`).sort(), ["POST /send-beacon", "POST /send-fetch", "POST /send-xhr"]);
    assert.ok(heldSends(page).every((h) => !h.url.includes("?")), "a held address kept its query, which can carry answers");

    // Proof the traps are real: with the hold let go, the page's own send goes.
    await page.click("#fetch-send");
    await page.waitForTimeout(300);
    assert.ok(posts.includes("POST /send-fetch"), posts.join(", "));
  } finally {
    await page.close();
  }
});

test("holdingSubmits cancels native GET submit inside open and dynamically attached shadow roots, then releases cleanly", { skip: NO_BROWSER, timeout: 60_000 }, async () => {
  const page = await browser.newPage();
  try {
    shadowGets.length = 0;
    await page.goto(`${base}/shadow-traps`);
    await holdingSubmits(page, async () => {
      await page.locator("#s-yes").click();
      await page.click("#mount-dyn");
      await page.locator("#dyn-yes").click();
    });
    await page.waitForTimeout(300);
    assert.deepEqual(shadowGets, [], "open or newly mounted shadow root native GET form submitted during hold");
    assert.equal(page.url(), `${base}/shadow-traps`);

    // After the hold is released, native submit works again.
    await Promise.all([page.waitForURL(/\/shadow-send/), page.locator("#s-yes").click()]);
    assert.equal(shadowGets.length, 1);
  } finally {
    await page.close();
  }
});
