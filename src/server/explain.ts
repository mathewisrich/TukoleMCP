import { BrowserMissing } from "../browser/launch.ts";
import { NotReadable } from "../safety/addresses.ts";
import { shareableText } from "../safety/privacy.ts";
import { folderProblem } from "./folder-problem.ts";
import { Refusal } from "./refusal.ts";

/**
 * What the user reads when a tool fails, and what goes to the server's log.
 *
 * Tukole's own refusals and the problems a user can fix (a folder it may not write to, its browser not downloaded
 * yet) are written for the user, and pass as they are. Any other error is one Tukole did not expect, and its text
 * is meant for a programmer ("No GlobalWorkerOptions.workerSrc specified"). The chat gets one or two plain
 * sentences instead: what did not work, and what to try next. The error itself goes to standard error, which the
 * app keeps as the server's log, where a bug report can quote it.
 */

/** The words for an error Tukole expects, as they are; null for one it does not expect. */
function expected(err: unknown): string | null {
  if (err instanceof Refusal || err instanceof NotReadable || err instanceof BrowserMissing) return err.message;
  return folderProblem(err);
}

/** All an error says about itself: its name, code and message, and the same for what caused it. */
function said(err: unknown, depth = 0): string {
  if (!(err instanceof Error)) return String(err);
  const { code } = err as { code?: unknown };
  const cause = err.cause !== undefined && depth < 3 ? `\n${said(err.cause, depth + 1)}` : "";
  return `${err.name} ${typeof code === "string" ? code : ""} ${err.message}${cause}`;
}

const BROWSER_CLOSED = /Target page, context or browser has been closed|browser has disconnected|Target closed/i;
const TIMED_OUT = /\bTimeoutError\b|\btimed? ?out\b|\btimeout\b/i;
const NO_CONNECTION =
  /fetch failed|socket hang up|\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR_[A-Z_]+)\b|net::ERR_[A-Z_]+/;

/**
 * One or two plain sentences for a tool's failure. `step` is the tool's title ("Make the resume PDF"), so the
 * user knows what did not work.
 */
export function explain(err: unknown, step?: string): string {
  const plain = expected(err);
  if (plain !== null) return plain;
  const what = step ? `"${step}"` : "that";
  const text = said(err);
  if (BROWSER_CLOSED.test(text)) return `Tukole's browser closed before ${what} finished. Try again, and Tukole will open it again.`;
  if (NO_CONNECTION.test(text)) return `Tukole could not reach the website it needed for ${what}. Check the internet connection, then try again in a minute.`;
  if (TIMED_OUT.test(text)) return `${step ? what : "That"} took too long, so Tukole stopped waiting. Try again in a minute.`;
  return `Something went wrong inside Tukole, so ${what} did not finish. Try once more, and if it fails the same way, try another way or leave this step for now.`;
}

/** At most this many lines of an error go to the log. */
const LOG_LINES = 30;

/**
 * The error as the server's log keeps it: what failed, the error's own words and where in the code it happened.
 * A line that touches a private topic (work authorization, a personal answer) is held back here too: people share
 * logs in bug reports.
 */
export function logEntry(tool: string, err: unknown): string {
  const lines: string[] = [];
  for (let e: unknown = err, depth = 0; e !== undefined && depth < 4; e = e instanceof Error ? e.cause : undefined, depth++) {
    const text = e instanceof Error ? (e.stack ?? `${e.name}: ${e.message}`) : String(e);
    lines.push(...(depth > 0 ? ["caused by:"] : []), ...text.split("\n"));
  }
  return [`Tukole: ${tool} failed:`, ...lines.slice(0, LOG_LINES).map((line) => (/^\s+at /.test(line) ? line : shareableText(line)))].join("\n");
}

/** Writes a line to standard error, which the app keeps as the server's log. Standard output carries only the protocol. */
export const toServerLog = (text: string): void => void process.stderr.write(`${text}\n`);

/**
 * What a tool's failure says to the model and the user. An unexpected failure is also written, in full, to the
 * server's log.
 */
export function failureText(err: unknown, tool: { name: string; title: string }, log: (text: string) => void = toServerLog): string {
  const plain = expected(err);
  if (plain !== null) return plain;
  log(logEntry(tool.name, err));
  return explain(err, tool.title);
}
