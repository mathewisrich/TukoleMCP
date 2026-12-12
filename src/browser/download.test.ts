import assert from "node:assert/strict";
import { test } from "node:test";
import { slowInstaller, type SlowInstaller } from "../testing/slow-installer.ts";
import { BrowserDownload, plainProgress, type ChromiumInstaller } from "./download.ts";
import { FormBrowser } from "./form-browser.ts";
import { BrowserMissing } from "./launch.ts";

/**
 * Tukole's browser downloaded in the background, with a stand-in installer that is as slow as the test wants
 * (testing/slow-installer.ts). The real download takes about a minute, and an AI app gives up on a tool call after
 * about a minute, so nothing here may wait for it.
 */

const MISSING = "Tukole's browser is not installed. (test)";

function download(installer: ChromiumInstaller, refused: string | null = null): { download: BrowserDownload; logged: string[] } {
  const logged: string[] = [];
  return { download: new BrowserDownload({ installer, refused, missing: MISSING, log: (line) => logged.push(line) }), logged };
}

test("starting the download answers at once; a second start while it runs joins it; then it is ready", async () => {
  const slow = slowInstaller();
  const { download: browser } = download(slow.installer);
  assert.deepEqual(browser.status(), { state: "missing", why: MISSING });

  assert.deepEqual(browser.start(), { state: "downloading", startedNow: true, progress: null });
  assert.equal(slow.calls(), 1);
  slow.say("|■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■                                      |  50% of 170.4 MiB");
  assert.deepEqual(browser.start(), { state: "downloading", startedNow: false, progress: "50% done" }, "joined, not started again");
  assert.equal(slow.calls(), 1, "one download into the folder, never two");
  slow.say("Chromium 141.0.7390.37 (playwright build v1194) downloaded to /tmp/browsers/chromium-1194");
  assert.deepEqual(browser.status(), { state: "downloading", startedNow: false, progress: "50% done" }, "a line without a figure keeps the last one");

  slow.finish();
  await browser.settled();
  assert.deepEqual(browser.status(), { state: "ready" });
  assert.deepEqual(browser.start(), { state: "ready" });
  assert.equal(slow.calls(), 1);
});

test("a failed download says what happened, keeps the details for the log, and starts again when asked", async () => {
  const slow = slowInstaller();
  const { download: browser, logged } = download(slow.installer);
  browser.start();
  const said = "The download of Tukole's browser did not finish (the server answered 503). Check the internet connection and try again.";
  slow.fail(new BrowserMissing(said, { cause: new Error("connect ECONNRESET 203.0.113.9:443") }));
  await browser.settled();
  assert.deepEqual(browser.status(), { state: "failed", why: said });
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /^Tukole: the browser download failed: /);
  assert.match(logged[0]!, /caused by: Error: connect ECONNRESET 203\.0\.113\.9:443/);

  assert.deepEqual(browser.start(), { state: "downloading", startedNow: true, progress: null }, "a retry");
  assert.equal(slow.calls(), 2);
  slow.finish();
  await browser.settled();
  assert.deepEqual(browser.status(), { state: "ready" });
});

test("an error the installer did not word for the user stays in the log, out of what the user reads", async () => {
  const slow = slowInstaller();
  const { download: browser, logged } = download(slow.installer);
  browser.start();
  slow.fail(new Error("spawn EACCES /opt/odd/node"));
  await browser.settled();
  const status = browser.status();
  assert.equal(status.state, "failed");
  assert.doesNotMatch(JSON.stringify(status), /EACCES|spawn|\/opt/);
  assert.match(JSON.stringify(status), /stopped part way\. Check the internet connection and try again\./);
  assert.match(logged.join("\n"), /spawn EACCES \/opt\/odd\/node/);
});

test("an installer that ends with no browser to show for it counts as a failed download", async () => {
  const slow = slowInstaller();
  const { download: browser, logged } = download(slow.installer);
  browser.start();
  slow.finish(false);
  await browser.settled();
  assert.equal(browser.status().state, "failed");
  assert.match(logged.join("\n"), /not where Tukole looks for it/);
});

test("where Tukole may not download, starting says why and downloads nothing", () => {
  const slow = slowInstaller();
  const { download: browser } = download(slow.installer, "Downloads are turned off here. (test)");
  assert.deepEqual(browser.start(), { state: "missing", why: "Downloads are turned off here. (test)" });
  assert.equal(slow.calls(), 0);
});

test("an installer's progress lines in plain words", () => {
  assert.equal(plainProgress("|■■■■■■■■                                  |  10% of 170.4 MiB"), "10% done");
  assert.equal(plainProgress("downloading Chromium: 62% of 180 MB"), "62% done");
  assert.equal(plainProgress("unpacking Chromium"), "almost done");
  assert.equal(plainProgress("Downloading Chromium 141.0.7390.37 (playwright build v1194) from https://cdn.playwright.dev/x.zip"), null);
  assert.equal(plainProgress("1000% of nothing"), null);
});

/** Tukole's form browser with the stand-in download, and nothing else of a browser: no page is opened here. */
function formBrowser(slow: SlowInstaller, options: { download?: boolean; env?: NodeJS.ProcessEnv } = {}): FormBrowser {
  return new FormBrowser({ allowLocal: false, download: options.download ?? true, env: options.env ?? {}, installer: slow.installer, log: () => undefined });
}

/** What ensureChromium threw, how long it took to throw it, or null when it did not throw. */
async function ensure(browser: FormBrowser, mayDownload = true): Promise<{ said: string | null; ms: number }> {
  const started = Date.now();
  try {
    await browser.ensureChromium(() => undefined, mayDownload);
    return { said: null, ms: Date.now() - started };
  } catch (err) {
    assert.ok(err instanceof BrowserMissing, String(err));
    return { said: err.message, ms: Date.now() - started };
  }
}

test("a tool that needs the browser starts the download and says so at once, and says it is still downloading until it is done", async () => {
  const slow = slowInstaller();
  const browser = formBrowser(slow);
  const first = await ensure(browser);
  assert.ok(first.ms < 1000, `answered in ${first.ms} ms`);
  assert.equal(first.said, "Tukole needs its own browser for this, so it has started downloading it (about 380 MB, one time). That takes about a minute: ask me again then.");
  slow.say("downloading Chromium: 40% of 180 MB");
  const second = await ensure(browser);
  assert.equal(second.said, "Tukole's browser is still downloading (40% done). Ask me again in a minute.");
  assert.equal(slow.calls(), 1);
  slow.finish();
  await browser.downloadSettled();
  assert.equal((await ensure(browser)).said, null);
});

test("only looking never downloads; a named Chromium or downloads turned off say what to do instead", async () => {
  const looking = slowInstaller();
  assert.match((await ensure(formBrowser(looking), false)).said ?? "", /^Tukole's browser is not installed\. Run the setup tool with install_browser: true/);
  assert.equal(looking.calls(), 0);

  const named = slowInstaller();
  const own = await ensure(formBrowser(named, { env: { TUKOLE_CHROMIUM: "/opt/chromium/chrome" } }));
  assert.match(own.said ?? "", /^TUKOLE_CHROMIUM names .*chrome, and there is no browser there\.$/);
  assert.equal(named.calls(), 0, "a Chromium the user named is theirs to install");

  const off = slowInstaller();
  assert.match((await ensure(formBrowser(off, { download: false }))).said ?? "", /TUKOLE_NO_BROWSER_DOWNLOAD=1 keeps Tukole from downloading it/);
  assert.equal(off.calls(), 0);
});
