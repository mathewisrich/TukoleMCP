/**
 * The Node.js check that runs before anything else loads. Tukole needs a recent Node (its database is Node's own
 * SQLite), and on an older one the first sign would be a stack trace about a missing built-in module. This says it
 * in one sentence instead, with what to do.
 *
 * It imports nothing, so it runs on any Node old enough to load an ES module.
 */

const parts = (version: string): number[] => (version.match(/\d+/g) ?? []).slice(0, 3).map(Number);

/** The lowest version a range such as ">=22.13.0" allows. */
export function lowestAllowed(range: string): string {
  const [major = 0, minor = 0, patch = 0] = parts(range);
  return `${major}.${minor}.${patch}`;
}

/** A plain message when `current` is older than what `range` allows, else null. */
export function nodeTooOld(current: string, range: string): string | null {
  const wanted = parts(lowestAllowed(range));
  const have = parts(current);
  for (let i = 0; i < 3; i++) {
    const a = have[i] ?? 0;
    const b = wanted[i] ?? 0;
    if (a > b) return null;
    if (a < b) {
      return `Tukole needs Node.js ${lowestAllowed(range)} or newer, and this computer has ${current.replace(/^v/, "")}. Install the LTS version from https://nodejs.org, then quit and reopen your AI app (or run the command again).`;
    }
  }
  return null;
}
