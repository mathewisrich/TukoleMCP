import { BrowserMissing, CHROMIUM_SIZE } from "./launch.ts";

/**
 * Tukole's browser, downloaded in the background.
 *
 * The download takes about a minute, and an AI app gives up on a tool call after about a minute (Claude's apps at
 * about 60 seconds). So a tool never waits for it: it starts the download and answers at once, and later calls
 * see how far it got. One download runs at a time. A call while one runs joins it and never starts another into
 * the same folder (launch.ts also locks the folder against other programs).
 */

/** How Tukole's browser is looked for and downloaded. Tests give a stand-in that takes as long as they like. */
export interface ChromiumInstaller {
  installed(): boolean;
  install(progress: (line: string) => void): Promise<void>;
}

/** Where Tukole's browser stands. */
export type BrowserStatus =
  | { state: "ready" }
  /** Not downloaded. `why` says what to do. */
  | { state: "missing"; why: string }
  /** Downloading in the background. `startedNow` when this call started it; `progress` says how far, when known. */
  | { state: "downloading"; startedNow: boolean; progress: string | null }
  /** The last download did not finish. `why` says what happened, in words for the user. */
  | { state: "failed"; why: string };

export interface DownloadOptions {
  installer: ChromiumInstaller;
  /** Why Tukole may not download its browser here, or null when it may. Said as it is. */
  refused: string | null;
  /** What to say when the browser is not downloaded and no download was asked for. */
  missing: string;
  /** Where the details of a failed download go: the server's log. */
  log: (line: string) => void;
}

/** How far a download has got, in plain words, from an installer's progress line; null when the line does not say. */
export function plainProgress(line: string): string | null {
  const percent = /\b(\d{1,3})%/.exec(line)?.[1];
  if (percent !== undefined && Number(percent) <= 100) return `${percent}% done`;
  if (/\b(unpack|extract)/i.test(line)) return "almost done";
  return null;
}

/** The first line of an error, and of what caused it: for the server's log, never for the chat. */
function details(err: unknown): string {
  const first = (value: unknown): string => (value instanceof Error ? (value.stack ?? value.message) : String(value)).split("\n").slice(0, 6).join("\n");
  const cause = err instanceof Error && err.cause !== undefined ? `\ncaused by: ${first(err.cause)}` : "";
  return `${first(err)}${cause}`;
}

interface Running {
  done: Promise<void>;
  progress: string | null;
}

export class BrowserDownload {
  private readonly options: DownloadOptions;
  private running: Running | null = null;
  private failure: string | null = null;

  constructor(options: DownloadOptions) {
    this.options = options;
  }

  /** Where the browser stands. It only looks. */
  status(): BrowserStatus {
    if (this.running) return { state: "downloading", startedNow: false, progress: this.running.progress };
    if (this.options.installer.installed()) return { state: "ready" };
    if (this.failure !== null) return { state: "failed", why: this.failure };
    return { state: "missing", why: this.options.missing };
  }

  /**
   * Starts the download in the background when the browser is missing, again after one that failed, and returns at
   * once. While one runs it joins it. When Tukole may not download here, it says why.
   */
  start(): BrowserStatus {
    const now = this.status();
    if (now.state === "ready" || now.state === "downloading") return now;
    if (this.options.refused !== null) return { state: "missing", why: this.options.refused };
    const run: Running = { done: Promise.resolve(), progress: null };
    this.running = run;
    this.failure = null;
    run.done = this.download(run);
    const after = this.status();
    return after.state === "downloading" ? { ...after, startedNow: true } : after;
  }

  /** Resolves when the download running now has ended, at once when none runs. Tests wait on it; tools never do. */
  settled(): Promise<void> {
    return this.running?.done ?? Promise.resolve();
  }

  private async download(run: Running): Promise<void> {
    try {
      await this.options.installer.install((line) => {
        run.progress = plainProgress(line) ?? run.progress;
      });
      if (!this.options.installer.installed()) throw new Error("the installer finished, but the browser is not where Tukole looks for it");
    } catch (err) {
      // A BrowserMissing is written for the user. Anything else is not, and the user only hears that it stopped.
      this.failure = err instanceof BrowserMissing ? err.message : "The download of Tukole's browser stopped part way. Check the internet connection and try again.";
      this.options.log(`Tukole: the browser download failed: ${details(err)}`);
    } finally {
      if (this.running === run) this.running = null;
    }
  }
}

/** What a tool that needs the browser says when it is not ready: one or two plain sentences. */
export function notReady(status: Exclude<BrowserStatus, { state: "ready" }>): string {
  switch (status.state) {
    case "downloading":
      return status.startedNow
        ? `Tukole needs its own browser for this, so it has started downloading it (${CHROMIUM_SIZE}, one time). That takes about a minute: ask me again then.`
        : `Tukole's browser is still downloading${status.progress ? ` (${status.progress})` : ""}. Ask me again in a minute.`;
    case "failed":
    case "missing":
      return status.why;
  }
}
