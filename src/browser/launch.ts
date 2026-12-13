import { spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, type Browser, type LaunchOptions } from "playwright-core";

/**
 * Tukole's own Chromium. By default it is the Chromium build Playwright is tested with, downloaded once into
 * Playwright's own browsers folder (on a Mac ~/Library/Caches/ms-playwright, on Linux ~/.cache/ms-playwright, on
 * Windows %LOCALAPPDATA%\ms-playwright, or wherever PLAYWRIGHT_BROWSERS_PATH says). TUKOLE_CHROMIUM names another
 * Chromium to start instead. Either way it starts with a fresh, empty profile of its own: the user's installed
 * browser, its profile, its cookies and its logins are never used.
 */

/**
 * By default Chromium waits for the screen's refresh before it draws a frame. When a laptop's screen is asleep or
 * locked no refresh comes, and every click and screenshot hangs. These two options let it draw without a screen.
 */
const NO_SCREEN_WAIT = ["--disable-frame-rate-limit", "--disable-gpu-vsync"];

/**
 * Stops WebRTC from probing local network interfaces or binding mDNS multicast sockets (UDP :5353), which triggers
 * macOS's local-network permission prompt under the MCP host app without breaking pages that check for
 * RTCPeerConnection.
 */
const NO_WEBRTC_LOCAL_PROBE = "--webrtc-ip-handling-policy=disable_non_proxied_udp";
const WEBRTC_MDNS_FEATURE = "WebRtcHideLocalIpsWithMdns";

let cachedDisableFeatures: { arg: string; defaultArg: string } | null | undefined;

/** Reads Playwright's Chromium default args via its private _innerDefaultArgs helper. */
function playwrightDefaultArgs(): string[] | undefined {
  const bundle = require("playwright-core/lib/coreBundle") as {
    server?: {
      createPlaywright(options: { sdkLanguage: string }): {
        chromium?: { _innerDefaultArgs?(options: Record<string, unknown>): string[] };
      };
    };
  };
  return bundle.server?.createPlaywright({ sdkLanguage: "javascript" }).chromium?._innerDefaultArgs?.({});
}

export function disableFeaturesConfig(readArgs: () => string[] | undefined = playwrightDefaultArgs): { arg: string; defaultArg: string } | null {
  const useCache = readArgs === playwrightDefaultArgs;
  if (useCache && cachedDisableFeatures !== undefined) return cachedDisableFeatures;
  let result: { arg: string; defaultArg: string } | null = null;
  try {
    // Uses Playwright's private _innerDefaultArgs() so disabling WebRtcHideLocalIpsWithMdns extends its --disable-features list rather than replacing it.
    const defaultArg = readArgs()?.find((arg) => arg.startsWith("--disable-features="));
    if (defaultArg) {
      const features = defaultArg.slice("--disable-features=".length).split(",").filter(Boolean);
      if (!features.includes(WEBRTC_MDNS_FEATURE)) features.push(WEBRTC_MDNS_FEATURE);
      result = { arg: `--disable-features=${features.join(",")}`, defaultArg };
    }
  } catch {
    // If Playwright removes or changes _innerDefaultArgs, return null so launchOptions leaves Playwright's defaults untouched.
  }
  if (useCache) cachedDisableFeatures = result;
  return result;
}

/** About how much room Playwright's Chromium takes on disk once unpacked. */
export const CHROMIUM_SIZE = "about 380 MB";

/** Tukole's browser is not installed, or could not be. Its message says what to do. */
export class BrowserMissing extends Error {}

const ownChromium = (env: NodeJS.ProcessEnv): string | null => {
  const named = env["TUKOLE_CHROMIUM"]?.trim();
  return named ? path.resolve(named) : null;
};

/**
 * Whether Tukole's Chromium is there to start. Playwright's own build counts only once it is marked complete: a
 * download cut off while it unpacked (the app closed part way) leaves the program without that mark, and it would
 * not start.
 */
export function chromiumInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  const own = ownChromium(env);
  return own ? existsSync(own) : chromiumBuild()?.complete === true;
}

/**
 * How Chromium is started: hidden unless a window is asked for. Playwright's full Chromium serves both (its
 * "chromium" channel), so one download is enough.
 */
export function launchOptions(visible: boolean, env: NodeJS.ProcessEnv = process.env): LaunchOptions {
  const own = ownChromium(env);
  const features = disableFeaturesConfig();
  return {
    headless: !visible,
    args: [...NO_SCREEN_WAIT, NO_WEBRTC_LOCAL_PROBE, ...(features ? [features.arg] : [])],
    ...(features ? { ignoreDefaultArgs: [features.defaultArg] } : {}),
    ...(own ? { executablePath: own } : { channel: "chromium" }),
  };
}

/** Why Chromium cannot be started, and what to do about it. */
export function browserMissing(env: NodeJS.ProcessEnv = process.env): BrowserMissing {
  const own = ownChromium(env);
  return new BrowserMissing(
    own
      ? `TUKOLE_CHROMIUM names ${own}, and there is no browser there.`
      : `Tukole's browser is not installed. Run the setup tool with install_browser: true to download it (${CHROMIUM_SIZE} on disk, once).`,
  );
}

/** Starts Tukole's Chromium. Throws BrowserMissing, with what to do, when it is not installed. */
export async function launchChromium(visible = false, env: NodeJS.ProcessEnv = process.env): Promise<Browser> {
  if (!chromiumInstalled(env)) throw browserMissing(env);
  return chromium.launch(launchOptions(visible, env));
}

const require = createRequire(import.meta.url);

/** playwright-core's own folder: the copy Tukole loads, with its installer and its list of browser builds. */
const PLAYWRIGHT_DIR = path.dirname(require.resolve("playwright-core/package.json"));

/** playwright-core's own command line, for its browser installer. */
const PLAYWRIGHT_CLI = path.join(PLAYWRIGHT_DIR, "cli.js");

/** The parts of playwright-core's installer that say where its Chromium build comes from and where it goes. */
interface PlaywrightInstaller {
  registry: {
    registry: { findExecutable(name: "chromium"): { directory?: string; executablePath(): string | undefined; downloadURLs?: string[] } | undefined };
    registryDirectory: string;
    browserDirectoryToMarkerFilePath(directory: string): string;
  };
  utils: {
    extractZip(zip: string, options: { dir: string }): Promise<void>;
    calculateSha1(text: string): string;
    lock(file: string, options: { retries: { retries: number; factor: number }; lockfilePath: string; onCompromised: (err: Error) => void }): Promise<() => Promise<void>>;
  };
  getUserAgent(): string;
}

const playwrightInstaller = (): PlaywrightInstaller => require("playwright-core/lib/coreBundle") as PlaywrightInstaller;

/** Where Playwright's Chromium build goes, and whether it is there and marked complete. */
function chromiumBuild(): { directory: string; executable: string; marker: string; complete: boolean } | null {
  const { registry } = playwrightInstaller();
  const build = registry.registry.findExecutable("chromium");
  const directory = build?.directory;
  const executable = build?.executablePath();
  if (!directory || !executable) return null;
  const marker = registry.browserDirectoryToMarkerFilePath(directory);
  return { directory, executable, marker, complete: existsSync(executable) && existsSync(marker) };
}

/** Progress bars write many times a second; a line every two seconds is enough. */
const PROGRESS_EVERY_MS = 2000;

/**
 * Downloads Playwright's Chromium into Playwright's browsers folder, telling how it goes. Only the full Chromium is
 * fetched: it runs hidden as well as in a window.
 *
 * On Node this runs Playwright's own installer with the same Node. That installer starts a second Node process of
 * its own, which Claude Desktop's built-in Node cannot do: it is Electron, its process.execPath is the Claude app,
 * and the app refuses to be started as Node, with or without ELECTRON_RUN_AS_NODE. So under Electron, Tukole
 * downloads the same build from the same addresses into the same folder itself, in this process.
 */
export function installChromium(progress: (line: string) => void): Promise<void> {
  return process.versions.electron ? downloadChromium(progress) : runPlaywrightInstaller(progress);
}

/** Terminal colour codes, which the installer writes even into a pipe. */
const stripColours = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, "");

/** Playwright's installer, run with the Node that runs Tukole. It also keeps two downloads from colliding. */
function runPlaywrightInstaller(progress: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PLAYWRIGHT_CLI, "install", "--no-shell", "chromium"], { stdio: ["ignore", "pipe", "pipe"] });
    let last = 0;
    let said = "";
    const tell = (chunk: Buffer): void => {
      const line = stripColours(chunk.toString()).split(/\r|\n/).map((l) => l.trim()).filter(Boolean).at(-1);
      if (line) said = line.slice(0, 300);
      if (line && Date.now() - last > PROGRESS_EVERY_MS) {
        last = Date.now();
        progress(line.slice(0, 160));
      }
    };
    child.stdout.on("data", tell);
    child.stderr.on("data", tell);
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : // What the installer said last goes with the error, for the server's log; the message is for the user.
          reject(new BrowserMissing(`The download of Tukole's browser stopped before it finished. ${TRY_AGAIN}`, { cause: `Playwright's installer ended with code ${code}: ${said}` })),
    );
  });
}

/** A download is tried this many times, and given up when no byte comes for this long. */
const DOWNLOAD_ATTEMPTS = 3;
const STALL_MS = 60_000;

/** What a failed download tells the user to do. */
const TRY_AGAIN = "Check the internet connection and try again.";

/**
 * How long a download waits for another one into the same folder to finish: Playwright's own installer waits up to
 * about ten minutes, with these steps.
 */
const LOCK_RETRIES = { retries: 20, factor: 1.27579 };

const megabytes = (bytes: number): string => `${Math.round(bytes / 1_000_000)} MB`;

/**
 * Playwright's Chromium, downloaded in this process the way Playwright's installer does it: from the same
 * addresses (PLAYWRIGHT_DOWNLOAD_HOST included), unpacked into the same folder, and marked complete and in use with
 * the same files, so Playwright launches it and its own installer leaves it alone.
 *
 * It holds the same lock on the browsers folder as Playwright's installer, so it never unpacks into a folder that
 * another download (Playwright's, or another copy of Tukole's) is writing to. Once it has the lock, a browser that
 * the other download finished is kept as it is.
 */
async function downloadChromium(progress: (line: string) => void): Promise<void> {
  const playwright = playwrightInstaller();
  const { registry, utils } = playwright;
  const build = chromiumBuild();
  const urls = registry.registry.findExecutable("chromium")?.downloadURLs ?? [];
  if (!build || urls.length === 0) throw new BrowserMissing(`Playwright has no Chromium download for this computer (${process.platform} ${process.arch}).`);
  const { directory, executable, marker } = build;
  let release: (() => Promise<void>) | null = null;
  const work = await mkdtemp(path.join(os.tmpdir(), "tukole-chromium-"));
  try {
    await mkdir(registry.registryDirectory, { recursive: true });
    release = await utils
      .lock(registry.registryDirectory, {
        retries: LOCK_RETRIES,
        lockfilePath: path.join(registry.registryDirectory, "__dirlock"),
        // Playwright's installer throws here, which in a server would stop it. A lock found stale only means a
        // sleeping computer was slow to renew it, and the download goes on.
        onCompromised: () => undefined,
      })
      .catch((err: unknown) => {
        throw new BrowserMissing("Another download of the same browser is still running on this computer. Try again in a few minutes.", { cause: err });
      });
    if (existsSync(executable) && existsSync(marker)) return;
    const zip = path.join(work, "chromium.zip");
    await fetchWithRetries(urls, zip, playwright.getUserAgent(), progress);
    progress("unpacking Chromium");
    await rm(directory, { recursive: true, force: true });
    try {
      await utils.extractZip(zip, { dir: directory });
      await chmod(executable, 0o755);
      await writeFile(marker, "");
    } catch (err) {
      // Half a browser is no browser: the next try starts clean.
      await rm(directory, { recursive: true, force: true });
      throw err;
    }
    // Playwright's installer deletes the builds that no copy of playwright-core has listed here as its own.
    const links = path.join(registry.registryDirectory, ".links");
    await mkdir(links, { recursive: true });
    await writeFile(path.join(links, utils.calculateSha1(PLAYWRIGHT_DIR)), PLAYWRIGHT_DIR);
  } catch (err) {
    if (err instanceof BrowserMissing) throw err;
    const why = err instanceof Error ? err.message.split("\n")[0] : String(err);
    throw new BrowserMissing(`The download of Tukole's browser did not finish (${why}). ${TRY_AGAIN}`, { cause: err });
  } finally {
    await release?.().catch(() => undefined);
    await rm(work, { recursive: true, force: true });
  }
}

/** Downloads from each address in turn, waiting a little longer before each new try so a busy server gets a rest. */
async function fetchWithRetries(urls: string[], file: string, userAgent: string, progress: (line: string) => void): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchToFile(urls[(attempt - 1) % urls.length]!, file, userAgent, progress);
    } catch (err) {
      if (attempt >= DOWNLOAD_ATTEMPTS) throw err;
      await sleep(1000 * attempt);
    }
  }
}

async function fetchToFile(url: string, file: string, userAgent: string, progress: (line: string) => void): Promise<void> {
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(new Error(`no data for ${STALL_MS / 1000} seconds`)), STALL_MS);
  try {
    // The file as it is, as Playwright's installer asks for it, so its stated length is the length that arrives.
    const response = await fetch(url, { headers: { "user-agent": userAgent, "accept-encoding": "identity" }, signal: stalled.signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`the server answered ${response.status}`);
    }
    const total = Number(response.headers.get("content-length")) || 0;
    let received = 0;
    let told = 0;
    const count = new Transform({
      transform(chunk: Buffer, _encoding, next) {
        received += chunk.length;
        timer.refresh();
        if (Date.now() - told > PROGRESS_EVERY_MS) {
          told = Date.now();
          progress(total > 0 ? `downloading Chromium: ${Math.floor((received * 100) / total)}% of ${megabytes(total)}` : `downloading Chromium: ${megabytes(received)}`);
        }
        next(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as ReadableStream<Uint8Array>), count, createWriteStream(file));
    if (total > 0 && received !== total) throw new Error(`it stopped at ${megabytes(received)} of ${megabytes(total)}`);
  } finally {
    clearTimeout(timer);
  }
}
