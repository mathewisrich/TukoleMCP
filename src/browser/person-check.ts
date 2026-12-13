// page.evaluate() below runs inside the page, so this file needs the browser's types.
/// <reference lib="dom" />
import type { Page } from "playwright-core";

/**
 * The checks a site uses to tell a person from a program: reCAPTCHA, hCaptcha, Cloudflare Turnstile and the
 * like. Tukole only looks for them, so the user can be told which one is theirs to clear. It never ticks,
 * solves, skips or works around one, and nothing here clicks.
 */

export type PersonCheckKind = "recaptcha" | "hcaptcha" | "turnstile" | "arkose" | "datadome" | "cloudflare" | "perimeterx" | "awswaf";

export interface PersonCheck {
  kind: PersonCheckKind;
  /** checkbox: an "I am not a robot" box the person ticks. puzzle: a picture puzzle showing now. invisible: the site checks by itself when the form is sent. */
  shows: "checkbox" | "puzzle" | "invisible";
  /** The site's answer is already in the form: the person has cleared it. */
  cleared: boolean;
}

const NAMES: Record<PersonCheckKind, string> = {
  recaptcha: "reCAPTCHA",
  hcaptcha: "hCaptcha",
  turnstile: "Cloudflare Turnstile",
  arkose: "Arkose",
  datadome: "DataDome",
  cloudflare: "Cloudflare",
  perimeterx: "PerimeterX",
  awswaf: "AWS WAF",
};

/** What one frame of the page is, from its address and whether it is drawn. Null when it is not a person check. */
export function classifyFrame(url: string, visible: boolean): Omit<PersonCheck, "cleared"> | null {
  if (/recaptcha\/(?:api2|enterprise)\//i.test(url)) {
    // The puzzle frame is always on the page, hidden until the site asks for it.
    if (/\/bframe\b/i.test(url)) return visible ? { kind: "recaptcha", shows: "puzzle" } : null;
    return /size=invisible/i.test(url) || !visible ? { kind: "recaptcha", shows: "invisible" } : { kind: "recaptcha", shows: "checkbox" };
  }
  if (/hcaptcha\.com\/captcha/i.test(url)) {
    if (/frame=challenge/i.test(url)) return visible ? { kind: "hcaptcha", shows: "puzzle" } : null;
    return /size=invisible/i.test(url) || !visible ? { kind: "hcaptcha", shows: "invisible" } : { kind: "hcaptcha", shows: "checkbox" };
  }
  if (/challenges\.cloudflare\.com/i.test(url)) return { kind: "turnstile", shows: visible ? "checkbox" : "invisible" };
  if (/\/cdn-cgi\/challenge-platform\//i.test(url)) return visible ? { kind: "cloudflare", shows: "puzzle" } : null;
  if (/arkoselabs|funcaptcha/i.test(url)) return visible ? { kind: "arkose", shows: "puzzle" } : null;
  if (/captcha-delivery\.com/i.test(url)) return visible ? { kind: "datadome", shows: "puzzle" } : null;
  if (/(?:^|\.)px-cdn\.net|perimeterx|px-captcha/i.test(url)) return visible ? { kind: "perimeterx", shows: "puzzle" } : null;
  if (/awswaf\.com/i.test(url)) return visible ? { kind: "awswaf", shows: "puzzle" } : null;
  return null;
}

const WEIGHT = { puzzle: 3, checkbox: 2, invisible: 1 } as const;

/** One entry for each kind of check, the most demanding way it shows. */
export function mergeChecks(found: readonly Omit<PersonCheck, "cleared">[], cleared: ReadonlySet<PersonCheckKind>): PersonCheck[] {
  const best = new Map<PersonCheckKind, Omit<PersonCheck, "cleared">>();
  for (const check of found) {
    const before = best.get(check.kind);
    if (!before || WEIGHT[check.shows] > WEIGHT[before.shows]) best.set(check.kind, check);
  }
  return [...best.values()].map((check) => ({ ...check, cleared: cleared.has(check.kind) }));
}

/** The checks the person must clear themselves before the form can go in. */
export function mustClear(checks: readonly PersonCheck[]): PersonCheck[] {
  return checks.filter((c) => c.shows !== "invisible" && !c.cleared);
}

/** One plain line for the person about a check. */
export function describeCheck(check: PersonCheck): string {
  const name = NAMES[check.kind];
  if (check.cleared) return `${name}: already cleared by you`;
  if (check.shows === "puzzle") return `${name}: a picture puzzle is showing; you solve it in Tukole's window. Tukole never solves it.`;
  if (check.shows === "checkbox") return `${name}: an "I am not a robot" box; you tick it in Tukole's window before submitting. Tukole never ticks it.`;
  return `${name}: checks in the background when the form is sent; if it then shows a puzzle, you solve it in the window`;
}

/** Looks at every frame of a page for person checks. Reads only; clicks nothing. */
export async function personChecks(page: Page): Promise<PersonCheck[]> {
  const found: Omit<PersonCheck, "cleared">[] = [];
  const cleared = new Set<PersonCheckKind>();
  for (const frame of page.frames()) {
    const kind = classifyFrame(frame.url(), await frame.frameElement().then((el) => el.isVisible()).catch(() => false));
    if (kind) {
      found.push(kind);
      continue;
    }
    // The page that holds a check keeps its answer in a hidden box once the person has cleared it.
    const marks = await frame
      .evaluate(() => {
        const deepAll = (n: ParentNode, sel: string): Element[] => {
          const out: Element[] = [];
          const walk = (node: ParentNode): void => {
            for (const el of Array.from(node.children)) {
              if (el.matches(sel)) out.push(el);
              if (el.shadowRoot) walk(el.shadowRoot);
              walk(el);
            }
          };
          walk(n);
          return out;
        };
        const value = (selector: string): boolean => deepAll(document, selector).some((el) => ((el as HTMLInputElement).value ?? "").trim() !== "");
        const has = (selector: string): boolean => deepAll(document, selector).length > 0;
        const shown = (selector: string): boolean =>
          deepAll(document, selector).some((el) => {
            const cs = getComputedStyle(el);
            if (cs.display === "none" || cs.visibility === "hidden" || el.hasAttribute("hidden")) return false;
            const rect = el.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });
        return {
          recaptcha: { markup: has(".g-recaptcha, script[src*='recaptcha/api.js'], script[src*='recaptcha/enterprise.js'], .grecaptcha-badge"), token: value("textarea[name='g-recaptcha-response']") },
          hcaptcha: { markup: has(".h-captcha, script[src*='hcaptcha.com']"), token: value("textarea[name='h-captcha-response']") },
          turnstile: { markup: has(".cf-turnstile, script[src*='challenges.cloudflare.com']"), token: value("input[name='cf-turnstile-response']") },
          walls: {
            // Only visible on-screen challenges count; quiet DataDome/PerimeterX/AWS WAF script tags on normal pages do not.
            datadome: shown("iframe[src*='captcha-delivery.com'], #datadome"),
            cloudflare:
              (/^just a moment/i.test(document.title.trim()) &&
                (has("form#challenge-form") || shown("#cf-challenge-running, #challenge-stage, .cf-browser-verification"))) ||
              has("form#challenge-form[action*='__cf_chl']") ||
              shown("#cf-challenge-running, #challenge-stage"),
            perimeterx: shown("#px-captcha, [class*='px-captcha']"),
            awswaf: shown("aws-waf-captcha, #amzn-captcha-verify-button, iframe[src*='awswaf.com']"),
          },
        };
      })
      .catch(() => null);
    if (!marks) continue;
    for (const kind of ["recaptcha", "hcaptcha", "turnstile"] as const) {
      if (marks[kind].token) cleared.add(kind);
      // Markup with no frame drawn yet: the site will check when the form is sent.
      if (marks[kind].markup) found.push({ kind, shows: "invisible" });
    }
    for (const kind of ["datadome", "cloudflare", "perimeterx", "awswaf"] as const) {
      if (marks.walls[kind]) found.push({ kind, shows: "puzzle" });
    }
  }
  return mergeChecks(found, cleared);
}
