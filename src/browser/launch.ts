import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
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

/** About how much room Playwright's Chromium takes on disk once unpacked. */
export const CHROMIUM_SIZE = "about 380 MB";

/** Tukole's browser is not installed, or could not be. Its message says what to do. */
export class BrowserMissing extends Error {}

const ownChromium = (env: NodeJS.ProcessEnv): string | null => {
  const named = env["TUKOLE_CHROMIUM"]?.trim();
  return named ? path.resolve(named) : null;
};

/** The Chromium Tukole starts: the one TUKOLE_CHROMIUM names, or Playwright's own. */
export function chromiumPath(env: NodeJS.ProcessEnv = process.env): string {
  return ownChromium(env) ?? chromium.executablePath();
}

export function chromiumInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  return existsSync(chromiumPath(env));
}

/**
 * How Chromium is started: hidden unless a window is asked for. Playwright's full Chromium serves both (its
 * "chromium" channel), so one download is enough.
 */
export function launchOptions(visible: boolean, env: NodeJS.ProcessEnv = process.env): LaunchOptions {
  const own = ownChromium(env);
  return { headless: !visible, args: [...NO_SCREEN_WAIT], ...(own ? { executablePath: own } : { channel: "chromium" }) };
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

/** playwright-core's own command line, for its browser installer: the copy Tukole loads, so the versions match. */
function playwrightCli(): string {
  const require = createRequire(import.meta.url);
  return path.join(path.dirname(require.resolve("playwright-core/package.json")), "cli.js");
}

/** Terminal colour codes, which the installer writes even into a pipe. */
const stripColours = (text: string): string => text.replace(/\u001b\[[0-9;]*m/g, "");

/**
 * Downloads Playwright's Chromium into Playwright's browsers folder, telling how it goes. Only the full Chromium is
 * fetched (--no-shell): it runs hidden as well as in a window.
 */
export function installChromium(progress: (line: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [playwrightCli(), "install", "--no-shell", "chromium"], { stdio: ["ignore", "pipe", "pipe"] });
    let last = 0;
    const tell = (chunk: Buffer): void => {
      const line = stripColours(chunk.toString()).split(/\r|\n/).map((l) => l.trim()).filter(Boolean).at(-1);
      // Progress bars write many times a second; a line every two seconds is enough.
      if (line && Date.now() - last > 2000) {
        last = Date.now();
        progress(line.slice(0, 160));
      }
    };
    child.stdout.on("data", tell);
    child.stderr.on("data", tell);
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new BrowserMissing(`The Chromium download stopped (exit ${code}). Try again, or run: node "${playwrightCli()}" install --no-shell chromium`)),
    );
  });
}
