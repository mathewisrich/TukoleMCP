// page.evaluate() below runs inside the page, so this file needs the browser's types.
/// <reference lib="dom" />
import { rm } from "node:fs/promises";
import path from "node:path";
import type { Browser, BrowserContext, Page, Request as WireRequest } from "playwright-core";
import { checkAddress, WORKDAY_HOST } from "../safety/addresses.ts";
import { showsPrivate, touchesProtectedTopic } from "../safety/privacy.ts";
import { looksSubmitted, saysReceipt } from "./confirmation.ts";
import { chooserFor, fillForm, jobSystemAt, type FilledField } from "./fill.ts";
import {
  choicesOf,
  fillText,
  findWayIn,
  hasClosedShadowRoot,
  holdingSubmits,
  searchPick,
  pickOption,
  readFields,
  refuseCookies,
  sendButton,
  sendsAForm,
  unanswered,
  valuesOf,
  type FormRoot,
  type WayIn,
} from "./forms.ts";
import { guardContext } from "./guard.ts";
import { BrowserDownload, notReady, type BrowserStatus, type ChromiumInstaller } from "./download.ts";
import { BrowserMissing, browserMissing, chromiumInstalled, installChromium, launchChromium } from "./launch.ts";
import {
  applyWords,
  CHOICE_KINDS,
  PAY_WORDS as PAY,
  chooseOption,
  placeChoice,
  searchTextsFor,
  fieldFor,
  isPasswordField,
  isPrivateAsk,
  isPrivateChoice,
  isPersonCheck,
  isPrivateQuestion,
  jobInUS,
  KEPT_EMPTY,
  keptEmpty,
  looksLikeApplication,
  PASSWORD_LEFT,
  PERSON_CHECK_LEFT,
  planField,
  resumeField,
  tickedBy,
  tickLists,
  type FormField,
} from "./match.ts";
import { describeCheck, mustClear, personChecks, type PersonCheck } from "./person-check.ts";
import { describeSend, heldSends } from "./send-hold.ts";
import { escapeRegExp } from "../strings.ts";

/**
 * Application forms in Tukole's own Chromium (launch.ts): downloaded on first
 * use, shown by default, and closed when the server stops. The
 * user's own browser is never touched. Pages on LinkedIn, Indeed, Glassdoor,
 * ZipRecruiter and Workday are blocked inside it, even when a form tries to
 * load them, and so are session-replay and form-capture scripts (guard.ts).
 *
 * Filling types the user's saved answers into a form and stops. The form's own
 * submit button is pressed only by `submit`, once, and only after the MCP has
 * checked the user's own words. Nothing here ever ticks, solves or skips an
 * "I am not a robot" check.
 */

const FORM_WAIT_MS = 12_000;
const POLL_MS = 500;
const NAVIGATION_TIMEOUT_MS = 30_000;
const SUBMIT_WAIT_MS = 25_000;
const TYPED_KINDS = new Set(["text", "email", "tel", "url", "textarea", "prefilled", "number", "date"]);
/** Choices that only a work-authorization or personal question offers: a race, a gender, a veteran or disability status. */
const PRIVATE_CHOICES =
  /\b(white|asian|black|african american|native hawaiian|pacific islander|american indian|alaska native|two or more races|hispanic|latin[oax]|male|female|man|woman|non-?binary|transgender|veteran|disabilit\w*|citizen\w*|green card|permanent resident)\b/i;
const OWN_ONLY = "this one comes only from the user's own saved answers in facts.md (Private: form answers); they change it there, then the form is filled again";
/** Why an answer from the chat that itself says something private is not put in. */
const PRIVATE_VALUE =
  "the answer itself says something about work authorization, citizenship, a visa or sponsorship, or a personal matter (gender, race, veteran or disability status); Tukole never types such words from the chat. The user writes them into the form themselves, in Tukole's window, if they want them there";
/** Pay words, wherever they are in a text. */
const PAY_WORDS = new RegExp(PAY.source, "gi");
/** A plain statement about oneself in a private matter's words ("I am a woman", "I'm Asian", "I served in the Army"). */
const OWN_STATEMENT =
  /\b(?:i am|i'm|i’m|im|i identify as|identify as)\s+(?:an?\s+)?(?:[\w-]+\s+){0,2}?(?:man|woman|male|female|non-?binary|transgender|white|caucasian|asian|black|african american|hispanic|latin[oaxe]|indigenous|native american|middle eastern|pacific islander|veteran|disabled|citizen|permanent resident)\b|\bserved in the (?:u\.?\s?s\.?\s)?(?:army|navy|air force|marines?|marine corps|coast guard|national guard|space force|military|armed forces|reserves?)\b/i;

/**
 * A status fact said in words the protected-topic test does not know: a visa class ("I'm on a TN"), DACA, a petition,
 * a lawful resident or US national, pronouns ("She/her"), time in the forces ("I was in the Marines"), a wheelchair.
 */
const STATUS_FACT = new RegExp(
  [
    String.raw`\b(?:on|have|hold|holding|under|with) an? (?:TN|H-?1B|H-?4|L-?1[AB]?|O-?1|E-?3|F-?1|J-?1|EAD|OPT|CPT)\b|\bDACA\b|\bTPS\b`,
    String.raw`\bpetition\b|\blawful(?:ly)? (?:permanent )?resident\b|\bresident alien\b|\b(?:u\.?\s?s\.?|us|american|united states) national\b`,
    String.raw`^(?:she|he|they)\s*/\s*(?:her|him|them)\b`,
    String.raw`\b(?:i was|i've been|i’ve been|i have been|i spent [\w-]+ years?) in the (?:u\.?\s?s\.?\s)?(?:army|navy|air force|marines?|marine corps|coast guard|national guard|space force|military|armed forces|reserves?)\b`,
    String.raw`\b(?:i use|i need|i rely on|i'm in|i am in) (?:a |an )?(?:wheelchair|screen reader|hearing aids?|service (?:dog|animal))\b`,
  ].join("|"),
  "i",
);
/** Ordinary phrases with a protected topic's word in them: "veteran engineer", "race bikes", "visa-free", "black-box". */
const NOT_A_STATUS =
  /\bveteran of (?:the )?(?:[\w-]+ ){0,3}(?:industry|space|field|world|scene|team|market)\b|\b[\w-]+-year veteran\b|\bveteran (?:engineer|developer|designer|leader|manager|founder|programmer|marketer|operator|investor|recruiter|researcher)s?\b|\brac(?:e|ed|ing) (?:bikes?|cars?|horses?|boats?|conditions?)\b|\bvisa-free\b|\bgithub sponsors?\b|\bopen[- ]source sponsorship\b|\b(?:black|white|grey|gray)-box\b/gi;

/**
 * Whether an answer given in the chat itself says something private: what the protected-topic test catches
 * (citizenship, a visa, sponsorship, veteran status, a disability), a short answer that is itself a private choice
 * ("Female", "Asian"), or a statement about oneself in those words. Such an answer is never typed or picked from the
 * chat, whatever the box asks. Pay is not private here.
 */
export function privateAnswer(answer: string): boolean {
  const said = answer.replace(PAY_WORDS, " ").replace(/\s+/g, " ").trim();
  if (STATUS_FACT.test(said)) return true;
  const plain = said.replace(NOT_A_STATUS, " ").replace(/\s+/g, " ").trim();
  return OWN_STATEMENT.test(plain) || touchesProtectedTopic(plain) || (plain.length <= 40 && plain !== "" && isPrivateChoice(plain));
}

/**
 * Whether a question, or the choices it offers, is about work authorization or a personal matter. Pay is not.
 * Three readings count: the question's own words (match.ts), the privacy rules' protected topics, and choices
 * that only such a question offers ("Caucasian", "Middle Eastern", "Genderqueer").
 */
export function privateAsk(question: string, options: readonly string[] = []): boolean {
  const asked = question.replace(PAY, " ");
  return (
    isPrivateQuestion(asked) ||
    touchesProtectedTopic(asked) ||
    isPrivateAsk(asked, options) ||
    options.filter((o) => PRIVATE_CHOICES.test(o) || isPrivateQuestion(o) || touchesProtectedTopic(o)).length >= 2
  );
}

const lines = (text: string): string[] => text.split(/\n+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);

/** Of one frame's text, enough to hold any posting or form. */
const PAGE_TEXT_CHARS = 400_000;

/**
 * What a page says, one text per frame, hidden text included: what the user's words are compared with before a
 * submit, so a line planted on the page and handed on as theirs is told apart. The text of its scripts and styles
 * is left out: a page's inline data can be longer than all its words, and would crowd them out.
 */
async function pageTexts(page: Page): Promise<string[]> {
  return Promise.all(
    page.frames().map((frame) =>
      frame
        .evaluate(() => {
          const said: string[] = [];
          const walkText = (rootNode: Node): void => {
            const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT, {
              acceptNode: (node) => (node.parentElement?.closest("script, style, noscript") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
            });
            for (let node = walker.nextNode(); node; node = walker.nextNode()) said.push(node.textContent ?? "");
            if ("querySelectorAll" in rootNode) {
              for (const el of Array.from((rootNode as ParentNode).querySelectorAll("*"))) {
                if (el.shadowRoot) walkText(el.shadowRoot);
              }
            }
          };
          walkText(document.documentElement);
          return `${document.body?.innerText ?? ""}\n${said.join("")}`;
        })
        .then((text) => text.slice(0, PAGE_TEXT_CHARS), () => ""),
    ),
  );
}

// ------------------------------------------------------------------ the way into a form

/** What a way in that findWayIn marked is: a tab that shows a panel of the page, a link, or a button to press. */
type WayKind = "tab" | "link" | "button";

interface MarkedWay {
  mark: string;
  words: string;
  kind: WayKind;
  /** Where a link goes, when it is followed by its address (findWayIn's rule: https, and not a jump down the page). */
  href: string | null;
  /** Where a link points, as the page wrote it (made whole), whether it is followed or pressed. */
  points: string | null;
}

/** Every way in findWayIn marked on this frame, with its kind. */
async function markedWays(root: FormRoot): Promise<MarkedWay[]> {
  const rows = await root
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
      return deepAll(document, "[data-tukole-way]").map((el) => ({
        mark: el.getAttribute("data-tukole-way") ?? "",
        words: ((el as HTMLElement).innerText || el.getAttribute("aria-label") || (el as HTMLInputElement).value || "").replace(/\s+/g, " ").trim(),
        tab: el.getAttribute("role") === "tab",
        href: el instanceof HTMLAnchorElement && el.hasAttribute("href") ? el.href : null,
      }));
    })
    .catch(() => []);
  return rows.map((row) => ({
    mark: row.mark,
    words: row.words,
    kind: row.tab ? "tab" : row.href !== null ? "link" : "button",
    href: row.href && /^https:\/\//i.test(row.href) && !row.href.includes("#") ? row.href : null,
    points: row.href,
  }));
}

/**
 * Whether the marked element is a button inside a form that asks for answers (a file, or two or more boxes): that
 * form's own send button, whatever its type. Kula's "Apply for this position" under its questions is a
 * type="button" that sends the form by script, which sendsAForm cannot see. A link that is pressed (one that runs
 * a script or jumps down the page) is judged the same way: inside such a form it can send it too. Only a tab is
 * never one.
 */
async function buttonOfAForm(root: FormRoot, mark: string): Promise<boolean> {
  return root
    .locator(`[data-tukole-way="${mark}"]`)
    .first()
    .evaluate((el) => {
      if (el.getAttribute("role") === "tab") return false;
      const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
      const closestDeep = (c: Element | null, sel: string): Element | null => {
        for (let cur = c; cur; cur = hostUp(cur)) if (cur.matches(sel)) return cur;
        return null;
      };
      const deepAll = (n: ParentNode, sel: string): Element[] => {
        const out: Element[] = [];
        const walk = (node: ParentNode): void => {
          for (const ch of Array.from(node.children)) {
            if (ch.matches(sel)) out.push(ch);
            if (ch.shadowRoot) walk(ch.shadowRoot);
            walk(ch);
          }
        };
        walk(n);
        return out;
      };
      const form = (el as HTMLButtonElement).form ?? closestDeep(el, "form");
      if (!form) return false;
      const asks = deepAll(form, "input, textarea, select").filter(
        (box) => box.tagName !== "INPUT" || !["hidden", "submit", "button", "image", "reset"].includes((box as HTMLInputElement).type),
      );
      return asks.length >= 2 || asks.some((box) => (box as HTMLInputElement).type === "file");
    })
    .catch(() => true);
}

/** A way into the form found on one frame, or the words of a send button that was not taken for one. */
type WayFound = { way: WayIn; kind: WayKind } | { refused: string };

/** Words as a way in is known by, to tell whether it was refused or already pressed. */
const plainWords = (words: string): string => words.replace(/\s+/g, " ").trim().toLowerCase();
/** An address without its query, its #part or a closing slash: what a link under a posting's address starts with. */
const bareAddress = (url: string): string => (url.split(/[?#]/)[0] ?? "").replace(/\/+$/, "");
/** How a way in already pressed on a frame is remembered: pressing it again where it led nowhere is not tried. */
const pressedKey = (root: FormRoot, words: string): string => `${bareAddress(root.url())}\n${plainWords(words)}`;

/**
 * The way into the application form on one frame, taken the safe way. A link, or a tab that shows the form
 * (Kula's "Application form"), comes before any button: a button worded like apply may send what a form holds
 * (Kula's "Apply for this position" does). Such a link must be this posting's own: a tab, a link that stays on the
 * page, a link under the posting's address (Kula's ".../apply/"), or one whose words say it at least as plainly as
 * the button. Another job's "Apply" further down the page is not this job's way in. Nothing that is pressed is
 * ever a form's own send button, whatever its tag; then the next best way in is looked at. A way already pressed
 * on this page (`pressed`) is not pressed again.
 */
async function wayInOn(root: FormRoot, pressed: ReadonlySet<string> = new Set()): Promise<WayFound | null> {
  let first: string | null = null;
  const refused: string[] = [];
  const skip = (words: string): boolean => refused.includes(plainWords(words)) || pressed.has(pressedKey(root, words));
  const here = bareAddress(root.url());
  // A link that runs a script or jumps down this page stays on it; any other must point under this posting's address.
  const ownPosting = (points: string | null): boolean =>
    points === null || /^javascript:/i.test(points) || (here !== "" && (bareAddress(points) === here || bareAddress(points).startsWith(`${here}/`)));
  // A way that is pressed, not followed by its address, may send a form; a tab only shows a panel.
  const sends = async (way: WayIn, kind: WayKind): Promise<boolean> =>
    kind === "tab" || way.href !== null ? false : (kind === "button" && (await sendsAForm(root, way.mark))) || (await buttonOfAForm(root, way.mark));
  for (let tries = 0; tries < 3; tries++) {
    // Marks left from an earlier look could name an element that has gone; each look starts clean.
    await root.evaluate(() => {
      const clear = (n: ParentNode): void => {
        n.querySelectorAll("[data-tukole-way]").forEach((el) => el.removeAttribute("data-tukole-way"));
        for (const el of Array.from(n.querySelectorAll("*"))) if (el.shadowRoot) clear(el.shadowRoot);
      };
      clear(document);
    }).catch(() => undefined);
    const senders: string[] = [];
    const best = await findWayIn(root, (words) => (skip(words) ? -1 : applyWords(words)), senders).catch(() => null);
    if (!best) {
      first ??= senders[0] ?? null;
      break;
    }
    const marked = await markedWays(root);
    const kind: WayKind = best.href ? "link" : (marked.find((m) => m.mark === best.mark)?.kind ?? "button");
    let pick: { way: WayIn; kind: WayKind } = { way: best, kind };
    if (kind === "button") {
      const shows = marked
        .filter((m) => m.kind !== "button" && !skip(m.words) && applyWords(m.words) > 0 && (m.kind === "tab" || ownPosting(m.points) || applyWords(m.words) >= applyWords(best.words)))
        .sort((a, b) => applyWords(b.words) - applyWords(a.words))[0];
      if (shows) pick = { way: { words: shows.words, href: shows.href, mark: shows.mark }, kind: shows.kind };
    }
    if (await sends(pick.way, pick.kind)) {
      first ??= pick.way.words;
      refused.push(plainWords(pick.way.words));
      continue;
    }
    return pick;
  }
  return first !== null ? { refused: first } : null;
}

/**
 * Presses a way in (a tab, a button, or a link that runs a script) with form sending held, so a script behind it
 * cannot send a form either. The one exception is a submit button whose form only opens a page (sent with GET,
 * nothing to fill in), which sendsAForm let through: holding would stop it.
 */
async function pressWayIn(root: FormRoot, way: WayIn, kind: WayKind): Promise<void> {
  const target = root.locator(`[data-tukole-way="${way.mark}"]`).first();
  const press = (): Promise<void> => target.click({ timeout: 5000 }).catch(() => undefined);
  const opensPage =
    kind === "button" &&
    (await target
      .evaluate((el) => {
        const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
        const closestDeep = (c: Element | null, sel: string): Element | null => {
          for (let cur = c; cur; cur = hostUp(cur)) if (cur.matches(sel)) return cur;
          return null;
        };
        return (el.tagName === "BUTTON" || el.tagName === "INPUT") && ["submit", "image"].includes((el as HTMLButtonElement).type) && ((el as HTMLButtonElement).form ?? closestDeep(el, "form")) !== null;
      })
      .catch(() => false));
  if (opensPage) await press();
  else await holdingSubmits(root, press);
}

// ------------------------------------------------------------------ pictures that never show a private answer

/** What a picture of a form must never show: the user's private and protected answers. */
export interface PictureGuard {
  /** The answer keys that are private: work authorization, sponsorship, personal questions, and what the user marked private. */
  keys: ReadonlySet<string>;
  /** The values of those answers that can be told apart in a text (not "Yes" or "No"). */
  values: readonly string[];
}

/** The attribute put, only while a picture is taken, on each part of a page that shows a private answer. */
const MASKED = "data-tukole-masked";
/** The style sheet that hides those parts, there only while the picture is taken. */
const MASK_STYLE = "tukole-masked-style";
/** The grey drawn over each hidden part, so the picture shows that something is there and held back. */
const MASK_COLOR = "#9e9e9e";

/** The label of one box of a tick-box question: "Which describe you: Asian" is "Asian". */
const ownBox = (label: string): string => label.slice(label.lastIndexOf(": ") + 1).trim();

/**
 * The fields of an open form whose answer is private, read from the page as it stands, each with the question it
 * answers: a question on work authorization or a personal matter (by its words or by its choices), one the filler
 * answered from a private answer, and any field that now holds one of the user's private values, whoever typed it.
 */
async function privateFields(open: OpenForm, guard: PictureGuard): Promise<{ indexes: number[]; question: string }[]> {
  const fields = await readFields(open.root);
  if (fields.length === 0) return [];
  const fromPrivate = new Set(
    open.report.filter((f) => f.sensitive || (f.answerKey !== null && guard.keys.has(f.answerKey)) || privateAsk(f.label) || touchesProtectedTopic(f.note)).map((f) => f.label),
  );
  const values = await valuesOf(open.root, fields.map((f) => f.index));
  const holdsPrivate = (index: number): boolean => {
    const value = values.get(index) ?? null;
    return value !== null && showsPrivate(value, guard.values);
  };
  const out: { indexes: number[]; question: string }[] = [];
  const listed = new Set<number>();
  for (const list of tickLists(fields)) {
    for (const box of list.boxes) listed.add(box.index);
    if (privateAsk(list.question, list.boxes.map((b) => b.option)) || fromPrivate.has(list.question)) {
      out.push({ indexes: list.boxes.map((b) => b.index), question: list.question });
      continue;
    }
    // One private choice in an ordinary list ("I am a protected veteran" among other boxes) is hidden on its own.
    for (const box of list.boxes) {
      const field = fields.find((f) => f.index === box.index);
      if (PRIVATE_CHOICES.test(box.option) || (field && (fromPrivate.has(field.label) || holdsPrivate(field.index)))) out.push({ indexes: [box.index], question: list.question });
    }
  }
  for (const field of fields) {
    if (listed.has(field.index)) continue;
    const ownChoice = field.kind === "checkbox" && PRIVATE_CHOICES.test(ownBox(field.label));
    if (privateAsk(field.label, field.options) || ownChoice || fromPrivate.has(field.label) || holdsPrivate(field.index)) out.push({ indexes: [field.index], question: field.label });
  }
  return out;
}

/**
 * Hides, on one frame, the answer part of each private field and every box whose value shows a private value, by
 * marking them and adding a style sheet that hides what is marked. The question's own words stay readable: from
 * each field it climbs to the largest block that holds no other question's field and not the question's words
 * (a react-select shows its chosen value beside its input, a radio's choice is drawn in its label), and hides that.
 * Returns how many parts were hidden, and how many private questions had no field left on the page to hide (the
 * page drew them again since they were read): then no picture may be taken. unmaskPage undoes it.
 */
async function maskFrame(root: FormRoot, groups: readonly { indexes: number[]; question: string }[], sources: readonly string[]): Promise<{ hidden: number; missed: number }> {
  return root.evaluate(
    ({ groups, sources, field, masked, styleId }) => {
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
      const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
      let count = 0;
      let missed = 0;
      const rootsToStyle = new Set<Document | ShadowRoot>();
      const hide = (el: Element): void => {
        const rn = el.getRootNode();
        if (rn instanceof Document || rn instanceof ShadowRoot) rootsToStyle.add(rn);
        if (el.hasAttribute(masked)) return;
        el.setAttribute(masked, "");
        count++;
      };
      const plain = (text: string | null | undefined): string => (text ?? "").replace(/[*✱]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
      for (const group of groups) {
        const own = new Set(group.indexes.map(String));
        const question = plain(group.question).slice(0, 40);
        // Whether a block shows the question's words outside the part already climbed.
        const asksIt = (block: Element, inner: Element): boolean => {
          if (question.length < 3) return false;
          const all = block.textContent ?? "";
          const part = inner.textContent ?? "";
          const at = part === "" ? -1 : all.indexOf(part);
          return plain(at < 0 ? all : all.slice(0, at) + " " + all.slice(at + part.length)).includes(question);
        };
        const fields = deepAll(document, `[${field}]`).filter((one) => own.has(one.getAttribute(field) ?? ""));
        if (fields.length === 0) missed++;
        for (const el of fields) {
          let part: Element = el;
          let asker: Element | null = null;
          for (let depth = 0; depth < 8; depth++) {
            const parent = hostUp(part);
            if (!parent || parent === document.body || parent === document.documentElement || parent.tagName === "FORM") break;
            if (deepAll(parent, `[${field}]`).some((other) => !own.has(other.getAttribute(field) ?? ""))) break;
            if (asksIt(parent, part)) {
              asker = parent;
              break;
            }
            part = parent;
          }
          hide(part);
          // The block that asks the question holds only this question's field: what else it shows beside the field
          // (a styled list's chosen value drawn next to its hidden box, "Yes" in a span) is hidden too, all but the
          // part that holds the question's words.
          if (asker) {
            for (const beside of Array.from(asker.children)) {
              if (beside === part || beside.contains(part) || plain(beside.textContent).includes(question)) continue;
              hide(beside);
            }
          }
        }
      }
      // Any box showing a private value, read or not (typed by hand, or in a frame the reader did not read), and any
      // words on the page that show one (a styled list's chosen value, a summary), but not a question's label.
      if (sources.length > 0) {
        const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${sources.join("|")})(?![\\p{L}\\p{N}])`, "iu");
        for (const box of deepAll(document, "input, textarea, select")) {
          const shown = box instanceof HTMLSelectElement ? (box.selectedOptions[0]?.textContent ?? "") : ((box as HTMLInputElement).value ?? "");
          if (re.test(shown)) hide(box);
        }
        const scanText = (rootNode: Node): void => {
          const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const host = node.parentElement;
            if (!host || host.closest(`label, legend, option, script, style, noscript, template, [${masked}]`)) continue;
            // Words loose in a large block (the page, a block holding fields) are not hidden with all of that block.
            if (host === document.body || host === document.documentElement || deepAll(host, "input, select, textarea").length > 0) continue;
            if (re.test(node.textContent ?? "")) hide(host);
          }
          if ("querySelectorAll" in rootNode) {
            for (const el of Array.from((rootNode as ParentNode).querySelectorAll("*"))) {
              if (el.shadowRoot) scanText(el.shadowRoot);
            }
          }
        };
        scanText(document.body ?? document.documentElement);
      }
      if (count > 0) {
        if (!document.getElementById(styleId)) rootsToStyle.add(document);
        for (const rn of rootsToStyle) {
          if (rn instanceof Document ? rn.getElementById(styleId) : rn.getElementById(styleId)) continue;
          const style = document.createElement("style");
          style.id = styleId;
          style.textContent = `[${masked}], [${masked}] * { visibility: hidden !important; }`;
          (rn instanceof Document ? (rn.head ?? rn.documentElement) : rn).appendChild(style);
        }
      }
      return { hidden: count, missed };
    },
    { groups: groups.map((g) => ({ indexes: [...g.indexes], question: g.question })), sources: [...sources], field: "data-tukole-field", masked: MASKED, styleId: MASK_STYLE },
  );
}

/** Shows again everything maskFrame hid, in every frame of the page. */
async function unmaskPage(page: Page): Promise<void> {
  await Promise.all(
    page.frames().map((frame) =>
      frame
        .evaluate(
          ({ masked, styleId }) => {
            const clear = (n: ParentNode): void => {
              n.querySelectorAll(`[${masked}]`).forEach((el) => el.removeAttribute(masked));
              n.querySelector(`#${CSS.escape(styleId)}`)?.remove();
              for (const el of Array.from(n.querySelectorAll("*"))) if (el.shadowRoot) clear(el.shadowRoot);
            };
            clear(document);
          },
          { masked: MASKED, styleId: MASK_STYLE },
        )
        .catch(() => undefined),
    ),
  );
}

export interface BrowserOptions {
  /** Pages on 127.0.0.1 may be opened. Only the tests turn this on. */
  allowLocal: boolean;
  /**
   * Hosts that stand in for a job system Tukole knows, besides the real ones (jobSystemAt in fill.ts). Only the tests
   * set it, for their pages on 127.0.0.1; any other page is filled as one on an unknown site.
   */
  jobSystemHosts?: readonly string[];
  /** Chromium may be downloaded when it is missing. */
  download: boolean;
  /** Where TUKOLE_CHROMIUM is read from. */
  env: NodeJS.ProcessEnv;
  /** Looks for Chromium and downloads it. Default: Playwright's Chromium, or the one TUKOLE_CHROMIUM names (launch.ts). */
  installer?: ChromiumInstaller;
  /** Where the details of a failed download go. Default: standard error, which the app keeps as the server's log. */
  log?: (line: string) => void;
}

/** One application form open in Tukole's browser. */
export interface OpenForm {
  jobId: number;
  page: Page;
  root: FormRoot;
  /** Goes up with every fill and every change, so a form is known to be the one the user saw. */
  state: number;
  /** The state the submit button was last pressed at; it is pressed once per state. */
  pressedAt: number | null;
  /** Whether an application form was found. A page with none is never submitted. */
  found: boolean;
  checks: PersonCheck[];
  /** What the filler did on it, so a picture knows which questions it answered from a private answer. */
  report: FilledField[];
  /** What the pages on the way to the form and the form itself said, its questions included. */
  seen: string[];
  /** Each question and its answer as the form stood when the user was last shown it; compared just before the press. */
  shownAs: FormAnswers | null;
  /** Field kinds and options at the fill snapshot, for filtering its public readback. */
  fieldsAtFill?: FormField[];
  /** Reuse only the same application page, never a page the user navigated to later. */
  filledUrl?: string;
  frameUrl?: string;
  privateTab?: Page;
  /** Do not ask again on review for questions already skipped in this draft. */
  skippedPrivate?: Set<string>;
  /** The user's email as the fill had it: the request that carries it after the press is the application. */
  email?: string | null;
  /** The approved resume file Tukole attached on this open form (carried across re-fills / multi-step pages), or null. */
  resumeAttached?: string | null;
}

/**
 * Words that deny the send itself: "could not be submitted", "was not sent", "something went wrong", "try again",
 * "your session has expired". Single words read anywhere ("not", "must") are not enough: "We will not share your
 * details" is a confirmation.
 */
export const DENIED = new RegExp(
  [
    String.raw`\b(?:could ?n['’]?t|could not|cannot|can['’]t|unable to) (?:be )?(?:submit|submitted|send|sent|process|processed|complete|completed|save|saved|accept|accepted)\b(?! another)`,
    String.raw`\bno longer (?:accepting|open|available)\b`,
    String.raw`\b(?:session|request) (?:has )?timed out\b`,
    String.raw`\b(?:application|submission|form|request|it|this)(?:['’]s| (?:was|were|is|has|had|did|could|has been|was being))? ?(?:not|never|n['’]t) (?:(?:been|yet|be) )*(?:submitted|sent|received|processed|saved|accepted)\b`,
    String.raw`\bnot able to (?:submit|send|process|save|complete)\b|\bunsuccessful\b|\bdid ?(?:n['’]?t|not) (?:go through|work)\b|\bgone wrong\b`,
    String.raw`\btimed out\b|\btoo many attempts\b|\bservice unavailable\b|\bnetwork error\b|\bfailed to fetch\b|\brequest blocked\b|^forbidden\.?$`,
    String.raw`\b(?:job|posting|position|role|opening) (?:is|has) (?:closed|expired)\b|\binvalid (?:csrf|token|session)\b|\bverification failed\b`,
    String.raw`\bfix the (?:highlighted|following|errors)\b|\bplease resubmit\b|\b(?:application|form|submission) is incomplete\b|\bneeds? your attention\b`,
    String.raw`\b(?:submission|application|request|upload|sending) (?:has )?failed\b`,
    String.raw`\bfailed to (?:submit|send|process|save|upload)\b`,
    String.raw`\btry again\b`,
    String.raw`\bsomething went wrong\b`,
    String.raw`\b(?:there was|there's been|we (?:encountered|hit|ran into|had)) (?:a|an) (?:problem|error|issue)\b`,
    String.raw`\b(?:session|link|page|form) (?:has )?expired\b`,
    String.raw`\btoo many requests\b`,
    String.raw`\bnothing was sent\b`,
    String.raw`\boops\b|\b(?:hit|ran into) a snag\b|\bgive it another (?:go|try)\b`,
    String.raw`\b(?:an? |unexpected |server |internal )?error (?:occurred|has occurred|happened|while|submitting|processing|sending|saving)\b|^errors?\b|\berror:`,
  ].join("|"),
  "i",
);
/**
 * A line denies the send when one of its sentences does. A question ("Something went wrong? Contact us.") or a
 * condition ("If the link has expired, ask us") does not.
 */
export function denies(text: string): boolean {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .some((sentence) => !sentence.endsWith("?") && !/^if\b/i.test(sentence) && DENIED.test(sentence));
}

/**
 * Sentences that say this application itself did not go in, as a page that replaces the form says it. Each one is the
 * whole sentence: "We could not submit your application." counts, and the same words inside a longer sentence do not
 * ("We could not send your application confirmation email", "Contact us in case your application was not received",
 * "Other openings: Analyst (this position has been filled)"), because the rest of such a sentence is about something
 * else. The list is closed on purpose: a page that kept the application and is read as refused leaves no row, and the
 * form would be sent a second time. A refusal in words not listed here stays "sent, not confirmed", which the user can
 * put right.
 */
const APPLICATION = String.raw`(?:(?:(?:your|the|this) )?(?:job )?(?:application|submission)|(?:your|the|this) form)`;
const COULD_NOT = String.raw`(?:could ?n['’]?t|could not|cannot|can not|can['’]t)`;
const SORRY = String.raw`(?:(?:(?:we(?:['’]re| are) |i(?:['’]m| am) )?(?:so |very )?sorry|unfortunately|oops|uh[- ]oh|error|something went wrong(?: on our end)?)[,.:!]? (?:and |but |so )?)*`;
const AND_THEN = String.raw`(?: (?:at this time|right now|at the moment|this time))?(?:,? (?:because|due to) [^.!?]{1,80})?(?:[,;:] (?:so )?(?:please )?try again(?: later| in a few minutes)?)?`;
const REFUSALS = [
  String.raw`(?:we|i) (?:${COULD_NOT}|(?:were|was|are|am) unable to|(?:were|was|are|am) not able to|failed to|did ?n['’]?t|did not) (?:submit|send|process|save|receive|complete|accept) ${APPLICATION}`,
  String.raw`${APPLICATION} ${COULD_NOT} be (?:submitted|sent|received|processed|saved|accepted|completed)`,
  String.raw`${APPLICATION} (?:was ?n['’]?t|was not|has ?n['’]?t been|has not been) (?:submitted|sent|received|saved)`,
  String.raw`${APPLICATION} (?:did ?n['’]?t|did not) (?:go through|send|submit|reach us)`,
  String.raw`${APPLICATION} (?:(?:has )?failed(?: to (?:send|submit|save|upload|go through))?|(?:was |is )?unsuccessful|not (?:submitted|sent|received|saved))`,
  String.raw`(?:unable to|failed to|${COULD_NOT}) (?:submit|send|process|save|complete) ${APPLICATION}`,
  String.raw`(?:there was|there['’]s been|there has been|we (?:had|hit|ran into|encountered)) (?:a|an) (?:problem|error|issue) (?:(?:while|when|with) )?(?:submitting|sending|saving|processing) ${APPLICATION}`,
  String.raw`(?:an? )?(?:unexpected )?(?:error|problem) (?:has )?(?:occurred|happened) (?:while|when) (?:submitting|sending|saving|processing) ${APPLICATION}`,
  String.raw`(?:this|the) (?:job|position|role|posting|opening|vacancy) (?:is no longer (?:accepting|taking) applications|(?:is|has been) (?:closed|filled)|has (?:closed|expired))`,
  String.raw`nothing was (?:sent|saved|submitted)`,
];
const NOT_SUBMITTED = new RegExp(String.raw`^${SORRY}(?:${REFUSALS.join("|")})${AND_THEN}[.!]*$`, "i");
/** A line says this application did not go in: one of its sentences, taken whole, is a refusal from the list above. */
export function deniesApplication(text: string): boolean {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .some((sentence) => NOT_SUBMITTED.test(sentence));
}

/**
 * A box that came up after the press, read once the form is gone. It refuses the send only when a failure is all it
 * says: every sentence is a refusal of this application, a bare failure ("Something went wrong", "Please try again
 * later", "Your session has expired") or a harmless add-on ("Please contact support"), and at least one is a failure.
 * A box that also speaks of something else is not about the send: "Saved! We could not send your confirmation email",
 * "You are all set. Applications sent by post cannot be processed". Such a send stays "sent, not confirmed".
 */
const BARE_FAILURES = [
  String.raw`something (?:went|has gone|is) wrong(?: on our (?:end|side))?`,
  String.raw`(?:an? |the )?(?:unexpected |unknown |server |internal |network |technical )?(?:error|problem|issue)(?: (?:has )?(?:occurred|happened))?`,
  String.raw`(?:please )?try again(?: later| in a few minutes| in a moment| shortly)?`,
  String.raw`(?:we )?(?:hit|ran into) a snag|give it another (?:go|try)|oops|uh[- ]oh`,
  String.raw`(?:(?:your|the|this) )?(?:session|request|link|page|form) (?:has |is )?(?:expired|timed out)`,
  String.raw`(?:(?:your|the|this) )?(?:request|upload|sending) (?:has )?failed|failed to (?:submit|send|process|save|upload)|unsuccessful`,
  String.raw`(?:(?:your|the|this) request|it|this|that) (?:${COULD_NOT} be|was ?n['’]?t|was not|has ?n['’]?t been|has not been) (?:submitted|sent|received|processed|saved|completed)`,
  String.raw`(?:an? )?(?:unexpected |server |internal )?error (?:while |when )?(?:submitting|processing|sending|saving)(?: (?:your|the|this) request)?`,
  String.raw`(?:please )?(?:fix|correct|review) the (?:highlighted |following )?(?:errors?|fields?|problems?)(?: below| above)?(?: and (?:try again|resubmit|submit again))?|please resubmit`,
  String.raw`there (?:was|were|is|are) (?:an? |some |\d+ )?(?:errors?|problems?) (?:in|with|on) (?:your|the|this) (?:submission|application|form)`,
  String.raw`(?:your|the|this) (?:application|form|submission) is incomplete|(?:(?:\d+|some|one or more) )?(?:fields?|answers?|questions?|items?) needs? your attention`,
  String.raw`(?:this|the) (?:job|position|role|posting|opening|vacancy|requisition) is no longer (?:available|open)`,
  String.raw`too many (?:requests|attempts)|service (?:is )?(?:temporarily )?unavailable|request blocked|forbidden|access denied|failed to fetch|verification failed|invalid (?:csrf|token|session)(?: token)?`,
  String.raw`(?:there was|there['’]s been|there has been|we (?:encountered|hit|ran into|had)) (?:a|an) (?:problem|error|issue)(?: (?:with|processing|completing) (?:your|the|this) request)?`,
  String.raw`(?:(?:we|i) (?:${COULD_NOT}|(?:were|was|are|am) unable to)|unable to|failed to|${COULD_NOT}) (?:process|complete) (?:your|the|this) request`,
  String.raw`(?:that|it|this) (?:did ?n['’]?t|did not) (?:work|go through)`,
];
const BARE_FAILURE = new RegExp(String.raw`^${SORRY}(?:${BARE_FAILURES.join("|")})${AND_THEN}[.!]*$`, "i");
const ADD_ON = new RegExp(
  [
    String.raw`^please (?:check|review|correct) (?:the|your) (?:answers|form|details|information|connection|internet connection)(?: below)?(?: and try again)?[.!]*$`,
    String.raw`^(?:please )?(?:contact|email|call|reach out to|write to) (?:us|support|our support team)(?: (?:if|should) (?:the|this) (?:problem|issue|error) (?:persists?|continues?|happens? again))?[.!]*$`,
    String.raw`^if (?:the|this) (?:problem|issue|error) (?:persists|continues|happens again),? (?:please )?(?:contact|email|call) (?:us|support|our support team)[.!]*$`,
    String.raw`^please (?:go back|refresh(?: the page)?|reload(?: the page)?|start again|start over|sign in again|log in again)(?: and try again)?[.!]*$`,
    String.raw`^we(?:['’]re| are) (?:working on it|looking into it)[.!]*$|^(?:we apologi[sz]e|sorry) for the inconvenience[.!]*$|^(?:we(?:['’]re| are) |i(?:['’]m| am) )?(?:so |very )?sorry(?: about that)?[.!]*$`,
  ].join("|"),
  "i",
);
/**
 * A box refuses the send when a failure is all it says. A box's text has lost its line breaks ("Something went wrong
 * Please try again later"), so the page's own lines give them back when they make up the box exactly.
 */
export function boxRefuses(text: string, pageLines: readonly string[] = []): boolean {
  const own = pageLines.filter((line) => text.includes(line));
  const parts = own.length > 0 && own.join(" ") === text ? own : [text];
  const sentences = parts
    .flatMap((part) => part.split(/(?<=[.!?])\s+/))
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const fails = (sentence: string): boolean => NOT_SUBMITTED.test(sentence) || BARE_FAILURE.test(sentence);
  return sentences.some(fails) && sentences.every((sentence) => fails(sentence) || ADD_ON.test(sentence));
}

/** The answers a form sent by GET carries in its address, as text; a malformed one as it stands. */
function queryText(url: string): string {
  try {
    return [...new URL(url).searchParams.values()].join("&");
  } catch {
    return url;
  }
}

/** Words that say a box was answered wrongly: "This field is required", "Please enter a valid email". */
const FIELD_WRONG = /\b(?:is required|are required|required field|invalid|not valid|please (?:enter|select|provide|correct|fix|fill|upload|attach|complete))\b/i;
/** A class that marks an error as a whole word ("error", "has-error", "field-error"), not "ErrorBoundary" or "no-error". */
function errorClass(token: string): boolean {
  const parts = token.split(/[-_]+|(?<=[a-z])(?=[A-Z])/).map((p) => p.toLowerCase()).filter(Boolean);
  if (parts.some((p) => p === "no" || p === "boundary" || p === "free")) return false;
  return parts.some((p) => /^(?:errors?|errorlist|invalid|danger)$/.test(p));
}

/**
 * What a form shows as wrong, as it shows now: a box marked invalid; text with an error's class whose words say a box
 * or the send is wrong; and an alert or status line only when its words deny the send. Any other message ("We have
 * your details", "Thanks for applying, we are unable to reply to everyone") is no refusal.
 */
async function problemsOn(root: FormRoot): Promise<string[]> {
  const found = await root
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
      const texts: [string, boolean, string[]][] = [];
      for (const el of deepAll(document, '[role="alert"], [role="status"], [aria-live], [aria-invalid="true"], [class*="error" i], [class*="invalid" i], [class*="danger" i]')) {
        // Only what shows: a hidden error template ("Please fill in this field") says nothing about this press.
        const check = (el as Element & { checkVisibility?: (options?: Record<string, boolean>) => boolean }).checkVisibility;
        if (typeof check === "function" ? !check.call(el, { visibilityProperty: true, checkVisibilityCSS: true }) : el.getClientRects().length === 0) continue;
        const invalid = el.getAttribute("aria-invalid") === "true";
        const localRoot = el.getRootNode() as Document | ShadowRoot;
        const label = invalid ? (el.getAttribute("aria-label") ?? (el.id ? (localRoot.querySelector?.(`label[for="${CSS.escape(el.id)}"]`)?.textContent ?? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent) : "") ?? "") : "";
        const text = (invalid ? `not answered: ${label}` : ((el as HTMLElement).innerText ?? "")).replace(/\s+/g, " ").trim();
        const classes = String((el as HTMLElement).getAttribute("class") ?? "").split(/\s+/);
        if (text.length > 3 && text.length < 240) texts.push([text, invalid, classes]);
      }
      return texts.slice(0, 40);
    })
    .catch(() => [] as [string, boolean, string[]][]);
  return [
    ...new Set(
      found
        .filter(([text, invalid, classes]) => invalid || denies(text) || (classes.some(errorClass) && FIELD_WRONG.test(text)))
        .map(([text]) => text),
    ),
  ].slice(0, 20);
}

/**
 * What came of a press, by what went over the wire first and the page's words second.
 * - Nothing written and the page where it was: nothing went.
 * - The application answered 4xx, or 503 (the server says it did not handle it): turned down.
 * - Answered 500, 502, 504 and the like, or not at all: the site may have saved it before failing (RFC 9110 9.2.2), so
 *   it is not confirmed (lost), never turned down; it counts toward the company's two and is not pressed again.
 * - Answered under 400 with the form no longer on the page: it went, unless a new alert or status box says only that
 *   it failed, or a whole sentence on the page says that the application could not be submitted. A loose line of page
 *   text (a footer's "try again later") does not count, and neither does a line about something else that failed.
 * - Answered under 400 with the form still there, or no single request to read: the words decide.
 */
export function afterPress(seen: {
  wrote: boolean;
  /** The application's request: undefined when none could be told apart, null when it got no answer. */
  answer: number | null | undefined;
  moved: boolean;
  formGone: boolean;
  /** New boxes marked invalid, error texts and alerts the page shows. */
  marked: string[];
  /** Every line the page newly says. */
  newLines: string[];
}): { problems: string[]; lost: number | null } {
  const { wrote, answer, moved, formGone, marked, newLines } = seen;
  const words = [...new Set([...marked, ...newLines.filter(denies)])];
  if (!wrote && !moved) return { problems: words.length > 0 ? words : ["nothing was sent to the site when the button was pressed"], lost: null };
  if (answer === null) return { problems: [], lost: 0 };
  // A 5xx may come after the site saved it: a 503 too, which a platform's router answers while the app keeps working.
  if (answer !== undefined && answer >= 500) return { problems: [], lost: answer };
  if (answer !== undefined && answer >= 400) return { problems: words.length > 0 ? words : [`the site turned the application down (it answered ${answer})`], lost: null };
  // The form is gone, or shown again under other words: a box that says only that it failed, or a whole sentence that
  // says this application could not be submitted, says it did not go in; a footer line on the page that follows does not.
  if (formGone) {
    const problems = [...new Set([...marked.filter((box) => boxRefuses(box, newLines)), ...newLines.filter(deniesApplication)])];
    // The page also says plainly that it went in ("You're all set"): it may have. Kept as sent, not confirmed, so that
    // it is not sent a second time.
    if (problems.length > 0 && saysReceipt([...marked, ...newLines])) return { problems: [], lost: null };
    return { problems, lost: null };
  }
  return { problems: words, lost: null };
}

/** A request that wrote to a server after the press, and how it was answered. */
interface Write {
  request: WireRequest;
  /** How this request itself was answered (a 303 for a send that redirects to its receipt). */
  status: number | null;
  /** It carried the user's email: the application itself. A body with a file part cannot be read, so this is often false. */
  carries: boolean;
  /** It loads the form's own frame: an ordinary form post. */
  navigates: boolean;
  /** It is multipart/form-data: a form with a file going up. */
  multipart: boolean;
  /** It goes to the form's own target: the button's formaction, else the form's action. */
  toTarget: boolean;
}

/**
 * The application among the writes after the press, found without reading a body: the one that carries the user's
 * email, else the one that loads the form's own frame, else a multipart one, else one to the form's target, else the
 * only write. None of these, and it is not told apart: the words decide.
 */
export function pickApplication<T extends Pick<Write, "carries" | "navigates" | "multipart" | "toTarget">>(writes: readonly T[]): T | undefined {
  return writes.find((w) => w.carries) ?? writes.find((w) => w.navigates) ?? writes.find((w) => w.multipart) ?? writes.find((w) => w.toTarget) ?? (writes.length === 1 ? writes[0] : undefined);
}

/** How the attempt ended: a send that redirects to its receipt is one attempt, answered by the last link of the chain. */
async function answerOf(write: Write): Promise<number | null> {
  let last = write.request;
  for (let next = last.redirectedTo(); next !== null; next = next.redirectedTo()) last = next;
  if (last === write.request) return write.status;
  const answered = await Promise.race([last.response().catch(() => null), new Promise<null>((done) => setTimeout(() => done(null), 2000))]);
  const end = answered?.status() ?? null;
  // The site answered the application itself with a redirect; a 404 or 500 on the page it points to is about that page.
  if (end !== null && end >= 400 && write.status !== null && write.status >= 300 && write.status < 400) return write.status;
  return end;
}

/** A form's questions and their present answers, by question. Compared, never shown: a private answer is in it. */
type FormAnswers = Map<string, string | null>;

/** Each labelled question on the form and what it holds now. */
async function answersOn(root: FormRoot, snapshot?: FormField[]): Promise<FormAnswers> {
  const fields = (await readFields(root)).filter((f) => f.label !== "");
  snapshot?.push(...fields);
  const values = await valuesOf(root, fields.map((f) => f.index));
  const out: FormAnswers = new Map();
  for (const f of fields) {
    // Two boxes with one label (a tick-box list) are told apart by their order.
    let key = f.label;
    for (let n = 2; out.has(key); n++) key = `${f.label} (${n})`;
    out.set(key, values.get(f.index) ?? null);
  }
  return out;
}

/** What changed between two readings of a form, by question only: which were added, which went, which hold something else. */
export function formChanges(before: ReadonlyMap<string, string | null>, now: ReadonlyMap<string, string | null>): string[] {
  const out: string[] = [];
  for (const [q, v] of now) {
    if (!before.has(q)) out.push(`added by the page: ${q}${v === null ? "" : " (already answered)"}`);
    else if (before.get(q) !== v) out.push(`changed by the page: ${q}`);
  }
  for (const q of before.keys()) if (!now.has(q)) out.push(`removed by the page: ${q}`);
  return out.slice(0, 20);
}

/** What happened when an answer on an open form was changed on the user's word. */
export interface FormChange {
  question: string;
  done: boolean;
  note: string;
  /** What the box offers, when the answer given was not one of its choices. */
  choices?: string[];
}

/** What happened when the user said to submit an open form. */
export interface SubmitResult {
  submitted: boolean;
  /** What the page said was wrong, when it did not go in. */
  problems: string[];
  note: string;
  /** The form has emailed the user a code and waits for them to type it in. */
  needsCode?: boolean;
  /** What the page newly said after the press, for the user to read when it is not confirmed. */
  pageSays?: string[];
  /** The approved resume file still attached when the submit button was pressed, or null. */
  resumeSent?: string | null;
}

export interface FillOutcome {
  found: boolean;
  /** True when an open application page moved to a thank-you or confirmation page (e.g. submitted by hand). */
  alreadySubmitted?: boolean;
  /** True when the page marks this job as closed / no longer accepting applications, so nothing was typed. */
  closed?: boolean;
  /** True when parts of the page live inside a closed shadow root that Tukole cannot read. */
  closedShadow?: boolean;
  url: string;
  report: FilledField[];
  checks: PersonCheck[];
  /** Inline robot-check fields ("I am not a robot", "Security code") left empty for the user to clear. */
  personBoxes?: string[];
  /** The ways in that were followed to reach the form ("Apply for this job"). */
  followed: string[];
  note: string;
  state: number;
  /** The approved resume file attached on this open form (including from an earlier step), or null. */
  resumeAttached?: string | null;
  /** Requests the page tried to send to the form's own site while Tukole filled it, which were stopped ("POST https://…"). */
  held?: string[];
  /**
   * Set when the form is not on a job system Tukole knows: its site, and the questions whose saved answers (home
   * address, work authorization, personal matters, anything the user keeps private) were left for the user.
   */
  unknownSite?: { site: string; left: string[] };
}

/** Thrown when an open application window moved to a different website, so Tukole drops it and refuses to fill there. */
export class WindowMoved extends Error {}

/** Whether two addresses share the same origin (scheme, host and port). */
function sameOrigin(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.origin !== "null" && ua.origin === ub.origin;
  } catch {
    return false;
  }
}

/** Whether a frame or page root is no longer attached to the browser. */
function isDetached(root: FormRoot): boolean {
  return "isDetached" in root ? root.isDetached() : root.isClosed();
}

/**
 * Inline robot-check boxes on the form ("I am not a robot", "Security code", "Type the characters you see") that
 * are still empty and must be cleared by the user. Reads only; never ticks or types.
 */
async function uncheckedPersonBoxes(root: FormRoot): Promise<string[] | null> {
  return readFields(root)
    .then(async (fields) => {
      const boxes = fields.filter((f) => isPersonCheck(f));
      if (boxes.length === 0) return [];
      const values = await valuesOf(root, boxes.map((f) => f.index));
      return boxes.filter((f) => (values.get(f.index) ?? null) === null).map((f) => f.label || "a check that a person is there");
    })
    .catch(() => null);
}

const ACCOUNT_NOTE = "This application needs an account. Sign in on the employer's site to continue.";

/** An iCIMS address whose path is the sign-in page. The guest apply link redirects here. */
export function accountWallUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /(^|\.)icims\.com$/i.test(parsed.hostname) && /\/login(?:\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}
const CLOSED_NOTE = "This job is closed and no longer accepting applications, so nothing was typed.";

/**
 * Whole-sentence markers that this posting itself is closed ("This job is closed and is no longer accepting
 * applications.", "We are no longer accepting applications for this role.", "Job closed."). Anchored to whole
 * sentences so sidebars like "Similar jobs: Data Analyst (this position has been filled)." or conditional notes
 * ("If this job is closed, check back later.") never block an open form.
 */
const CLOSED_LEAD = String.raw`(?:(?:sorry|unfortunately|note|notice|attention|update)[,.:!\s]+)*`;
const CLOSED_POSTING = new RegExp(
  String.raw`^${CLOSED_LEAD}(?:` +
    [
      String.raw`(?:this|the)\s+(?:job|position|role|posting|opening|vacancy|requisition|application)\s+(?:is|has been)\s+(?:now\s+)?(?:closed|filled|expired|archived|no longer (?:open|available|accepting|taking))[^.!?]{0,120}`,
      String.raw`(?:this|the)\s+(?:job|position|role|posting|opening|vacancy|requisition)\s+has\s+(?:closed|expired|been filled)[^.!?]{0,80}`,
      String.raw`(?:we(?:'re|’re| are)\s+|this (?:job|position|role|posting|opening|company)\s+is\s+)?no longer (?:accepting|taking)\s+(?:applications|candidates|submissions)(?:\s+for\s+this\s+(?:job|position|role|posting|opening|vacancy))?[^.!?]{0,80}`,
      String.raw`applications?\s+(?:for\s+(?:this|the)\s+(?:job|position|role|posting|opening|vacancy)\s+)?(?:are|have)\s+(?:now\s+)?(?:closed|no longer (?:being )?accepted)[^.!?]{0,80}`,
      String.raw`(?:job|position|role|posting|opening|vacancy|application)\s+(?:is\s+)?(?:closed|expired|filled|no longer available|no longer open)`,
    ].join("|") +
    String.raw`)[.!]*$`,
  "i",
);

/**
 * A bare "applications closed" inside brackets or after a semicolon, as some forms mark a whole posting in a
 * question label ("Location (NOT USED; APPLICATIONS CLOSED)"). Kept this narrow so a bracketed sidebar note such
 * as "(this position has been filled)" still never blocks an open form.
 */
const CLOSED_LABEL_PART = /^(?:applications?|submissions?)\s+(?:are\s+)?(?:now\s+)?closed[.!]*$/i;

/** Whether visible page text marks this job posting as closed. */
export function looksClosed(text: string): boolean {
  for (const rawLine of text.split(/\n+/)) {
    const line = rawLine.replace(/\s+/g, " ").trim();
    if (!line || line.length > 300) continue;
    for (const rawSentence of line.split(/(?<=[.!?])\s+/)) {
      const sentence = rawSentence.trim();
      if (!sentence || sentence.endsWith("?") || /^(?:if|when|once|should|in case|unless)\b/i.test(sentence)) continue;
      if (CLOSED_POSTING.test(sentence)) return true;
      if (sentence.split(/[()[\];]/).some((part) => CLOSED_LABEL_PART.test(part.trim()))) return true;
    }
  }
  return false;
}

/** Checks visible body text (innerText skips display:none / visibility:hidden templates) on every frame. */
async function closedPosting(page: Page): Promise<boolean> {
  const texts = await Promise.all(
    page.frames().map((frame) =>
      frame
        .evaluate(() => {
          const parts: string[] = [];
          const walk = (rootNode: ParentNode): void => {
            for (const el of Array.from(rootNode.querySelectorAll("*"))) {
              if (el.shadowRoot) {
                parts.push(Array.from(el.shadowRoot.children).map((c) => (c as HTMLElement).innerText ?? c.textContent ?? "").join("\n"));
                walk(el.shadowRoot);
              }
            }
          };
          parts.push(document.body?.innerText ?? "");
          walk(document);
          return parts.join("\n");
        })
        .catch(() => ""),
    ),
  );
  return texts.some((t) => looksClosed(t));
}

/**
 * Whether the approved resume file Tukole attached earlier is still on the form: present in any file input
 * (including a hidden earlier step of a multi-page form), shown by filename after an upload widget cleared the
 * native input, or unmounted altogether when an SPA moved past the upload step. False when a file input is
 * still in the DOM and was emptied or swapped for a different file by hand.
 */
async function fileStillAttached(root: FormRoot, expectedFile: string): Promise<boolean> {
  const base = path.basename(expectedFile);
  return root
    .evaluate((wanted) => {
      const inputs: HTMLInputElement[] = [];
      const texts: string[] = [document.body?.innerText ?? ""];
      const walk = (n: ParentNode): void => {
        for (const el of Array.from(n.children)) {
          if (el instanceof HTMLInputElement && el.type === "file") inputs.push(el);
          if (el.shadowRoot) {
            texts.push((el.shadowRoot.textContent ?? ""));
            walk(el.shadowRoot);
          }
          walk(el);
        }
      };
      walk(document);
      if (inputs.length === 0) return true;
      if (inputs.some((el) => Array.from(el.files ?? []).some((f) => f.name === wanted))) return true;
      return texts.some((t) => t.includes(wanted));
    }, base)
    .catch(() => false);
}

async function signInWall(root: FormRoot): Promise<boolean> {
  return root.evaluate(() => {
    const words = document.body?.innerText ?? "";
    const login = /\b(sign in|log in|login|create (?:an? )?account)\b/i.test(words);
    const hasPw = (n: ParentNode): boolean => {
      if (Array.from(n.querySelectorAll('input[type="password"]')).some((el) => el.getClientRects().length > 0)) return true;
      for (const el of Array.from(n.querySelectorAll("*"))) if (el.shadowRoot && hasPw(el.shadowRoot)) return true;
      return false;
    };
    const password = hasPw(document);
    const start = /start your application/i.test(words) && /autofill with resume|apply manually|use my last application/i.test(words);
    return start || (login && (password || /(?:sign in|log in|login|create (?:an? )?account) to (?:continue|apply|start)|enter your email (?:address )?to (?:continue|begin)/i.test(words)));
  }).catch(() => false);
}

export class FormBrowser {
  private readonly options: BrowserOptions;
  private readonly windows = new Map<boolean, { browser: Browser; context: BrowserContext }>();
  private stateCounter = 0;
  private readonly download: BrowserDownload;
  readonly forms = new Map<number, OpenForm>();
  /** Forms whose submit button is being pressed now: a second press waits for the first to finish, and then refuses. */
  private readonly sending = new Set<number>();

  constructor(options: BrowserOptions) {
    this.options = options;
    const { env } = options;
    const missing = browserMissing(env).message;
    this.download = new BrowserDownload({
      installer: options.installer ?? { installed: () => chromiumInstalled(env), install: installChromium },
      // A Chromium the user named is theirs to install; Tukole downloads only Playwright's own.
      refused: env["TUKOLE_CHROMIUM"]?.trim()
        ? missing
        : options.download
          ? null
          : "Tukole's browser is not installed, and the setting TUKOLE_NO_BROWSER_DOWNLOAD=1 keeps Tukole from downloading it. Remove that setting, or set TUKOLE_CHROMIUM to a Chromium on this computer.",
      missing,
      log: options.log ?? ((line) => void process.stderr.write(`${line}\n`)),
    });
  }

  /** Where Tukole's browser stands. It only looks, and never downloads. */
  browserStatus(): BrowserStatus {
    return this.download.status();
  }

  /** Starts downloading Tukole's browser in the background when it is missing, or joins the download running. Returns at once. */
  startDownload(): BrowserStatus {
    return this.download.start();
  }

  /** Resolves when a download running now has ended. Tests wait on it; tools never do. */
  downloadSettled(): Promise<void> {
    return this.download.settled();
  }

  /**
   * For a tool that needs the browser: returns when it is there. When it is not, it starts the download in the
   * background (unless mayDownload is false) and throws BrowserMissing at once, saying what to tell the user. The
   * download takes about a minute, longer than an app waits for a tool to answer.
   */
  async ensureChromium(progress: (line: string) => void = () => undefined, mayDownload = true): Promise<void> {
    const status = mayDownload ? this.startDownload() : this.browserStatus();
    if (status.state === "ready") return;
    const said = notReady(status);
    progress(said);
    throw new BrowserMissing(said);
  }

  private async open(visible: boolean): Promise<BrowserContext> {
    const existing = this.windows.get(visible);
    if (existing) return existing.context;
    // Opening a visible window must not close other drafts in the headless browser, or vice versa.
    const browser = await launchChromium(visible, this.options.env);
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });
      await guardContext(context, this.options.allowLocal);
      this.windows.set(visible, { browser, context });
      browser.on("disconnected", () => {
        if (this.windows.get(visible)?.browser === browser) this.windows.delete(visible);
        for (const [id, form] of this.forms) if (form.page.context() === context) this.forms.delete(id);
      });
      return context;
    } catch (error) {
      await browser.close().catch(() => undefined);
      throw error;
    }
  }

  async close(): Promise<void> {
    const browsers = [...this.windows.values()];
    this.windows.clear();
    this.forms.clear();
    await Promise.all(browsers.map(({ browser }) => browser.close().catch(() => undefined)));
  }

  form(jobId: number): OpenForm | null {
    const open = this.forms.get(jobId);
    return open && !open.page.isClosed() ? open : null;
  }

  /**
   * Opens a job's application form and types in the user's saved answers, then stops. It looks in every frame of
   * the page for the form, and follows an "Apply" link or button when the form is not on the page. On a page that is
   * not on a job system Tukole knows, the user's home address, their work-authorization and personal answers and
   * the answers in `privateKeys` are left for them.
   */
  async fill(
    job: { id: number; applyUrl: string; location?: string },
    answers: ReadonlyMap<string, { label: string; value: string }>,
    remembered: ReadonlyMap<string, string>,
    resumePath: string | null,
    visible: boolean,
    signal: AbortSignal,
    privateKeys: ReadonlySet<string> = new Set(),
  ): Promise<FillOutcome> {
    if (WORKDAY_HOST.test(new URL(job.applyUrl).hostname.replace(/\.$/, ""))) {
      return { found: false, url: job.applyUrl, report: [], checks: [], followed: [], note: ACCOUNT_NOTE, state: ++this.stateCounter };
    }
    checkAddress(job.applyUrl, this.options.allowLocal);
    const before = this.form(job.id);
    await before?.privateTab?.close().catch(() => undefined);
    if (before?.found && before.pressedAt === null) {
      const pageNow = before.page.url();
      const rootDetached = isDetached(before.root);
      const rootNow = rootDetached ? "" : before.root.url();
      const pageSameOrigin = sameOrigin(pageNow, before.filledUrl);
      const rootSameOrigin = rootDetached || sameOrigin(rootNow, before.frameUrl) || sameOrigin(rootNow, before.filledUrl);
      if (!pageSameOrigin || !rootSameOrigin) {
        this.forms.delete(job.id);
        if (before.page.context() !== this.windows.get(true)?.context) {
          await before.page.close().catch(() => undefined);
        }
        throw new WindowMoved("The window moved to a different website, so Tukole stopped tracking this form. Call fill_application again to open the application fresh.");
      }
      if (!visible || before.page.context() === this.windows.get(true)?.context) {
        const moved = pageNow !== before.filledUrl || rootDetached || rootNow !== before.frameUrl;
        // Invalidate the old review even if this pass is interrupted.
        before.state = ++this.stateCounter;
        return this.fillOn(before.page, job, answers, remembered, resumePath, signal, privateKeys, before, moved);
      }
    }
    this.forms.delete(job.id);
    await before?.page.close().catch(() => undefined);
    const context = await this.open(visible);
    const page = await context.newPage();
    try {
      return await this.fillOn(page, job, answers, remembered, resumePath, signal, privateKeys);
    } catch (err) {
      // A form that could not be filled is not left open, so it can never be submitted.
      this.forms.delete(job.id);
      await page.close().catch(() => undefined);
      throw err;
    }
  }

  private async fillOn(
    page: Page,
    job: { id: number; applyUrl: string; location?: string },
    answers: ReadonlyMap<string, { label: string; value: string }>,
    remembered: ReadonlyMap<string, string>,
    resumePath: string | null,
    signal: AbortSignal,
    privateKeys: ReadonlySet<string>,
    previous?: OpenForm,
    moved = false,
  ): Promise<FillOutcome> {
    const popups = new Set<Page>();
    const onPopup = (popup: Page): void => {
      popups.add(popup);
    };
    page.on("popup", onPopup);
    try {
    page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);
    if (!previous) await page.goto(job.applyUrl, { waitUntil: "domcontentloaded" });
    checkAddress(page.url(), this.options.allowLocal);
    const sleep = (ms: number): Promise<void> => page.waitForTimeout(ms);
    const beforeLines = new Set((previous?.seen ?? []).flatMap((t) => lines(t)));
    const nowTexts = await pageTexts(page);
    const seen = [...new Set([...(previous?.seen ?? []), ...nowTexts])];
    const typed = [...answers.values()].map((answer) => answer.value);
    const held = (): { held?: string[] } => {
      const stopped = heldSends(page).map((send) => describeSend(send, typed));
      return stopped.length > 0 ? { held: stopped } : {};
    };
    const confirmedNow = (): boolean => {
      if (!previous) return false;
      const newText = nowTexts.flatMap((t) => lines(t)).filter((line) => !beforeLines.has(line)).join("\n");
      const fromUrl = previous.filledUrl ?? job.applyUrl;
      return (
        looksSubmitted(fromUrl, page.url(), newText) ||
        page.frames().some((f) => (sameOrigin(f.url(), previous.frameUrl) || sameOrigin(f.url(), fromUrl)) && looksSubmitted(previous.frameUrl ?? fromUrl, f.url(), newText))
      );
    };
    const confirmedOutcome = async (): Promise<FillOutcome> => {
      this.forms.delete(job.id);
      if (page.context() !== this.windows.get(true)?.context) {
        await page.close().catch(() => undefined);
      }
      return {
        found: false,
        alreadySubmitted: true,
        url: page.url(),
        report: [],
        checks: [],
        followed: [],
        note: "this page already shows a thank-you or confirmation message, so nothing was filled; the user may have submitted the application by hand",
        state: ++this.stateCounter,
        ...held(),
      };
    };
    if (previous && moved && confirmedNow()) {
      return confirmedOutcome();
    }

    let account = false;
    const applicationOn = async (): Promise<{ root: FormRoot; fields: FormField[] } | null> => {
      let fallback = false;
      for (let waited = 0; waited <= FORM_WAIT_MS; waited += POLL_MS * 2) {
        for (const root of page.frames()) {
          const fields = await readFields(root).catch(() => []);
          if (fields.length > 0 && looksLikeApplication(fields)) {
            // Let a form that is still drawing finish before it is read for filling.
            await sleep(POLL_MS * 2);
            return { root, fields: await readFields(root).catch(() => fields) };
          }
          if (fields.length > 0) fallback = true;
        }
        if (waited >= 3000 && !fallback) break;
        if (waited >= 5000) break;
        await sleep(POLL_MS * 2);
      }
      // A sign-in invitation can sit beside a working guest form or in a different frame.
      // Only classify a wall once every frame has had time to render an application.
      account = (await Promise.all(page.frames().map(signInWall))).some(Boolean);
      return null;
    };
    const refillStepOn = async (): Promise<{ root: FormRoot; fields: FormField[] } | null> => {
      const same = (u: string): boolean => sameOrigin(u, previous!.frameUrl) || sameOrigin(u, previous!.filledUrl);
      const pick = async (): Promise<{ root: FormRoot; fields: FormField[] } | null> => {
        if (!isDetached(previous!.root) && same(previous!.root.url())) {
          const fields = await readFields(previous!.root).catch(() => []);
          if (fields.length > 0 && !(await signInWall(previous!.root))) return { root: previous!.root, fields };
        }
        for (const root of page.frames()) {
          if (root === previous!.root || !same(root.url())) continue;
          const fields = await readFields(root).catch(() => []);
          if (fields.length > 0 && !(await signInWall(root))) return { root, fields };
        }
        return null;
      };
      const first = await pick();
      if (first || !moved) return first;
      for (let waited = 0; waited < 2500; waited += POLL_MS * 2) {
        await sleep(POLL_MS * 2);
        const got = await pick();
        if (got) return got;
      }
      return null;
    };
    let found = previous ? await refillStepOn() : await applicationOn();
    if (previous && !found) {
      if (confirmedNow()) return confirmedOutcome();
      this.forms.delete(job.id);
      if (page.context() !== this.windows.get(true)?.context) {
        await page.close().catch(() => undefined);
      }
      if ((await Promise.all(page.frames().map(signInWall))).some(Boolean)) {
        return { found: false, url: page.url(), report: [], checks: [], followed: [], note: ACCOUNT_NOTE, state: ++this.stateCounter, ...held() };
      }
      throw new WindowMoved("The application is no longer visible on this page. Call fill_application again to open the application fresh.");
    }
    const followed: string[] = [];
    let closed = await closedPosting(page);
    if (closed) {
      this.forms.delete(job.id);
      const url = page.url();
      await page.close().catch(() => undefined);
      return { found: false, closed: true, url, report: [], checks: [], followed, note: CLOSED_NOTE, state: ++this.stateCounter, ...held() };
    }
    // The ways in pressed so far, by page and words: one that led nowhere is not pressed again (it could send something each time).
    const pressed = new Set<string>();
    const seenPages = new Set<string>();
    let sendButton: string | null = null;
    for (let hop = 0; !found && !account && !closed && hop < 3; hop++) {
      const beforePage = bareAddress(page.url());
      // A cookie banner drawn over the page swallows the click on the way in: it is refused (never accepted) first.
      if (hop === 0) await refuseCookies(page).catch(() => "");
      let chosen: { way: WayIn; kind: WayKind; root: FormRoot } | null = null;
      for (const root of page.frames()) {
        // A button that sends a form is never pressed on the way in: sending is only ever done by submit, on the
        // user's word. ("Apply" is a common name for a form's own send button.)
        const got = await wayInOn(root, pressed);
        if (!got) continue;
        if ("refused" in got) {
          sendButton ??= got.refused;
          continue;
        }
        chosen = { ...got, root };
        break;
      }
      if (!chosen) break;
      followed.push(chosen.way.words);
      pressed.add(pressedKey(chosen.root, chosen.way.words));
      if (chosen.way.href && accountWallUrl(chosen.way.href)) {
        account = true;
        break;
      }
      if (chosen.way.href) {
        if (WORKDAY_HOST.test(new URL(chosen.way.href).hostname.replace(/\.$/, ""))) {
          account = true;
          break;
        }
        checkAddress(chosen.way.href, this.options.allowLocal);
        await page.goto(chosen.way.href, { waitUntil: "domcontentloaded" }).catch(() => undefined);
      } else await pressWayIn(chosen.root, chosen.way, chosen.kind);
      await sleep(1500);
      checkAddress(page.url(), this.options.allowLocal);
      if (accountWallUrl(page.url())) {
        account = true;
        break;
      }
      seen.push(...(await pageTexts(page)));
      closed = await closedPosting(page);
      if (closed) break;
      found = await applicationOn();
      const afterPage = bareAddress(page.url());
      // The same button on a page we already stood on is not a new way in. Pressing it again can send the form.
      if (!found && (afterPage === beforePage || seenPages.has(afterPage))) break;
      seenPages.add(afterPage);
    }
    this.stateCounter++;
    if (closed) {
      this.forms.delete(job.id);
      const url = page.url();
      await page.close().catch(() => undefined);
      return { found: false, closed: true, url, report: [], checks: [], followed, note: CLOSED_NOTE, state: this.stateCounter, ...held() };
    }
    if (!found) {
      const checks = await personChecks(page).catch(() => []);
      const waiting = mustClear(checks);
      const closedShadow = await hasClosedShadowRoot(page).catch(() => false);
      const note = account
        ? ACCOUNT_NOTE
        : waiting.length > 0
          ? "the site shows a robot check that only you can clear; fill again with visible: true to clear it in Tukole's window"
          : closedShadow
            ? `${followed.length > 0 ? `followed ${followed.map((w) => `"${w}"`).join(", then ")} and hit ` : ""}parts of this page inside a closed shadow root that can't be read, so no application form could be found`
            : sendButton !== null && followed.length === 0
              ? `no application form was found on the page, and its "${sendButton}" button sends a form, so it was not pressed`
              : (followed.length > 0 ? `followed ${followed.map((w) => `"${w}"`).join(", then ")} and still found no application form` : "no application form and no Apply button were found on the page") +
                (sendButton ? `; the page's "${sendButton}" button sends a form, so it was not pressed` : "");
      const url = page.url();
      await page.close().catch(() => undefined);
      return { found: false, ...(closedShadow ? { closedShadow: true } : {}), url, report: [], checks, followed, note, state: this.stateCounter, ...held() };
    }
    const { root, fields } = found;
    const closedShadow = await hasClosedShadowRoot(root).catch(() => false);
    // The page the form itself is on (a job system's frame inside a company's page counts as the job system's).
    // Elsewhere the user's address and private answers are left: any page can read a box as it is filled.
    const site = (() => {
      try {
        return new URL(root.url()).hostname;
      } catch {
        return "";
      }
    })();
    const known = jobSystemAt(root.url(), this.options.jobSystemHosts) !== null;
    const limits = { jobInUS: jobInUS(job.location ?? ""), privateKeys, ...(known ? {} : { unknownSite: site }) };
    // A refresh is a review of the same draft. Whatever is in a box stays: the user may have set it by hand.
    // An empty box is filled again, since a page that re-draws itself can wipe answers and a fact saved since
    // can answer a question left before. The one exception is an optional box Tukole ticked that is now
    // unticked: that is the user saying no.
    const keep = new Set<number>();
    const preserved: FilledField[] = [];
    const alreadyFilledKeys = new Set<string>();
    const sameKind = (a: string, b: string): boolean => a === b || (a === "prefilled" && b === "text") || (a === "text" && b === "prefilled");
    if (previous) {
      const values = await valuesOf(root, fields.map((field) => field.index));
      for (const field of fields) {
        const prior = previous.report.find((line) => line.label === field.label && sameKind(line.kind, field.kind));
        const present = values.get(field.index) != null;
        const unticked = !present && field.kind === "checkbox" && !field.required && prior?.action === "filled";
        if (!present && !unticked) continue;
        keep.add(field.index);
        const planned = present ? planField({ ...field, kind: field.kind === "prefilled" ? "text" : field.kind }, { inUS: limits.jobInUS }) : null;
        const key = prior?.answerKey ?? (planned?.action === "fill" ? planned.answerKey : null);
        if (present && key) alreadyFilledKeys.add(key);
        if (field.kind === "file" && present && prior?.action === "filled") {
          const sameFile = !previous.resumeAttached || (await fileStillAttached(root, previous.resumeAttached));
          preserved.push(sameFile ? prior : { ...prior, note: "kept the answer in the window" });
          continue;
        }
        preserved.push({
          label: field.label, kind: field.kind, required: field.required, answerKey: key,
          sensitive: prior?.sensitive === true || privateAsk(field.label, field.options),
          action: present ? "filled" : "needs_you", ask: !present && (prior?.ask ?? false),
          note: present ? "kept the answer in the window" : "left unticked, as it is in the window",
        });
      }
    }
    const newlyFilled = await fillForm(root, fields.filter((field) => !keep.has(field.index)), answers, remembered, signal, resumePath, { ...limits, alreadyFilledKeys });
    const report = [...preserved, ...newlyFilled];
    // An answer can make the form show a further question. Look again, and fill only what was not there before.
    for (let pass = 0; pass < 2; pass++) {
      await sleep(600);
      const seen = new Set(report.map((f) => f.label));
      const again = await readFields(root).catch(() => []);
      const done = new Set(tickLists(again).filter((list) => seen.has(list.question)).flatMap((list) => list.boxes.map((b) => b.index)));
      const extra = again.filter((f) => f.label !== "" && !seen.has(f.label) && !done.has(f.index));
      if (extra.length === 0) break;
      const filledKeys = new Set(report.filter((f) => f.action === "filled" && f.answerKey !== null).map((f) => f.answerKey!));
      report.push(...(await fillForm(root, extra, answers, remembered, signal, null, { ...limits, alreadyFilledKeys: filledKeys })));
    }
    const checks = await personChecks(page).catch(() => []);
    const personBoxes = (await uncheckedPersonBoxes(root)) ?? [];
    seen.push(report.map((f) => f.label).join("\n"));
    const fieldsAtFill: FormField[] = [];
    const shownAs = await answersOn(root, fieldsAtFill).catch(() => null);
    const attachedNow = resumePath !== null && newlyFilled.some((f) => f.action === "filled" && /^attached /.test(f.note));
    let resumeAttached: string | null = null;
    if (attachedNow) {
      resumeAttached = resumePath;
    } else if (previous?.resumeAttached && (await fileStillAttached(root, previous.resumeAttached))) {
      resumeAttached = previous.resumeAttached;
    }
    this.forms.set(job.id, { jobId: job.id, page, root, filledUrl: page.url(), frameUrl: root.url(), state: this.stateCounter, pressedAt: null, checks, found: true, report, seen, shownAs, fieldsAtFill, skippedPrivate: previous?.skippedPrivate, email: answers.get("email")?.value ?? null, resumeAttached });
    const filled = report.filter((f) => f.action === "filled").length;
    const leftForSite = report.filter((f) => f.heldForSite === true).map((f) => f.label);
    const baseNote = `filled ${filled} of ${report.length} questions; nothing was submitted`;
    const note = closedShadow ? `${baseNote}; some parts of this page are inside a closed shadow root that can't be read` : baseNote;
    return {
      found: true, url: page.url(), report, checks, ...(personBoxes.length > 0 ? { personBoxes } : {}), ...(closedShadow ? { closedShadow: true } : {}), followed, note, state: this.stateCounter, resumeAttached, ...held(),
      ...(known ? {} : { unknownSite: { site, left: leftForSite } }),
    };
    } finally {
      page.off("popup", onPopup);
      for (const popup of popups) {
        if (popup !== page) await popup.close().catch(() => undefined);
      }
    }
  }

  /**
   * A picture of the whole open form, saved on this machine. While it is taken, the answers to private questions and
   * every box showing one of the user's private values are hidden on the page (and drawn over in grey), then shown
   * again, so the picture never shows them. When they cannot be hidden, no picture is taken.
   */
  async screenshot(jobId: number, file: string, guard: PictureGuard): Promise<string | null> {
    const open = this.form(jobId);
    if (!open) return null;
    const { page, root } = open;
    const sources = guard.values.filter((v) => v.trim() !== "").map(escapeRegExp);
    const hidden: { frame: FormRoot; parts: number }[] = [];
    try {
      const own = await maskFrame(root, await privateFields(open, guard), sources);
      // A private question the page drew again since it was read cannot be hidden: no picture.
      if (own.missed > 0) throw new Error("a private question could not be found to hide");
      if (own.hidden > 0) hidden.push({ frame: root, parts: own.hidden });
      // Other frames on the page are looked at for a box showing a private value.
      for (const frame of page.frames()) {
        if (frame === root || sources.length === 0) continue;
        const other = await maskFrame(frame, [], sources).catch(() => ({ hidden: 0, missed: 0 }));
        if (other.hidden > 0) hidden.push({ frame, parts: other.hidden });
      }
    } catch {
      await unmaskPage(page);
      return null;
    }
    try {
      const covered = { mask: hidden.map(({ frame }) => frame.locator(`[${MASKED}]`)), maskColor: MASK_COLOR, timeout: 15_000 };
      await page
        .screenshot({ ...covered, path: file, fullPage: true })
        .catch(() => page.screenshot({ ...covered, path: file }))
        // The grey boxes are a second layer: the style sheet alone already hides every marked part.
        .catch(() => page.screenshot({ path: file, fullPage: true, timeout: 15_000 }));
      // Still all hidden after the picture: a page that drew a hidden part again meanwhile may have shown it, and
      // then the picture is not kept.
      const still = await Promise.all(
        hidden.map(({ frame }) =>
          frame
            .evaluate(({ masked, styleId }) => {
              let count = 0;
              const checkRoot = (n: Document | ShadowRoot): boolean => {
                const els = n.querySelectorAll(`[${masked}]`);
                count += els.length;
                if (els.length > 0 && !n.getElementById(styleId)) return false;
                for (const el of Array.from(n.querySelectorAll("*"))) {
                  if (el.shadowRoot && !checkRoot(el.shadowRoot)) return false;
                }
                return true;
              };
              if (!document.getElementById(styleId)) return 0;
              return checkRoot(document) ? count : 0;
            }, { masked: MASKED, styleId: MASK_STYLE })
            .catch(() => 0),
        ),
      );
      if (hidden.some((h, i) => (still[i] ?? 0) < h.parts)) {
        await rm(file, { force: true });
        return null;
      }
      return file;
    } finally {
      await unmaskPage(page);
    }
  }

  /** A local edit needs a new review and cannot reuse an earlier confirmation. */
  invalidateReview(open: OpenForm): void {
    open.state = ++this.stateCounter;
    open.shownAs = null;
  }

  /** The required questions still empty, read from the page as it stands now. */
  async gaps(jobId: number): Promise<string[]> {
    const open = this.form(jobId);
    return open ? unanswered(open.root).catch(() => []) : [];
  }

  /** The person checks on the open form now, looked at only. */
  async checksNow(jobId: number): Promise<PersonCheck[]> {
    const open = this.form(jobId);
    if (!open) return [];
    open.checks = await personChecks(open.page).catch(() => open.checks);
    return open.checks;
  }

  /**
   * Changes one answer on an open form to what the user said. Work-authorization and personal questions are not
   * changed here: those come only from the user's own saved answers. Nothing is submitted.
   */
  async change(jobId: number, question: string, answer: string): Promise<FormChange & { state: number }> {
    const open = this.form(jobId);
    if (!open) throw new Error("that job's form is not open; fill it first with fill_application");
    // No click made while changing an answer may send the form either.
    const changed = await holdingSubmits(open.root, () => this.changeOn(open.root, question, answer));
    if (changed.done) {
      open.state = ++this.stateCounter;
      open.shownAs = await answersOn(open.root).catch(() => null);
    }
    return { ...changed, state: open.state };
  }

  private async changeOn(root: FormRoot, question: string, answer: string): Promise<FormChange> {
    const fields = await readFields(root);
    const lists = tickLists(fields);
    const whichList = fieldFor(lists.map((list) => list.question), question);
    if (whichList >= 0) {
      const list = lists[whichList]!;
      // "Which countries are you authorized to work in?" or "I identify as (tick all)": never ticked from the chat.
      if (privateAsk(list.question, list.boxes.map((b) => b.option))) return { question: list.question, done: false, note: OWN_ONLY };
      const none = /^(none|nothing|no)$/i.test(answer.trim());
      const tick = none ? [] : tickedBy(list, answer);
      if (tick.length === 0 && !none) return { question: list.question, done: false, note: `none of the choices matches. The choices are: ${list.boxes.map((b) => b.option).join(" | ")}`, choices: list.boxes.map((b) => b.option) };
      for (const box of list.boxes) {
        const el = root.locator(`[data-tukole-field="${box.index}"]`).first();
        if (tick.includes(box.index)) await el.check({ timeout: 3000, force: true });
        else await el.uncheck({ timeout: 3000, force: true }).catch(() => undefined);
      }
      return { question: list.question, done: true, note: `ticked: ${list.boxes.filter((b) => tick.includes(b.index)).map((b) => b.option).join(", ") || "none"}` };
    }
    const at = fieldFor(fields.map((f) => f.label), question);
    if (at < 0) return { question, done: false, note: `no single question on the form matches that; the questions are: ${fields.map((f) => f.label).filter(Boolean).join(" | ").slice(0, 1500)}` };
    const field = fields[at]!;
    const plan = planField({ ...field, kind: field.kind === "prefilled" ? "text" : field.kind });
    // Pay is the one personal question set here (typed or picked from choices): it is never stored and never guessed, so
    // it reaches a form only when the user names the figure for this form. Mixed with anything private, it is still refused.
    // A pay list whose choices touch a private matter ("I need visa sponsorship") counts as mixed and stays refused.
    const pay = PAY.test(field.label) && (TYPED_KINDS.has(field.kind) || CHOICE_KINDS.has(field.kind)) && !privateAsk(field.label, field.options) && !field.options.some((o) => privateAnswer(o));
    // One box of a tick-box question is judged with its question and its sister boxes: "Which describe you: Asian".
    const list = field.kind === "checkbox" ? lists.find((l) => l.boxes.some((b) => b.index === field.index)) : undefined;
    const ownBox = field.kind === "checkbox" ? field.label.slice(field.label.lastIndexOf(": ") + 1) : "";
    const own =
      (plan.action === "fill" && plan.sensitive === true) ||
      (plan.action === "leave" && /work-authorization|personal question/.test(plan.reason)) ||
      privateAsk(field.label, field.options) ||
      (list !== undefined && privateAsk(list.question, list.boxes.map((b) => b.option))) ||
      (ownBox !== "" && PRIVATE_CHOICES.test(ownBox)) ||
      // A search box shows no choices until it is typed into: a private list is known there by the answer itself.
      (CHOICE_KINDS.has(field.kind) && isPrivateChoice(answer));
    if (keptEmpty(field)) return { question: field.label, done: false, note: KEPT_EMPTY };
    if (isPersonCheck(field)) return { question: field.label, done: false, note: PERSON_CHECK_LEFT };
    if (isPasswordField(field)) return { question: field.label, done: false, note: PASSWORD_LEFT };
    if (own && !pay) return { question: field.label, done: false, note: OWN_ONLY };
    // No box, a pay box included, ever takes private words from the chat ("I am a US citizen and a veteran",
    // "I need visa sponsorship"): those come only from the user's saved answers.
    if (privateAnswer(answer)) return { question: field.label, done: false, note: PRIVATE_VALUE };
    if (field.kind === "file" || resumeField(fields)?.index === field.index) return { question: field.label, done: false, note: "files are attached when the form is filled: approve a resume for this job, then fill the form again" };
    try {
      if (TYPED_KINDS.has(field.kind)) {
        await fillText(root, field.index, answer);
        return { question: field.label, done: true, note: "typed in" };
      }
      const key = plan.action === "fill" ? plan.answerKey : "";
      const place = key === "location" || /\b(state|province|city|office|payroll|location)\b/i.test(field.label);
      if (field.kind === "select" || field.kind === "radio" || field.kind === "yesno") {
        const option = chooseOption(field.options, answer) ?? (place ? field.options[placeChoice(field.options, answer)] : undefined);
        if (!option) return { question: field.label, done: false, note: `the choices are: ${field.options.join(" | ")}`, choices: field.options };
        // A short answer ("yes") can still land on a private choice ("Yes, I need visa sponsorship").
        if (privateAnswer(option)) return { question: field.label, done: false, note: PRIVATE_VALUE };
        await pickOption(root, field, option);
        return { question: field.label, done: true, note: `picked ${option}` };
      }
      if (field.kind === "combobox") {
        const kind = place ? "location" : key;
        const base = chooserFor(kind);
        // A search list shows its choices only once typed into, so private ones are caught here, before any click: a
        // pay list that shows one ("Yes, I need visa sponsorship") is mixed and refused, and no list hands one over.
        let mixed = false;
        const choose = (shown: readonly string[], wanted: string): number => {
          if (pay && shown.some((s) => privateAnswer(s))) {
            mixed = true;
            return -1;
          }
          const at = base(shown, wanted);
          if (at >= 0 && privateAnswer(shown[at]!)) {
            mixed = true;
            return -1;
          }
          return at;
        };
        const seen = new Set<string>();
        for (const text of searchTextsFor(kind, answer)) {
          const pick = await searchPick(root, field.index, text, { choose, wanted: answer, tryUnfiltered: kind === "country" });
          if (mixed) return { question: field.label, done: false, note: PRIVATE_VALUE };
          if (pick.picked) return { question: field.label, done: true, note: "picked " + pick.picked };
          for (const choice of pick.choices ?? []) seen.add(choice);
          if (!pick.opened || (seen.size > 0 && kind !== "country")) break;
        }
        const choices = seen.size > 0 ? [...seen] : await choicesOf(root, field.index);
        return { question: field.label, done: false, note: choices.length > 0 ? `that is not one of the choices. The choices are: ${choices.join(" | ")}` : "no choice in that box matches, and its list could not be read", choices };
      }
      if (field.kind === "checkbox") {
        const box = root.locator(`[data-tukole-field="${field.index}"]`).first();
        if (/^(no|off|untick|uncheck|false)$/i.test(answer.trim())) await box.uncheck({ timeout: 3000 });
        else await box.check({ timeout: 3000 });
        return { question: field.label, done: true, note: "set" };
      }
    } catch (err) {
      return { question: field.label, done: false, note: `the form would not take it: ${err instanceof Error ? (err.message.split("\n")[0] ?? "") : String(err)}` };
    }
    return { question: field.label, done: false, note: "this kind of field has to be set in the browser window" };
  }

  /**
   * Presses the form's own submit button, once, because the user said to. Refused while a required question is
   * empty or a person check is waiting for the user: Tukole never ticks, solves or skips one. Then it waits for the
   * job system to say the application went in. If the page asks for more, that is reported and the button is not
   * pressed again.
   */
  async submit(jobId: number): Promise<SubmitResult & { pressed: boolean; waitingChecks: string[] }> {
    // Marked before the first await, so a second call for the same form, made at the same moment, never presses too.
    if (this.sending.has(jobId)) {
      return { submitted: false, pressed: false, waitingChecks: [], problems: [], note: "this form is being sent right now; Tukole presses its button once. Wait for that answer" };
    }
    this.sending.add(jobId);
    try {
      return await this.sendOnce(jobId);
    } finally {
      this.sending.delete(jobId);
    }
  }

  private async sendOnce(jobId: number): Promise<SubmitResult & { pressed: boolean; waitingChecks: string[] }> {
    const open = this.form(jobId);
    if (!open) throw new Error("that job's form is not open; fill it and show it to the user first");
    const { page, root } = open;
    const formUrl = page.url();
    if (!open.found) {
      return { submitted: false, pressed: false, waitingChecks: [], problems: [], note: "no application form was found on that page, so nothing was pressed; the user applies on the site" };
    }
    if (open.pressedAt === open.state) {
      return { submitted: false, pressed: false, waitingChecks: [], problems: [], note: "the submit button was already pressed on this form as it stands; Tukole presses it once. Look at the form (a fresh picture with fill_application) before trying again" };
    }
    const notRead = { submitted: false, pressed: false, waitingChecks: [], problems: [], note: "not sent: the form could not be read just before sending, so its button was not pressed. Fill it again with fill_application and show the user the new picture" };
    const gaps = await unanswered(root).catch(() => null);
    if (gaps === null) return notRead;
    // A robot check known by its words ("I'm not a robot", "type the characters you see") is the user's to clear,
    // whether or not the form marks it required: the form is not sent while it is empty.
    const personBoxes = await uncheckedPersonBoxes(root);
    if (personBoxes === null) return notRead;
    if (personBoxes.length > 0) {
      return {
        submitted: false,
        pressed: false,
        waitingChecks: personBoxes,
        problems: [],
        note: "not sent: the form has a check that a person is there, which only the user clears. Fill it again with visible: true to open it in a window, the user clears the check there, then they say submit",
      };
    }
    const waiting = mustClear(await this.checksNow(jobId));
    if (gaps.length > 0) {
      return {
        submitted: false,
        pressed: false,
        waitingChecks: waiting.map(describeCheck),
        problems: gaps.map((label) => `no answer yet: ${label}`),
        note:
          "not sent: required questions are still empty; ask the user for these answers and put them in with change_form_answer, then they can say submit again" +
          (waiting.length > 0 ? ". The form also has a check that a person is there, which only the user clears" : ""),
      };
    }
    if (waiting.length > 0) {
      return {
        submitted: false,
        pressed: false,
        waitingChecks: waiting.map(describeCheck),
        problems: [],
        note: "not sent: the form has a check that a person is there, which only the user clears. Fill it again with visible: true to open it in a window, the user clears the check there, then they say submit",
      };
    }
    // The user said submit to the form they were shown. A page can add, tick or change answers after that; then it
    // is no longer that form, so it is not sent, and it has to be shown again first.
    const now = await answersOn(root).catch(() => null);
    if (now === null || open.shownAs === null) return notRead;
    const changes = formChanges(open.shownAs, now);
    if (changes.length > 0) {
      open.state = ++this.stateCounter;
      return {
        submitted: false,
        pressed: false,
        waitingChecks: [],
        problems: changes,
        note: "not sent: the form changed after the user last saw it, as listed. Fill it again with fill_application, show the user the new picture, and submit when they say so",
      };
    }
    let button = root.getByRole("button", { name: /submit/i }).filter({ visible: true });
    if ((await button.count()) !== 1) button = root.locator('button[type="submit"], input[type="submit"]').filter({ visible: true });
    // The user said submit: a form whose send button is a type="button" sending by script (Kula's) is sent by that
    // button, and only that one, of the form holding the filled fields.
    if ((await button.count()) !== 1) button = (await sendButton(root)) ?? button;
    if ((await button.count()) !== 1) {
      return { submitted: false, pressed: false, waitingChecks: [], problems: [], note: "the form's submit button could not be told apart from its other buttons, so it was not pressed; the user submits this one on the site" };
    }
    // What the page already said before the press ("Thank you for your interest in Acme") is not a confirmation, and
    // neither is a frame that was already at an address like ".../success-stories" before it.
    const saidBefore = new Map<unknown, Set<string>>();
    const wasAt = new Map<unknown, string>();
    for (const frame of page.frames()) {
      saidBefore.set(frame, new Set(lines(await frame.evaluate(() => document.body?.innerText ?? "").catch(() => ""))));
      wasAt.set(frame, frame === page.mainFrame() ? formUrl : frame.url());
    }
    // One-letter boxes the form had before the press (a PIN, a date written in boxes) are not a code page.
    const OWN_BOX = "data-tukole-own-box";
    await root.evaluate((mark) => {
      const markAll = (n: ParentNode): void => {
        n.querySelectorAll("input[maxlength='1']").forEach((el) => el.setAttribute(mark, ""));
        for (const el of Array.from(n.querySelectorAll("*"))) if (el.shadowRoot) markAll(el.shadowRoot);
      };
      markAll(document);
    }, OWN_BOX).catch(() => undefined);
    const codeBox = `input[maxlength='1']:not([${OWN_BOX}]):visible`;
    // The browser's own check of the boxes ("a URL", "an email") stops a send before it leaves; find that first.
    const invalid = await button
      .first()
      .evaluate((b) => {
        const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
        const closestDeep = (c: Element | null, sel: string): Element | null => {
          for (let cur = c; cur; cur = hostUp(cur)) if (cur.matches(sel)) return cur;
          return null;
        };
        const deepAll = (n: ParentNode, sel: string): Element[] => {
          const out: Element[] = [];
          const walk = (node: ParentNode): void => {
            for (const ch of Array.from(node.children)) {
              if (ch.matches(sel)) out.push(ch);
              if (ch.shadowRoot) walk(ch.shadowRoot);
              walk(ch);
            }
          };
          walk(n);
          return out;
        };
        const form = ((b as HTMLButtonElement).form ?? closestDeep(b, "form")) as HTMLFormElement | null;
        if (!form || form.noValidate || (b as HTMLButtonElement).formNoValidate) return [] as string[];
        const controls = [...new Set<Element>([...Array.from(form.elements), ...deepAll(form, "input, select, textarea")])];
        return controls
          .filter((el) => "checkValidity" in el && !(el as HTMLInputElement).checkValidity())
          .map((el) => {
            const box = el as HTMLInputElement;
            const label = (box.labels?.[0]?.textContent ?? box.getAttribute("aria-label") ?? box.name ?? "").replace(/\s+/g, " ").trim();
            return `${label || "a box"}: ${box.validationMessage || "not accepted by the form"}`;
          })
          .slice(0, 20);
      })
      .catch(() => [] as string[]);
    if (invalid.length > 0) {
      return { submitted: false, pressed: false, waitingChecks: [], problems: invalid, note: "not sent: the form itself would not take these answers as they are, so its button was not pressed. Put them right with change_form_answer, show the user, then they can say submit again" };
    }
    const problemsBefore = new Set(await problemsOn(root));
    // A button that is disabled or covered (a cookie banner) is never pressed: nothing went, and the user is told so.
    try {
      await button.first().click({ trial: true, timeout: 3000 });
    } catch {
      return { submitted: false, pressed: false, waitingChecks: [], problems: [], note: "not sent: the form's submit button could not be pressed (it is disabled or something covers it), so nothing went. The user looks at the form in a visible window (fill it again with visible: true)" };
    }
    await open.privateTab?.close().catch(() => undefined);
    open.privateTab = undefined;
    // From the press on, every request that writes (POST, PUT, PATCH) is watched with its answer: what went over the
    // wire decides whether the application went, before any words on the page do.
    const writes: Write[] = [];
    // The email the form holds at the press, read from its own box (the user may have changed it), compared without case.
    const emails = new Set<string>(open.email ? [open.email.trim().toLowerCase()] : []);
    const typed = await root
      .locator('input[type="email"], input[autocomplete="email"], input[name*="email" i], input[id*="email" i]')
      .evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value))
      .catch(() => [] as string[]);
    for (const value of typed) if (value.includes("@")) emails.add(value.trim().toLowerCase());
    const formFrame = "mainFrame" in root ? root.mainFrame() : root;
    // Where the form sends: the button's formaction overrides the form's action; no action sends to the page itself.
    const target = await button
      .first()
      .evaluate((b) => {
        const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
        const closestDeep = (c: Element | null, sel: string): Element | null => {
          for (let cur = c; cur; cur = hostUp(cur)) if (cur.matches(sel)) return cur;
          return null;
        };
        const el = b as HTMLButtonElement;
        const form = (el.form ?? closestDeep(el, "form")) as HTMLFormElement | null;
        const raw = el.getAttribute("formaction") ?? form?.getAttribute("action") ?? null;
        if (raw === null) return form ? document.URL : null;
        return new URL(raw, document.baseURI).href;
      })
      .catch(() => null);
    const place = (url: string): string => {
      try {
        const u = new URL(url);
        return `${u.origin}${u.pathname}`;
      } catch {
        return url;
      }
    };
    // A form sent by GET loads its target in the form's own frame with the answers in the query: that load is the
    // application, and its answer (a 404 at the target) says whether it was taken.
    const sendsByGet = (request: WireRequest): boolean => {
      if (request.method() !== "GET" || !request.isNavigationRequest() || request.frame() !== formFrame || target === null) return false;
      try {
        return new URL(request.url()).search.length > 1 && place(request.url()) === place(target);
      } catch {
        return false;
      }
    };
    const watch = (request: WireRequest): void => {
      if (!["POST", "PUT", "PATCH"].includes(request.method()) && !sendsByGet(request)) return;
      const body = (request.method() === "GET" ? queryText(request.url()) : (request.postData() ?? "")).toLowerCase();
      const entry: Write = {
        request,
        status: null,
        carries: [...emails].some((e) => body.includes(e) || body.includes(encodeURIComponent(e).toLowerCase())),
        navigates: request.isNavigationRequest() && request.frame() === formFrame,
        multipart: /multipart\/form-data/i.test(request.headers()["content-type"] ?? ""),
        toTarget: target !== null && place(request.url()) === place(target),
      };
      writes.push(entry);
      request
        .response()
        .then((response) => {
          entry.status = response?.status() ?? null;
        })
        .catch(() => undefined);
    };
    const resumeSent = open.resumeAttached && (await fileStillAttached(root, open.resumeAttached)) ? open.resumeAttached : null;
    open.resumeAttached = resumeSent;
    page.on("request", watch);
    try {
      const outcome = await this.pressAndRead(open, button, writes, { formUrl, saidBefore, wasAt, codeBox, problemsBefore });
      return { ...outcome, resumeSent };
    } finally {
      page.off("request", watch);
    }
  }

  /** Presses the button once and reads what came of it: over the wire first, then the page's words. */
  private async pressAndRead(
    open: OpenForm,
    button: ReturnType<FormRoot["locator"]>,
    writes: Write[],
    seen: { formUrl: string; saidBefore: Map<unknown, Set<string>>; wasAt: Map<unknown, string>; codeBox: string; problemsBefore: Set<string> },
  ): Promise<SubmitResult & { pressed: boolean; waitingChecks: string[] }> {
    const { page, root } = open;
    const { formUrl, saidBefore, wasAt, codeBox, problemsBefore } = seen;
    const application = (): Write | undefined => pickApplication(writes);
    open.pressedAt = open.state;
    try {
      await button.first().click({ timeout: 8000 });
    } catch {
      // The click may have gone through with the page slow to answer: it is never pressed again, and the application
      // counts as sent until the user says it did not go in.
      return { submitted: false, pressed: true, waitingChecks: [], problems: [], note: "the button was pressed, but the page did not answer in time, so the application may have gone in; it is recorded as sent, not confirmed. The user looks at the site before anything else" };
    }
    const deadline = Date.now() + SUBMIT_WAIT_MS;
    while (Date.now() < deadline) {
      await page.waitForTimeout(1000);
      for (const frame of page.frames()) {
        const before = saidBefore.get(frame) ?? new Set<string>();
        const text = lines(await frame.evaluate(() => document.body?.innerText ?? "").catch(() => ""))
          .filter((line) => !before.has(line))
          .join("\n")
          .slice(0, 4000);
        const at = frame === page.mainFrame() ? page.url() : frame.url();
        const sent = application();
        if (looksSubmitted(wasAt.get(frame) ?? "", at, text) && !(sent?.status != null && sent.status >= 400)) {
          return { submitted: true, pressed: true, waitingChecks: [], problems: [], note: "the job system showed its confirmation" };
        }
      }
      const codeBoxes = await root.locator(codeBox).count().catch(() => 0);
      const empty = codeBoxes >= 4 ? await root.locator(codeBox).evaluateAll((els) => els.some((el) => (el as HTMLInputElement).value === "")).catch(() => false) : false;
      if (empty) {
        const note = page.context() === this.windows.get(true)?.context
          ? "not finished yet: the site emailed the user a verification code and is waiting for it. Tukole does not read their mail; they type the code into the form in Tukole's window"
          : "not finished: the site emailed the user a verification code and is waiting for it. Tukole does not read their mail, and nobody can type into its hidden browser, so this application cannot be finished here; the user finishes it on the site themselves";
        return { submitted: false, pressed: true, waitingChecks: [], needsCode: true, problems: [], note };
      }
    }
    // Only what the page started saying after the press is about it: a notice that was there before
    // ("Applications close on Friday") is not, and neither is a message that says the application went in.
    const newLines: string[] = [];
    for (const frame of page.frames()) {
      const before = saidBefore.get(frame) ?? new Set<string>();
      for (const line of lines(await frame.evaluate(() => document.body?.innerText ?? "").catch(() => ""))) {
        if (!before.has(line) && line.length > 3 && line.length <= 240 && !newLines.includes(line)) newLines.push(line);
      }
    }
    // Over the wire first. Nothing written and the page where it was: nothing went. The application's request answered
    // 400 or more: it was turned down. Answered under 400 with the form gone: it went, confirmed or not. Only when it
    // was answered under 400 and the form is still there do the page's words decide.
    const main = application();
    const moved = page.url() !== formUrl;
    // Gone means the form's own questions are no longer shown with a button to send: the same form shown again at the
    // post's address has not gone, and a receipt with a search box, a "Submit another application" button or a
    // newsletter box in the form's place has.
    const asked = [...(open.shownAs?.keys() ?? [])];
    const shownNow = await answersOn(root).catch(() => null);
    const askedAgain = shownNow === null ? 0 : asked.filter((q) => shownNow.has(q)).length;
    const sendShown = await button.first().isVisible().catch(() => false);
    const formGone = asked.length === 0 ? !sendShown : !(sendShown && askedAgain * 2 >= asked.length);
    const marked = (await problemsOn(root)).filter((p) => !problemsBefore.has(p));
    const { problems, lost } = afterPress({ wrote: writes.length > 0, answer: main === undefined ? undefined : await answerOf(main), moved, formGone, marked, newLines });
    const later = mustClear(await personChecks(page).catch(() => []));
    return {
      submitted: false,
      pressed: true,
      waitingChecks: later.map(describeCheck),
      problems,
      pageSays: newLines.slice(0, 8),
      note:
        problems.length > 0
          ? "the form did not go in; it is asking for the things listed"
          : lost !== null
            ? `${lost === 0 ? "the site gave no answer" : `the site answered ${lost}, a server error,`} after the application reached it, so it may have saved it. It is recorded as sent, not confirmed, and the button is not pressed again; the user checks with the site or their email before applying again`
            : later.length > 0
              ? "the site is asking to confirm a person is there; the user finishes it in a visible window"
              : "the page did not confirm the application; it may or may not have gone in, so it is recorded as not confirmed",
    };
  }
}
