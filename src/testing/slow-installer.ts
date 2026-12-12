import type { ChromiumInstaller } from "../browser/download.ts";

/**
 * A stand-in for the download of Tukole's browser that is as slow as a test wants. The real one takes about a
 * minute; this one runs until the test lets it finish or fail, and reports progress when told to. Nothing is
 * downloaded and nothing reaches the network.
 */
export interface SlowInstaller {
  installer: ChromiumInstaller;
  /** How many downloads were started. */
  calls: () => number;
  /** Reports a progress line, as an installer prints one. */
  say: (line: string) => void;
  /** Ends the download; with false, it ends with no browser to show for it. */
  finish: (andInstall?: boolean) => void;
  fail: (err: unknown) => void;
}

export function slowInstaller(): SlowInstaller {
  let installed = false;
  let calls = 0;
  let progress: (line: string) => void = () => undefined;
  let finish: (andInstall?: boolean) => void = () => undefined;
  let fail: (err: unknown) => void = () => undefined;
  return {
    installer: {
      installed: () => installed,
      install: (told) => {
        calls++;
        progress = told;
        return new Promise<void>((resolve, reject) => {
          finish = (andInstall = true) => {
            installed = andInstall;
            resolve();
          };
          fail = reject;
        });
      },
    },
    calls: () => calls,
    say: (line) => progress(line),
    finish: (andInstall) => finish(andInstall),
    fail: (err) => fail(err),
  };
}
