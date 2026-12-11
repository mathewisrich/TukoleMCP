// page.evaluate() below runs inside the page, so this file needs the browser's types.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { NO_BROWSER } from "../testing/browser.ts";
import { launchChromium } from "./launch.ts";
import { classifyFrame, describeCheck, mergeChecks, mustClear, personChecks } from "./person-check.ts";


test("each kind of person check is told apart by its frame", () => {
  assert.deepEqual(classifyFrame("https://www.google.com/recaptcha/api2/anchor?ar=1&k=abc&size=normal", true), { kind: "recaptcha", shows: "checkbox" });
  assert.deepEqual(classifyFrame("https://www.google.com/recaptcha/api2/anchor?ar=1&k=abc&size=invisible", true), { kind: "recaptcha", shows: "invisible" });
  assert.deepEqual(classifyFrame("https://www.google.com/recaptcha/enterprise/anchor?k=abc", false), { kind: "recaptcha", shows: "invisible" });
  // The puzzle frame is always on the page; it counts only while it is drawn.
  assert.equal(classifyFrame("https://www.google.com/recaptcha/api2/bframe?k=abc", false), null);
  assert.deepEqual(classifyFrame("https://www.google.com/recaptcha/api2/bframe?k=abc", true), { kind: "recaptcha", shows: "puzzle" });
  assert.deepEqual(classifyFrame("https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox", true), { kind: "hcaptcha", shows: "checkbox" });
  assert.deepEqual(classifyFrame("https://challenges.cloudflare.com/cdn-cgi/challenge-platform/turnstile", false), { kind: "turnstile", shows: "invisible" });
  assert.equal(classifyFrame("https://boards.greenhouse.io/embed/job_app?for=acme", true), null);
});

test("only a check that shows and is not cleared is the person's to clear", () => {
  const checks = mergeChecks([{ kind: "recaptcha", shows: "invisible" }, { kind: "recaptcha", shows: "checkbox" }, { kind: "turnstile", shows: "invisible" }], new Set());
  assert.deepEqual(checks.map((c) => [c.kind, c.shows]), [["recaptcha", "checkbox"], ["turnstile", "invisible"]]);
  assert.deepEqual(mustClear(checks).map((c) => c.kind), ["recaptcha"]);
  assert.match(describeCheck(checks[0]!), /you tick it in Tukole's window.*never ticks it/);
  assert.deepEqual(mustClear(mergeChecks([{ kind: "recaptcha", shows: "checkbox" }], new Set(["recaptcha"]))), []);
});

test("on a real page: a visible box is found, the hidden puzzle is not, and a cleared box is seen as cleared", { skip: NO_BROWSER }, async () => {
  // A local stand-in for a form with a reCAPTCHA box. Its frames live on this machine; nothing leaves it.
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    if (req.url?.startsWith("/recaptcha/")) return res.end("<div>I'm not a robot</div>");
    res.end(`<!doctype html><form><label for="n">Name</label><input id="n">
      <iframe src="/recaptcha/api2/anchor?k=test&size=normal" width="300" height="80"></iframe>
      <iframe src="/recaptcha/api2/bframe?k=test" style="display:none"></iframe>
      <textarea name="g-recaptcha-response" style="display:none"></textarea>
      <button type="submit">Submit application</button></form>`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/form`);
    await page.waitForLoadState("load");
    const before = await personChecks(page);
    assert.deepEqual(before, [{ kind: "recaptcha", shows: "checkbox", cleared: false }]);
    // The person ticks the box: the site puts its answer in the hidden box.
    await page.evaluate(() => {
      (document.querySelector("textarea[name='g-recaptcha-response']") as HTMLTextAreaElement).value = "token-from-the-site";
    });
    assert.deepEqual(mustClear(await personChecks(page)), []);
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
