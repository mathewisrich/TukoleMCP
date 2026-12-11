import { chromiumInstalled } from "../browser/launch.ts";

/**
 * Tests that drive a real page need Tukole's Chromium. When it is not installed they are skipped with this reason;
 * every other test still runs. Install it once with `npm run browser`, or point TUKOLE_CHROMIUM at a Chromium.
 */
export const NO_BROWSER: string | false = chromiumInstalled()
  ? false
  : "Tukole's Chromium is not installed: run `npm run browser` (or set TUKOLE_CHROMIUM) to run the browser tests";
