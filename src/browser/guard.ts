import type { BrowserContext, Route } from "playwright-core";
import { FORBIDDEN_HOST, hostOf, isLocalHost, RECORDER_HOST, siteOf, WORKDAY_HOST } from "../safety/addresses.ts";

/**
 * What Tukole's browser refuses to load, whatever a page asks for. Install it on a browser context before its first
 * page opens. The context must also block service workers (serviceWorkers: "block"): their requests go round it.
 *
 * - Sites Tukole never visits (LinkedIn, Indeed, Glassdoor, ZipRecruiter), even through an "Apply with LinkedIn"
 *   button, and Workday, whose firewall turns automated visits away.
 * - This machine's own network (a router's admin page, a local service), unless local pages are allowed, which only
 *   the tests do.
 * - Session-replay and form-capture services (RECORDER_HOST), scripts included, so none can read the user's answers
 *   as a form is filled.
 *
 * A WebSocket is not a request these routes see, so none of the above stops one. Playwright's WebSocket routing
 * would, but it swaps the page's own WebSocket for a stand-in and leaves names on the page that bot checks look for,
 * so captchas would take Tukole's browser for a robot. What is left open is narrow: a recorder's script never loads,
 * so it cannot open one, and an https page cannot open an unencrypted one to this machine's network.
 */
export async function guardContext(context: BrowserContext, allowLocal: boolean): Promise<void> {
  await context.route(
    (url) => {
      // Read as the address checks read it, so "www.linkedin.com." or "localhost." is not let through.
      const host = hostOf(url);
      return FORBIDDEN_HOST.test(host) || WORKDAY_HOST.test(host) || (!allowLocal && /^https?:$/.test(url.protocol) && isLocalHost(host));
    },
    (route) => route.abort("blockedbyclient"),
  );
  await blockRecorders(context);
}

/**
 * Stops every request to a session-replay or form-capture service. Only those hosts are stopped: the job system's
 * own scripts and its captcha load as before. The page opened is never stopped itself, and when it is the recorder
 * company's own careers site (PostHog's, LogRocket's), that company's own requests are let through: blocking them
 * would break the page, and they go to the employer the application is for. Other recorders on it are still stopped.
 */
async function blockRecorders(context: BrowserContext): Promise<void> {
  await context.route(
    (url) => RECORDER_HOST.test(hostOf(url)),
    (route: Route) => {
      const request = route.request();
      let own = false;
      try {
        const frame = request.frame();
        const top = hostOf(frame.page().mainFrame().url());
        own = (request.isNavigationRequest() && frame.parentFrame() === null) || (top !== "" && siteOf(top) === siteOf(hostOf(request.url())));
      } catch {
        // A request with no page to tell it by stays stopped.
      }
      return own ? route.fallback() : route.abort("blockedbyclient");
    },
  );
}
