/// <reference lib="dom" />
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { NO_BROWSER } from "../testing/browser.ts";
import { disableFeaturesConfig, launchChromium, launchOptions } from "./launch.ts";

/**
 * Downloading Tukole's Chromium, from a stand-in for Playwright's download server on 127.0.0.1, so nothing reaches
 * the internet. Each download runs in a Node process of its own, the way the server would, either as plain Node or
 * made to look like Claude Desktop's built-in Node: Electron, with process.execPath pointing at the app's helper,
 * which cannot be started as Node (here it is not even there, so any try fails).
 */

const require = createRequire(import.meta.url);
const LAUNCH = new URL("./launch.ts", import.meta.url).href;

interface Registry {
  registry: { registry: { findExecutable(name: string): { directory: string; executablePath(): string } }; browserDirectoryToMarkerFilePath(directory: string): string };
}
interface ZipFile {
  addBuffer(data: Buffer, name: string, options: { mode: number }): void;
  end(): void;
  outputStream: NodeJS.ReadableStream;
}

/** The folder Playwright gives its Chromium build, and the name of the file that marks it complete. */
function chromiumFolder(): { name: string; marker: string } {
  const { registry } = require("playwright-core/lib/coreBundle") as Registry;
  const { directory } = registry.registry.findExecutable("chromium");
  return { name: path.basename(directory), marker: path.relative(directory, registry.browserDirectoryToMarkerFilePath(directory)) };
}

/** Where each download's program sits inside its zip, as Playwright lays it out for this computer. */
function programInZip(name: "chromium" | "ffmpeg"): string {
  const { registry } = require("playwright-core/lib/coreBundle") as Registry;
  const found = registry.registry.findExecutable(name);
  return path.relative(found.directory, found.executablePath()).split(path.sep).join("/");
}

/** A zip holding one small stand-in program at `name`. */
async function zipWith(name: string): Promise<Buffer> {
  const { yazl } = require("playwright-core/lib/utilsBundle") as { yazl: { ZipFile: new () => ZipFile } };
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from("#!/bin/sh\nexit 0\n"), name, { mode: 0o100644 });
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

let dir: string;
let server: Server;
let host: string;
let zips: { chromium: Buffer; ffmpeg: Buffer };
/** How many requests the stand-in server has had, how many of the next ones it answers 503 to, and how many it cuts off halfway. */
let requests = 0;
let busyFor = 0;
let cutFor = 0;
/** How long the stand-in server waits before it answers, like a large download on a slow line. */
let answerAfterMs = 0;
/** The accept-encoding header of the last request. */
let encoding: string | undefined;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "tukole-launch-"));
  zips = { chromium: await zipWith(programInZip("chromium")), ffmpeg: await zipWith(programInZip("ffmpeg")) };
  server = createServer((req, res) => {
    requests++;
    if (busyFor > 0) {
      busyFor--;
      // Closing the connection keeps the next try from waiting on a dead keep-alive socket.
      res.writeHead(503, { connection: "close" }).end();
      return;
    }
    encoding = req.headers["accept-encoding"];
    // Playwright's installer also fetches ffmpeg; everything else asked for is Chromium.
    const body = req.url?.includes("ffmpeg") ? zips.ffmpeg : zips.chromium;
    res.writeHead(200, { "content-type": "application/zip", "content-length": body.length });
    if (cutFor > 0) {
      cutFor--;
      res.write(body.subarray(0, body.length / 2), () => res.destroy());
      return;
    }
    setTimeout(() => res.end(body), answerAfterMs);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

interface Outcome {
  ok: boolean;
  installed: boolean;
  message: string;
  name: string;
  lines: string[];
}

/** Whether chromiumInstalled() finds a browser in this browsers folder, asked in a Node process of its own. */
async function installedIn(browsers: string): Promise<boolean> {
  const run = `const { chromiumInstalled } = await import(${JSON.stringify(LAUNCH)}); process.stdout.write(String(chromiumInstalled()));`;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", run], { env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers, TUKOLE_CHROMIUM: "" }, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
  await new Promise((resolve) => child.on("exit", resolve));
  return out.trim() === "true";
}

/** Runs installChromium in a Node process of its own, with a browsers folder of its own. */
async function install(browsers: string, electron: boolean): Promise<Outcome> {
  const helper = path.join(dir, "Claude.app", "Contents", "Frameworks", "Claude Helper (Plugin).app", "Contents", "MacOS", "Claude Helper (Plugin)");
  const electronLike = `
    Object.defineProperty(process.versions, "electron", { value: "45.7.0", enumerable: true });
    process.type = "utility";
    process.execPath = ${JSON.stringify(helper)};`;
  const run = `
    const { installChromium, chromiumInstalled } = await import(${JSON.stringify(LAUNCH)});
    const lines = [];
    const report = (outcome) => process.stdout.write(JSON.stringify({ installed: chromiumInstalled(), lines, ...outcome }) + "\\n");
    try {
      await installChromium((line) => lines.push(line));
      report({ ok: true, message: "", name: "" });
    } catch (err) {
      report({ ok: false, message: err.message, name: err.constructor.name });
    }`;
  const args = [...(electron ? ["--import", `data:text/javascript,${encodeURIComponent(electronLike)}`] : []), "--input-type=module", "--eval", run];
  const child = spawn(process.execPath, args, {
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers, PLAYWRIGHT_DOWNLOAD_HOST: host, TUKOLE_CHROMIUM: "" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
  await new Promise((resolve) => child.on("exit", resolve));
  return JSON.parse(out.trim().split("\n").at(-1) ?? "{}") as Outcome;
}

test("on Node, Playwright's own installer downloads Chromium where Playwright looks for it", async () => {
  const browsers = path.join(dir, "node");
  const outcome = await install(browsers, false);
  assert.equal(outcome.message, "");
  assert.ok(outcome.ok && outcome.installed);
  assert.ok((await readdir(browsers)).some((name) => name.startsWith("chromium-")));
});

test("on an Electron-like Node, whose program cannot run Node, Chromium is downloaded in the same process", async () => {
  const browsers = path.join(dir, "electron");
  requests = 0;
  const outcome = await install(browsers, true);
  assert.equal(outcome.message, "");
  assert.ok(outcome.ok && outcome.installed, "chromium.executablePath() finds the download");
  assert.equal(requests, 1, "one download, and no installer process: the helper it would need is not there");
  assert.equal(encoding, "identity", "asked for as it is, so its stated length is what arrives");
  assert.ok(outcome.lines.some((line) => /^downloading Chromium: \d+% of \d+ MB$/.test(line)));
  assert.ok(outcome.lines.includes("unpacking Chromium"));

  const build = (await readdir(browsers)).find((name) => name.startsWith("chromium-"));
  assert.ok(build && existsSync(path.join(browsers, build, "INSTALLATION_COMPLETE")), "marked complete, as Playwright marks it");
  if (process.platform !== "win32") assert.ok(((await stat(path.join(browsers, build, programInZip("chromium")))).mode & 0o111) !== 0, "made runnable");
  // Listed as in use, so Playwright's installer, run for some other project, keeps it.
  const links = await readdir(path.join(browsers, ".links"));
  assert.equal(links.length, 1);
  assert.equal(path.basename(await readFile(path.join(browsers, ".links", links[0]!), "utf8")), "playwright-core");
});

test("on an Electron-like Node, a busy server is asked again after a pause", async () => {
  requests = 0;
  busyFor = 1;
  const outcome = await install(path.join(dir, "busy"), true);
  assert.ok(outcome.ok && outcome.installed);
  assert.equal(requests, 2);
});

test("on an Electron-like Node, a download that keeps failing ends in a plain message and leaves nothing behind", async () => {
  const browsers = path.join(dir, "failing");
  requests = 0;
  busyFor = 3;
  const outcome = await install(browsers, true);
  assert.equal(requests, 3, "three tries, then it stops");
  assert.equal(outcome.ok, false);
  assert.equal(outcome.installed, false);
  assert.equal(outcome.name, "BrowserMissing");
  assert.equal(outcome.message, "The download of Tukole's browser did not finish (the server answered 503). Check the internet connection and try again.");
  assert.deepEqual(await readdir(browsers), [], "no half browser, and no lock, left in the browsers folder");
});

test("on an Electron-like Node, a download cut off halfway is tried again, and never unpacked when it keeps being cut off", async () => {
  requests = 0;
  cutFor = 1;
  const once = await install(path.join(dir, "cut-once"), true);
  assert.ok(once.ok && once.installed);
  assert.equal(requests, 2);

  const browsers = path.join(dir, "cut-always");
  requests = 0;
  cutFor = 3;
  const always = await install(browsers, true);
  assert.equal(requests, 3);
  assert.equal(always.ok, false);
  assert.equal(always.name, "BrowserMissing");
  assert.match(always.message, /^The download of Tukole's browser did not finish \(.+\)\. Check the internet connection and try again\.$/);
  assert.ok(!always.lines.includes("unpacking Chromium"), "half a zip is never unpacked");
  assert.deepEqual(await readdir(browsers), []);
});

test("on an Electron-like Node, two downloads into one folder at once: the second waits for the first and downloads nothing", async () => {
  const browsers = path.join(dir, "together");
  requests = 0;
  answerAfterMs = 1500;
  try {
    const [first, second] = await Promise.all([install(browsers, true), install(browsers, true)]);
    assert.ok(first.ok && first.installed, first.message);
    assert.ok(second.ok && second.installed, second.message);
  } finally {
    answerAfterMs = 0;
  }
  assert.equal(requests, 1, "one download: the other found the browser there once it had the folder");
  assert.equal(existsSync(path.join(browsers, "__dirlock")), false, "the lock is let go");
});

test("a browser cut off while it unpacked, without Playwright's complete mark, does not count as installed", async () => {
  const browsers = path.join(dir, "half");
  const { name, marker } = chromiumFolder();
  const program = path.join(browsers, name, programInZip("chromium"));
  await mkdir(path.dirname(program), { recursive: true });
  await writeFile(program, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  assert.equal(await installedIn(browsers), false, "the program alone is half a browser");
  await writeFile(path.join(browsers, name, marker), "");
  assert.equal(await installedIn(browsers), true);
});

test("launchOptions extends Playwright's disabled features with WebRtcHideLocalIpsWithMdns, and fails safe when unreadable", () => {
  const real = disableFeaturesConfig();
  assert.ok(real !== null, "Playwright's _innerDefaultArgs must still return --disable-features= on this playwright-core");
  const opts = launchOptions(false);
  const args = opts.args ?? [];
  assert.ok(args.includes("--webrtc-ip-handling-policy=disable_non_proxied_udp"));
  const features = args.find((arg) => arg.startsWith("--disable-features="))?.slice("--disable-features=".length).split(",") ?? [];
  assert.ok(features.includes("MediaRouter"), "Playwright's MediaRouter disable flag is kept");
  assert.ok(features.includes("WebRtcHideLocalIpsWithMdns"), "mDNS responder is disabled");
  assert.deepEqual(opts.ignoreDefaultArgs, [real.defaultArg]);

  assert.equal(disableFeaturesConfig(() => []), null);
  assert.equal(disableFeaturesConfig(() => { throw new Error("changed"); }), null);
});

test("launched Chromium keeps RTCPeerConnection, emits no ICE candidates, and keeps MediaRouter + mDNS disabled", { skip: NO_BROWSER }, async () => {
  const pageServer = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><p>ok</p>"));
  await new Promise<void>((resolve) => pageServer.listen(0, "127.0.0.1", resolve));
  const browser = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.goto("chrome://version");
    const cmdLine = await page.locator("#command_line").innerText();
    assert.match(cmdLine, /--webrtc-ip-handling-policy=disable_non_proxied_udp/);
    const featureMatches = [...cmdLine.matchAll(/--disable-features=([^\s]+)/g)];
    assert.ok(featureMatches.length >= 1);
    const activeDisabled = featureMatches.at(-1)![1]!.split(",");
    assert.ok(activeDisabled.includes("MediaRouter"), cmdLine);
    assert.ok(activeDisabled.includes("WebRtcHideLocalIpsWithMdns"), cmdLine);

    await page.goto(`http://127.0.0.1:${(pageServer.address() as AddressInfo).port}/`);
    const rtc = await page.evaluate(async () => {
      if (typeof RTCPeerConnection !== "function") return { defined: false, candidates: -1 };
      const pc = new RTCPeerConnection();
      const candidates: string[] = [];
      pc.onicecandidate = (e) => {
        if (e.candidate?.candidate) candidates.push(e.candidate.candidate);
      };
      pc.createDataChannel("probe");
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((r) => setTimeout(r, 400));
      pc.close();
      return { defined: true, candidates: candidates.length };
    });
    assert.deepEqual(rtc, { defined: true, candidates: 0 });
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => pageServer.close(() => resolve()));
  }
});
