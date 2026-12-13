// The functions passed to evaluate() run inside the page, so this one file needs the browser's types.
/// <reference lib="dom" />
import type { Frame, Locator, Page } from "playwright-core";
import { tickLists, type FormField } from "./match.ts";
import { HOLD_AFTER_MS, holdSends, lastHold, letSendsGo } from "./send-hold.ts";
import { escapeRegExp } from "../strings.ts";

/** A page, or one frame inside it: many company sites show the form in a frame. */
export type FormRoot = Page | Frame;

/** The attribute that marks each field the reader found, so the filler can find it again. */
const MARK = "data-tukole-field";
/** The attribute put on the choices a search-and-pick box is showing, so one can be clicked. */
const CHOICE = "data-tukole-choice";
/** The attribute put for a moment on an element to be pressed in place of a field (its control, its label). */
const PRESS = "data-tukole-press";

/**
 * Reads the fields of the form on a page: each one's label, kind, whether it
 * is required, and its choices. It only looks; it changes nothing but a marker
 * attribute on each field. A radio group is reported once, as one field.
 */
export async function readFields(page: FormRoot): Promise<FormField[]> {
  return page.evaluate((mark) => {
    const REQUIRED_MARK = /(?:^\s*[*✱]\s*|[*✱]\s*(?:\(?\s*required\s*\)?\s*)?$)/i;
    const clean = (text: string | null | undefined): string =>
      (text ?? "")
        .replace(/\s+/g, " ")
        .replace(/^\s*[*✱]\s*/, "")
        .replace(/\s*[*✱]\s*(?:\(?\s*required\s*\)?\s*)?$/i, "")
        .trim();
    // Labels a widget gives itself that say what it is, not what it asks: they are no question.
    const GENERIC = /^(textbox|text box|text field|input|file[- ]?input|search|search\.\.\.|search…|select|select\.\.\.|select…|select an option\.*…?|choose\.*|combobox|null|undefined)$/i;
    const real = (text: string): string => (GENERIC.test(text) ? "" : text);

    // Words a person can read: an svg's fallback text ("SVGs not supported by this browser.") is not part of a label.
    const skipped = (node: Node): boolean => !!node.parentElement?.closest("svg, script, style, noscript");
    const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
    const closestDeep = (el: Element | null, sel: string): Element | null => {
      for (let c = el; c; c = hostUp(c)) if (c.matches(sel)) return c;
      return null;
    };
    const deepAll = (root: ParentNode, sel: string): Element[] => {
      const out: Element[] = [];
      const walk = (n: ParentNode): void => {
        for (const el of Array.from(n.children)) {
          if (el.matches(sel)) out.push(el);
          if (el.shadowRoot) walk(el.shadowRoot);
          walk(el);
        }
      };
      walk(root);
      return out;
    };
    const containsDeep = (outer: Element, inner: Element): boolean => {
      for (let c: Element | null = inner; c; c = hostUp(c)) if (c === outer) return true;
      return false;
    };
    const byIdDeep = (el: Element, id: string): HTMLElement | null => {
      for (let r: Node | null = el.getRootNode(); r; r = r instanceof ShadowRoot ? r.host.getRootNode() : null) {
        const hit = (r as Document | ShadowRoot).getElementById?.(id) as HTMLElement | null | undefined;
        if (hit) return hit;
      }
      return document.getElementById(id);
    };
    const textOf = (el: Element | null | undefined): string => {
      if (!el) return "";
      let out = "";
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!skipped(node)) out += node.textContent ?? "";
      return clean(out);
    };

    // A label that wraps its field often wraps help text too; the question is its first piece of text.
    const labelText = (label: Element): string => {
      if (deepAll(label, "input, textarea, select").length === 0) return textOf(label);
      const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!skipped(node) && clean(node.textContent)) return clean(node.textContent);
      }
      return "";
    };

    // The words of the elements an aria-labelledby names. When some of them are the question's own label
    // (an id ending in -label or _label), those alone: the others are help text ("Total 0 file selected").
    const byIds = (el: Element, ids: string | null | undefined): string => {
      if (!ids) return "";
      const parts = ids.split(/\s+/).map((id) => byIdDeep(el, id)).filter((p): p is HTMLElement => p !== null);
      const own = parts.filter((p) => /[-_]label$/i.test(p.id));
      return clean((own.length > 0 ? own : parts).map((p) => textOf(p)).join(" "));
    };

    // A container holding at most one visible field, never the whole form or page, so fallback searches cannot steal another field's label.
    const singleField = (node: Element | null | undefined): boolean =>
      !!node &&
      node.tagName !== "FORM" &&
      node.tagName !== "MAIN" &&
      node.tagName !== "BODY" &&
      deepAll(node, "input:not([type='hidden']):not([aria-hidden='true']), select, textarea, [role='combobox']:not(input)").length <= 1;

    // A file box is often labelled by its button ("Attach", "Upload"), with what it is for ("Resume/CV",
    // "Cover Letter") written on the group around it. Two boxes both called "Attach" cannot be told apart.
    const BUTTON_WORD = /^((attach|upload|choose|browse|select|add)( an?)?( new)?( files?)?s?|enter manually|dropbox|google drive|paste|drop or select\b.*|drag and drop\b.*|click to upload\b.*)$/i;
    const fileHeading = (el: Element): string => {
      const wrapped = byIds(el, closestDeep(el, "label")?.getAttribute("aria-labelledby"));
      if (wrapped && !BUTTON_WORD.test(wrapped)) return wrapped;
      const group = closestDeep(el, "[role='group'], fieldset, [class*='upload' i], [class*='file' i]");
      const named = byIds(group ?? el, group?.getAttribute("aria-labelledby"));
      if (named && !BUTTON_WORD.test(named)) return named;
      const id = clean(`${el.getAttribute("id") ?? ""} ${el.getAttribute("name") ?? ""}`).toLowerCase();
      if (/resume|cv\b/.test(id)) return "Resume/CV";
      if (/cover/.test(id)) return "Cover Letter";
      for (let node: Element | null = hostUp(el), depth = 0; node && depth < 5 && singleField(node); node = hostUp(node), depth++) {
        for (const near of deepAll(node, "legend, label, [class*='label' i], h2, h3, h4, h5")) {
          const text = textOf(near);
          if (!containsDeep(near, el) && text && text.length < 60 && !BUTTON_WORD.test(text)) return text;
        }
      }
      return "";
    };

    // The block a field sits in on systems that draw a label and its box apart (Chakra on Kula: the label's
    // "for" names another id; Workable: role="group" with aria-labelledby), and Lever's question blocks.
    const blockLabel = (el: Element): string => {
      const block = closestDeep(el, ".chakra-form-control, [role='group']");
      if (block && singleField(block)) {
        const named = real(byIds(block, block.getAttribute("aria-labelledby"))) || real(clean(block.getAttribute("aria-label")));
        if (named) return named;
      }
      const label = block && (block.classList.contains("chakra-form-control") || singleField(block))
        ? deepAll(block, "label").find((l) => !containsDeep(l, el) && deepAll(l, "input, select, textarea").length === 0)
        : undefined;
      if (label && real(textOf(label))) return real(textOf(label));
      const lever = closestDeep(el, ".application-question")?.querySelector(".application-label .text, .application-label");
      if (lever && !containsDeep(lever, el) && real(textOf(lever))) return real(textOf(lever));
      return "";
    };

    // Showing on the page: not inside a closed tab panel or any other hidden block. display:none on a block is
    // not inherited, so a box's own style says nothing about the panel around it; checkVisibility does.
    const visible = (el: Element | null | undefined): boolean => {
      if (!el) return false;
      const check = (el as Element & { checkVisibility?: (options?: Record<string, boolean>) => boolean }).checkVisibility;
      if (typeof check === "function") return check.call(el, { visibilityProperty: true, checkVisibilityCSS: true });
      const style = getComputedStyle(el);
      return style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
    };

    const labelOf = (el: Element): string => {
      const input = el as HTMLInputElement;
      const own = input.labels && input.labels.length > 0 ? real(labelText(input.labels[0]!)) : "";
      if (own && input.type === "file" && BUTTON_WORD.test(own)) return fileHeading(el) || own;
      if (own) return own;
      // The names the page gives the field for screen readers: aria-labelledby first, as the accessibility rules do.
      const labelled = real(byIds(el, el.getAttribute("aria-labelledby")));
      if (labelled) return labelled;
      const aria = real(clean(el.getAttribute("aria-label")));
      if (aria) return aria;
      // A choice drawn over a hidden radio or tick box (Rippling's sms_opt_in) is named by what stands for it.
      const standIn = closestDeep(el, "[role='radio'], [role='checkbox']");
      const drawn = standIn && standIn !== el ? real(byIds(standIn, standIn.getAttribute("aria-labelledby"))) || real(clean(standIn.getAttribute("aria-label"))) : "";
      if (drawn) return drawn;
      if (input.type === "file") {
        const heading = fileHeading(el);
        if (heading) return heading;
      }
      const block = blockLabel(el);
      if (block) return block;
      const shadowHost = el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null;
      if (shadowHost && singleField(shadowHost)) {
        const hostLabel = real(byIds(shadowHost, shadowHost.getAttribute("aria-labelledby"))) || real(clean(shadowHost.getAttribute("aria-label"))) || real(clean(shadowHost.getAttribute("label")));
        if (hostLabel) return hostLabel;
      }
      // Fall back to the nearest label-like text in the field's own single-field block.
      for (let node: Element | null = hostUp(el), depth = 0; node && depth < 4 && singleField(node); node = hostUp(node), depth++) {
        const near = deepAll(node, "label, legend, [class*='label' i]")[0] ?? deepAll(node, "h2, h3, h4, h5")[0];
        if (near && !containsDeep(near, el) && real(textOf(near))) return real(textOf(near));
      }
      // A name made up by the page ("FnqjrCE2FL", Rippling's phone country list) says nothing a person can read.
      const name = clean(el.getAttribute("name") ?? shadowHost?.getAttribute("name"));
      const madeUp = /^[A-Za-z0-9]{8,}$/.test(name) && /[A-Z]/.test(name) && /[a-z]/.test(name) && /\d/.test(name);
      const placeholder = real(clean(el.getAttribute("placeholder") ?? shadowHost?.getAttribute("placeholder")));
      if (placeholder) return placeholder;
      // A list with no words of its own inside a phone number's block (Rippling's, showing "+1 US") is that number's
      // country code, whatever name the page made up for it.
      if ((el.getAttribute("role") === "combobox" || el.tagName === "SELECT") && closestDeep(el, "[data-testid*='phone' i], [class*='phone' i], [id*='phone' i]")) return "Phone country code";
      // Rippling wraps custom question prompts in a <p> up to 7 ancestors above [data-testid="field"].
      // Checked after placeholder (so placeholder-only inputs keep it) and only before the field (never trailing help/error <p>).
      for (let node: Element | null = hostUp(el), depth = 0; node && depth < 8 && singleField(node); node = hostUp(node), depth++) {
        let hit = false;
        let prompt = "";
        const scan = (root: ParentNode): void => {
          for (const ch of Array.from(root.children)) {
            if (prompt || hit) return;
            if (ch === el) {
              hit = true;
              return;
            }
            if (ch.tagName === "P" && !containsDeep(ch, el) && visible(ch)) {
              const text = real(textOf(ch));
              if (text && text.length <= 200) {
                prompt = text;
                return;
              }
            }
            if (ch.shadowRoot) scan(ch.shadowRoot);
            scan(ch);
          }
        };
        scan(node);
        if (prompt) return prompt;
      }
      return madeUp ? "" : real(name);
    };

    const groupLabel = (el: Element): string => {
      const group = closestDeep(el, "fieldset, [role='radiogroup'], [role='group']");
      if (group) {
        if (real(clean(group.getAttribute("aria-label")))) return clean(group.getAttribute("aria-label"));
        const named = real(byIds(group, group.getAttribute("aria-labelledby")));
        if (named) return named;
        const legend = deepAll(group, "legend, [class*='label' i], label")[0];
        if (legend && deepAll(legend, "input").length === 0 && real(textOf(legend))) return textOf(legend);
      }
      // Lever writes the question in the block's .application-label, outside the labels round each choice.
      const lever = closestDeep(el, ".application-question")?.querySelector(".application-label .text, .application-label");
      if (lever && deepAll(lever, "input").length === 0) return textOf(lever);
      // Breezy and similar forms wrap one question (its heading and choices) in a .question block.
      const question = closestDeep(el, "[class~='question']");
      if (question) {
        const head = deepAll(question, "legend, [class*='question-title' i], [class*='label' i]")[0] ?? deepAll(question, "h2, h3, h4, h5")[0];
        if (head && deepAll(head, "input").length === 0 && real(textOf(head))) return real(textOf(head));
      }
      return "";
    };

    // The first sentence of the paragraph just before a block, when no other field stands between them.
    const explanationBefore = (node: Element): string => {
      for (let at: Element | null = node, depth = 0; at && depth < 5; at = hostUp(at), depth++) {
        for (let prev = at.previousElementSibling, n = 0; prev && n < 2; prev = prev.previousElementSibling, n++) {
          if (deepAll(prev, "input, select, textarea, [role='combobox'], [role='radio'], [role='checkbox']").length > 0) return "";
          const text = textOf(prev);
          if (text) return (/^.{10,}?[.!?](?=\s|$)/.exec(text)?.[0] ?? text).slice(0, 150);
        }
      }
      return "";
    };

    // Not part of the application: a cookie banner's own tick boxes, a phone box's country search, a page's "autofill from resume".
    const NOT_FORM = "#CybotCookiebotDialog, #onetrust-consent-sdk, #onetrust-banner-sdk, #usercentrics-root, .cc-window, [id*='cookie' i][role='dialog'], [aria-label*='cookie' i], [class*='cookie-banner' i], [class*='cookieBanner'], .iti__dropdown-content, .iti__country-list";
    const autofillBox = (el: Element): boolean => {
      if (el.getAttribute("data-testid") === "resume-upload-input") return true;
      if (closestDeep(el, "[class*='autofill' i]:not([class*='no-autofill' i])")) return true;
      // A box whose nearest heading offers to fill the form from a resume.
      for (let node: Element | null = hostUp(el), depth = 0; node && depth < 5; node = hostUp(node), depth++) {
        const heading = deepAll(node, "p, h1, h2, h3, h4, h5, h6, legend, label, span")[0];
        if (heading && !containsDeep(heading, el) && /^autofill\b/i.test(textOf(heading))) return true;
        if (deepAll(node, "input, select, textarea").length > 2) break;
      }
      return false;
    };

    // Which entry of an education or work list a field sits in, or -1 when it is not in one.
    const ENTRY = "[data-test-id='education'], [data-test-id='experience'], [data-test-id='employment'], [data-ui='education'] li, [data-ui='experience'] li, [class*='education--' i], [class*='employment--' i]";
    const entryOf = (el: Element): number => {
      const id = `${el.getAttribute("id") ?? ""} ${el.getAttribute("name") ?? ""}`;
      const numbered = /\b(?:education|experience|employment|work_?history|jobs?|schools?)\s*\[(\d+)\]/i.exec(id) ?? /--(\d+)\b/.exec(id);
      if (numbered) return Number(numbered[1]);
      const block = closestDeep(el, ENTRY);
      if (block) {
        const parent = block.parentElement;
        const same = parent ? Array.from(parent.children).filter((c) => c.tagName === block.tagName && c.getAttribute("data-test-id") === block.getAttribute("data-test-id")) : [block];
        return Math.max(0, same.indexOf(block));
      }
      return -1;
    };
    // Whether that list is of schools or of jobs, when the page says so.
    const sectionOf = (el: Element): "education" | "work" | "" => {
      if (closestDeep(el, "[data-test-id='education'], [data-ui='education'], [class*='education--' i]")) return "education";
      if (closestDeep(el, "[data-test-id='experience'], [data-test-id='employment'], [data-ui='experience'], [class*='employment--' i]")) return "work";
      const id = `${el.getAttribute("id") ?? ""} ${el.getAttribute("name") ?? ""}`;
      return /\b(?:education|schools?)\s*\[/i.test(id) ? "education" : /\b(?:experience|employment|work_?history|jobs?)\s*\[/i.test(id) ? "work" : "";
    };

    // Clear markers from an earlier read so hidden fields (e.g. a previous step or collapsed branch) cannot keep old numbers and collide with newly visible fields.
    for (const stale of deepAll(document, `[${mark}]`)) stale.removeAttribute(mark);

    const fields: { index: number; label: string; kind: string; required: boolean; options: string[]; name?: string; hint?: string; entry?: number; section?: "education" | "work" }[] = [];
    const seenGroups = new Set<string>();
    // Lists drawn without an input (Rippling's EEO questions) are a div with role=combobox.
    const controls = deepAll(document, "input, textarea, select, [role='combobox']:not(input):not(select):not(textarea)").filter(
      (el) => !(el.tagName !== "INPUT" && el.tagName !== "SELECT" && el.tagName !== "TEXTAREA" && deepAll(el, "input, select, textarea").length > 0),
    );

    // Some job systems mark a question as required on its label, with a class, and nowhere on the input.
    const markedRequired = (label: Element | null | undefined): boolean => !!label && (/required/i.test(String(label.className)) || REQUIRED_MARK.test((label.textContent ?? "").trim()));
    // A star drawn beside the label rather than in it (Rippling: <span id="field-4-label">Résumé</span><span>*</span>).
    const starBeside = (el: Element): boolean => {
      const ids = (el.getAttribute("aria-labelledby") ?? closestDeep(el, "label")?.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter((id) => /[-_]label$/i.test(id));
      return ids.some((id) => {
        const label = byIdDeep(el, id);
        const next = label?.nextElementSibling;
        return !!label && (/^[*✱]$/.test((next?.textContent ?? "").trim()) || /^[*✱]$/.test((label.previousElementSibling?.textContent ?? "").trim()));
      });
    };
    // An upload marked required on the group around it, not on its file box (Greenhouse: <div role="group"
    // aria-labelledby="upload-label-resume" aria-required="true">, with the star in that label). Only a group holding
    // this one file box speaks for it.
    const uploadGroupRequired = (el: Element): boolean => {
      const group = closestDeep(el, "[role='group']");
      if (!group || deepAll(group, "input[type='file']").length !== 1) return false;
      if (group.getAttribute("aria-required") === "true") return true;
      return (group.getAttribute("aria-labelledby") ?? "").split(/\s+/).some((id) => id !== "" && markedRequired(byIdDeep(group, id)));
    };
    const byIdFirst = (el: Element, ids: string | null | undefined): Element | null => {
      if (!ids) return null;
      const parts = ids.split(/\s+/).map((id) => byIdDeep(el, id)).filter((p): p is HTMLElement => p !== null);
      return parts.find((p) => /[-_]label$/i.test(p.id)) ?? parts[0] ?? null;
    };
    const questionLabel = (el: Element): Element | null => {
      const input = el as HTMLInputElement;
      if (input.labels && input.labels.length > 0) return input.labels[0]!;
      const labelled = byIdFirst(el, el.getAttribute("aria-labelledby"));
      if (labelled) return labelled;
      const localRoot = (el.getRootNode() as Document | ShadowRoot) ?? document;
      const named = input.name ? (localRoot.querySelector(`label[for="${CSS.escape(input.name)}"]`) ?? document.querySelector(`label[for="${CSS.escape(input.name)}"]`)) : null;
      if (named) return named;
      const entry = closestDeep(el, "fieldset, [role='radiogroup'], [role='group'], [class*='field-entry' i], [class*='fieldEntry' i]");
      if (entry && singleField(entry)) {
        const groupNamed = byIdFirst(entry, entry.getAttribute("aria-labelledby"));
        if (groupNamed) return groupNamed;
      }
      const entryLabel = entry ? deepAll(entry, "legend, label, [class*='question-title' i]")[0] ?? null : null;
      if (entryLabel) return entryLabel;
      return (
        closestDeep(el, ".application-question")?.querySelector(".application-label .text, .application-label") ??
        (closestDeep(el, "[class~='question']") ? deepAll(closestDeep(el, "[class~='question']")!, "h2, h3, h4, h5")[0] ?? null : null)
      );
    };

    // A yes-or-no question drawn as two buttons (with a hidden tick box behind them) is one question with two choices.
    for (const widget of deepAll(document, "[class*='yesno' i], [role='group']:has(> button[aria-pressed])")) {
      const buttons = Array.from(widget.querySelectorAll(":scope > button, :scope > [role='button']")).filter((b) => /^(yes|no)$/i.test((b.textContent ?? "").trim()));
      if (buttons.length !== 2 || !visible(widget) || new Set(buttons.map((b) => clean(b.textContent).toLowerCase())).size !== 2) continue;
      if (widget.matches("[role='group']") && buttons.some((b) => !b.hasAttribute("aria-pressed"))) continue;
      const hidden = deepAll(widget, "input")[0] ?? null;
      const label = byIdFirst(widget, widget.getAttribute("aria-labelledby")) || (hidden && questionLabel(hidden)) || questionLabel(widget);
      const index = fields.length;
      widget.setAttribute(mark, String(index));
      fields.push({ index, label: textOf(label) || clean(widget.getAttribute("aria-label")), kind: "yesno", required: markedRequired(label) || widget.getAttribute("aria-required") === "true", options: buttons.map((b) => clean(b.textContent)) });
    }

    for (const el of controls) {
      const input = el as HTMLInputElement;
      const tag = el.tagName;
      let type = tag === "TEXTAREA" ? "textarea" : tag === "SELECT" ? "select" : tag !== "INPUT" ? "combobox" : (input.type || "text").toLowerCase();
      // A text box that is really a search-and-pick list cannot simply be typed into.
      if (el.getAttribute("role") === "combobox" || el.hasAttribute("aria-autocomplete")) type = "combobox";
      if (["hidden", "submit", "button", "reset", "image", "search", "password"].includes(type)) continue;
      if (closestDeep(el, NOT_FORM)) continue;
      // Ignore header/nav language switchers ("Select language, current: English") outside forms chrome.
      if (
        (tag === "SELECT" || type === "combobox") &&
        (/^(?:select|choose|change)\s+(?:your\s+|site\s+|display\s+)?language\b/i.test(el.getAttribute("aria-label") ?? "") ||
          (closestDeep(el, "header, nav") !== null && !closestDeep(el, "form") && /(language|locale)/i.test(`${String(el.className)} ${String(hostUp(el)?.className ?? "")} ${el.getAttribute("aria-label") ?? ""}`)))
      ) {
        continue;
      }
      // A phone box's own country button (Recruitee's "Select country calling code: Netherlands", the country list of
      // react-phone-number-input) is part of the phone question, not one of its own: the filler sets the number's code.
      if (closestDeep(el, ".PhoneInputCountry") || ((tag !== "INPUT" || type === "combobox") && closestDeep(el, ".PhoneInput")) || /^select country (calling )?code\b/i.test(el.getAttribute("aria-label") ?? "")) continue;
      // A box that only offers to fill the form from a resume is not a question on the form.
      if (type === "file" && autofillBox(el)) continue;
      // A radio or tick box drawn over (Workable, styled Yes/No) is kept when what stands for it is showing.
      const standIn = type === "radio" || type === "checkbox" ? (closestDeep(el, "[role='radio'], [role='checkbox']") ?? input.labels?.[0] ?? null) : null;
      const drawnOver = standIn !== null && visible(standIn);
      // File inputs are often hidden behind a styled button, so the block they sit in must be showing; every
      // other field must be showing itself.
      if (type === "file" ? !visible(el) && !visible(hostUp(el)) : !visible(el) && !drawnOver) continue;
      // A hidden twin that a styled drop-down keeps for its own checks is not a field.
      if (type !== "file" && !drawnOver && (el.getAttribute("aria-hidden") === "true" || input.tabIndex === -1) && tag === "INPUT") continue;

      if (type === "text" || type === "combobox") {
        // Only a block that holds this one field says anything about it: a form or a group of fields holds others' parts too.
        const alone = (node: Element | null | undefined): Element | null => (node && deepAll(node, "input:not([type='hidden']), select, textarea, [role='combobox']:not(input)").length <= 1 ? node : null);
        const block = alone(closestDeep(el, ".chakra-form-control, [role='group']"));
        // Kula's search boxes open a Chakra popover of choices; Lever's location box a list of places.
        if (type === "text" && (el.getAttribute("aria-haspopup") === "dialog" || closestDeep(el, ".chakra-popover__anchor, [id^='popover-trigger']") || block?.querySelector(".chakra-popover__popper, .chakra-popover__content, [id^='popover-content']") || alone(hostUp(el))?.querySelector(".dropdown-container, .dropdown-results"))) type = "combobox";
        // A box that opens a calendar takes a date picked from it, not typed words.
        const cls = String(input.className ?? "");
        const placeholder = el.getAttribute("placeholder") ?? "";
        if (type === "text" && (closestDeep(el, ".react-datepicker-wrapper, .react-datepicker__input-container") || /(^|[\s_-])date|datepicker/i.test(cls) || /^(mm|dd|yyyy)[\/.-](mm|dd|yy|yyyy)\b|^select (a )?date$|^pick (a )?date$/i.test(placeholder.trim()) || hostUp(el)?.querySelector("[data-ui='calendar-icon'], [class*='calendar-icon' i]"))) type = "date";
      }

      const index = fields.length;
      if (type === "radio") {
        const name = input.name || `radio-${index}`;
        if (seenGroups.has(name)) continue;
        seenGroups.add(name);
        const members = controls.filter((c) => (c as HTMLInputElement).type === "radio" && (c as HTMLInputElement).name === input.name && (input.name !== "" || c === el));
        members.forEach((member) => member.setAttribute(mark, String(index)));
        // A lone consent choice sits beside its explanation, not under a question of its own.
        const consent = closestDeep(el, "[class*='consent' i]");
        const group = closestDeep(el, "fieldset, [role='radiogroup'], [role='group']");
        let consentLabel = "";
        if (consent) {
          // Ashby: the channel ("SMS") is written above its two choices; the choice reads "Yes - I consent to ...".
          const channel = textOf(closestDeep(el, "li")?.querySelector("p[class*='consentRadioGroupItemLabel' i], [class*='ItemLabel' i]"));
          const said = (closestDeep(members[0] ?? null, "label") ? textOf(closestDeep(members[0] ?? null, "label")) : "") || textOf(consent);
          const what = said.replace(/^yes\s*[-–,:]?\s*/i, "").replace(/\s*no\s*[-–].*$/i, "");
          consentLabel = `Consent: ${[channel, what].filter(Boolean).join(" – ")}`.slice(0, 100);
        } else if (!groupLabel(el) && /\bconsent\b|\bopt[ _-]?in\b|\bagree/i.test(`${input.name} ${members.map((m) => labelOf(m)).join(" ")}`)) {
          // Rippling: two consent choices ("Yes - I consent to receiving text messages") with no label of their own,
          // under the paragraph that says what is asked.
          const said = explanationBefore(group ?? el);
          if (said) consentLabel = `Consent: ${said}`;
        }
        const qParent = closestDeep(el, "[class~='question']");
        fields.push({
          index,
          label: groupLabel(el) || consentLabel || labelOf(el),
          kind: "radio",
          required:
            members.some((m) => (m as HTMLInputElement).required || m.getAttribute("aria-required") === "true") ||
            markedRequired(group ? deepAll(group, "legend, label")[0] : null) ||
            markedRequired(closestDeep(el, ".application-question")?.querySelector(".application-label .text")) ||
            markedRequired(qParent ? deepAll(qParent, "h2, h3, h4, h5")[0] : null),
          options: members.map((m) => labelOf(m)),
        });
        continue;
      }

      // Tick boxes that are the choices of one question carry the question in front of their own words.
      if (type === "checkbox") {
        const group = closestDeep(el, "fieldset, [role='group'], .application-question, [class~='question']");
        const boxes = group ? deepAll(group, "input[type='checkbox']").length : 0;
        const askedEl = group
          ? (deepAll(group, "legend, label[class*='title' i], label[class*='heading' i], [class*='question-title' i], .application-label .text")[0] ?? deepAll(group, "h2, h3, h4, h5")[0] ?? null)
          : null;
        const asked = askedEl ? textOf(askedEl) : "";
        const own = labelOf(el);
        if (boxes >= 2 && asked && asked !== own) {
          el.setAttribute(mark, String(index));
          fields.push({ index, label: `${asked}: ${own}`.slice(0, 200), kind: "checkbox", required: markedRequired(askedEl) || input.required, options: [], name: input.id || input.name || "" });
          continue;
        }
      }

      if (type === "text" && input.value.trim() !== "") type = "prefilled";
      el.setAttribute(mark, String(index));
      const rawLabel = input.labels?.[0]?.textContent ?? "";
      const entry = type === "file" ? -1 : entryOf(el);
      const section = entry >= 0 ? sectionOf(el) : "";
      const shadowHost = el.getRootNode() instanceof ShadowRoot ? (el.getRootNode() as ShadowRoot).host : null;
      const hostReq = !!shadowHost && singleField(shadowHost) && (shadowHost.hasAttribute("required") || shadowHost.getAttribute("aria-required") === "true");
      const hint = type === "file" ? clean(["data-testid", "data-ui", "data-qa"].map((a) => el.getAttribute(a) ?? shadowHost?.getAttribute(a) ?? "").join(" ")) : "";
      fields.push({
        index,
        label: labelOf(el),
        kind: type,
        required:
          input.required || el.getAttribute("aria-required") === "true" || hostReq || REQUIRED_MARK.test(rawLabel.trim()) || markedRequired(questionLabel(el)) || starBeside(el) || (type === "file" && uploadGroupRequired(el)),
        options: type === "select" ? Array.from((el as HTMLSelectElement).options).map((o) => clean(o.textContent)).filter(Boolean) : [],
        name: input.id || input.name || "",
        ...(hint ? { hint } : {}),
        ...(entry >= 0 ? { entry } : {}),
        ...(section ? { section } : {}),
      });
    }
    return fields;
  }, MARK);
}

/**
 * Whether any closed author shadow root exists on the page (never descends into closed or user-agent roots).
 * Used only to warn the user that parts of the page cannot be read.
 */
export async function hasClosedShadowRoot(root: FormRoot): Promise<boolean> {
  const page = pageOf(root);
  let cdp: Awaited<ReturnType<ReturnType<Page["context"]>["newCDPSession"]>> | null = null;
  try {
    cdp = await page.context().newCDPSession(page);
    const { root: doc } = (await cdp.send("DOM.getDocument", { depth: -1, pierce: true })) as {
      root?: { shadowRoots?: { shadowRootType?: string; children?: unknown[] }[]; children?: unknown[]; contentDocument?: unknown };
    };
    const scan = (node: { shadowRoots?: { shadowRootType?: string; children?: unknown[] }[]; children?: unknown[]; contentDocument?: unknown } | undefined): boolean => {
      if (!node) return false;
      for (const sr of node.shadowRoots ?? []) {
        if (sr.shadowRootType === "closed") return true;
        if (sr.shadowRootType === "open" && scan(sr as typeof node)) return true;
      }
      for (const child of node.children ?? []) if (scan(child as typeof node)) return true;
      if (node.contentDocument && scan(node.contentDocument as typeof node)) return true;
      return false;
    };
    return scan(doc);
  } catch {
    return false;
  } finally {
    await cdp?.detach().catch(() => undefined);
  }
}

/** When a saved "when can you start" answer is in words ("after two weeks' notice"), a date box gets thirty days from today. */
const START_IN_DAYS = 30;

/** A day for a date box: the day the answer names, or thirty days from now when the answer is in words. */
export function dayFor(answer: string, today = new Date()): Date {
  const text = answer.trim();
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|T|\s)/.exec(text);
  if (iso) {
    const [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    const local = new Date(y, m - 1, d);
    if (local.getFullYear() === y && local.getMonth() === m - 1 && local.getDate() === d) return local;
  }
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (slash) {
    const [m, d, y] = [Number(slash[1]), Number(slash[2]), Number(slash[3])];
    const local = new Date(y, m - 1, d);
    if (local.getFullYear() === y && local.getMonth() === m - 1 && local.getDate() === d) return local;
  }
  const named = /\d{4}|\d{1,2}\/\d{1,2}/.test(text) ? new Date(text) : new Date(NaN);
  if (!Number.isNaN(named.getTime())) return named;
  const day = new Date(today);
  day.setDate(day.getDate() + START_IN_DAYS);
  return day;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The page a form root belongs to: the page itself, or the page around a frame. */
function pageOf(root: FormRoot): Page {
  return "mainFrame" in root ? root : root.page();
}

/** How a date box takes a date: typed into a browser's own date box, picked from a calendar, or neither. */
async function dateKind(root: FormRoot, index: number): Promise<"native" | "picker" | ""> {
  return root
    .locator(`[${MARK}="${index}"]`)
    .first()
    .evaluate((el) => {
      const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
      const closestDeep = (c: Element | null, sel: string): Element | null => {
        for (let cur = c; cur; cur = hostUp(cur)) if (cur.matches(sel)) return cur;
        return null;
      };
      const input = el as HTMLInputElement;
      if (input.type === "date") return "native";
      const placeholder = input.placeholder ?? "";
      const picker =
        closestDeep(el, ".react-datepicker-wrapper, .react-datepicker__input-container") !== null ||
        /(^|[\s_-])date|datepicker/i.test(String(input.className)) ||
        /pick date|select (a )?date|mm\/dd|dd\/mm|mm\/yyyy|mm\/yy\b/i.test(placeholder) ||
        hostUp(el)?.querySelector("[data-ui='calendar-icon'], [class*='calendar-icon' i]") != null;
      return picker ? "picker" : "";
    }, undefined, { timeout: 2000 })
    .catch(() => "" as const) as Promise<"native" | "picker" | "">;
}

/**
 * Sets a calendar to a day by clicking it, the way a person does: react-datepicker (Kula) steps its
 * header to the year (and month) with its own arrows and then takes a click on the month or the day;
 * Workable's month list takes a click on the month's name and then the year's. Typing is ignored by
 * these widgets, and Enter picks whatever they have highlighted (today's month), so neither is used.
 * Returns false when no calendar opened, or it would not reach the day.
 */
async function pickOnCalendar(root: FormRoot, index: number, day: Date): Promise<boolean> {
  const box = root.locator(`[${MARK}="${index}"]`).first();
  const clicked = await box.click({ timeout: 3000 }).then(() => true).catch(() => false);
  if (!clicked) return false;
  const picker = root.locator(".react-datepicker").filter({ visible: true }).first();
  const listbox = root.locator("[role='listbox']").filter({ visible: true }).first();
  let which: "react" | "list" | "" = "";
  for (let waited = 0; waited < 1500 && which === ""; waited += 150) {
    if (await picker.isVisible().catch(() => false)) which = "react";
    else if (await listbox.isVisible().catch(() => false)) which = "list";
    else await sleep(150);
  }
  const year = day.getFullYear();
  const month = day.getMonth();
  if (which === "react") {
    const monthMode = (await picker.locator(".react-datepicker__month-text").count().catch(() => 0)) > 0;
    const headerText = async (): Promise<string> => (await picker.locator(".react-datepicker-year-header, .react-datepicker__current-month, .react-datepicker__header").first().innerText({ timeout: 1000 }).catch(() => "")).replace(/\s+/g, " ").trim();
    // How far the calendar is from the wanted month or year: negative means step back.
    const distance = async (): Promise<number | null> => {
      const header = (await headerText()).toLowerCase();
      const shownYear = Number(/\b(\d{4})\b/.exec(header)?.[1] ?? NaN);
      if (Number.isNaN(shownYear)) return null;
      if (monthMode) return year - shownYear;
      const shownMonth = MONTHS.findIndex((m) => header.includes(m) || header.includes(m.slice(0, 3)));
      return shownMonth < 0 ? null : (year - shownYear) * 12 + (month - shownMonth);
    };
    for (let steps = 0; steps < 240; steps++) {
      const away = await distance();
      if (away === null) return false;
      if (away === 0) break;
      const arrow = picker.locator(away < 0 ? ".react-datepicker__navigation--previous" : ".react-datepicker__navigation--next").first();
      if (!(await arrow.click({ timeout: 1500 }).then(() => true).catch(() => false))) return false;
    }
    if ((await distance()) !== 0) return false;
    const target = monthMode
      ? picker.locator(`.react-datepicker__month-${month}`).first()
      : picker.locator(`.react-datepicker__day--${String(day.getDate()).padStart(3, "0")}:not(.react-datepicker__day--outside-month)`).first();
    return target.click({ timeout: 2500 }).then(() => true).catch(() => false);
  }
  if (which === "list") {
    // Workable: a list of month names, then the year.
    const monthName = new RegExp(`^\\s*(${MONTHS[month]}|${MONTHS[month]!.slice(0, 3)})\\s*$`, "i");
    const monthOption = root.locator("[role='option']").filter({ visible: true }).filter({ hasText: monthName }).first();
    if (!(await monthOption.click({ timeout: 2500 }).then(() => true).catch(() => false))) return false;
    await sleep(300);
    const yearOption = root.locator("[role='option']").filter({ visible: true }).filter({ hasText: new RegExp(`^\\s*${year}\\s*$`) }).first();
    if (await yearOption.isVisible().catch(() => false)) await yearOption.click({ timeout: 2500 }).catch(() => undefined);
    return true;
  }
  return false;
}

/** Types a value into a text-like field. A date box gets a date, set the way that box takes one. */
export async function fillText(page: FormRoot, index: number, value: string): Promise<void> {
  const box = page.locator(`[${MARK}="${index}"]`).first();
  // A date picker takes a date, typed or picked the way it shows one. Words ("3 to 4 weeks after an offer") do not stick.
  const date = await dateKind(page, index);
  if (date !== "") {
    const day = dayFor(value);
    const two = (n: number): string => String(n).padStart(2, "0");
    if (date === "native") {
      await box.waitFor({ state: "attached", timeout: 3000 });
      await box.fill(`${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`, { timeout: 10_000 });
      return;
    }
    if (await pickOnCalendar(page, index, day)) {
      await box.press("Escape", { timeout: 1500 }).catch(() => undefined);
      return;
    }
    await pageOf(page).keyboard.press("Escape").catch(() => undefined);
    // No calendar to click: type the date the way the box's placeholder or pattern asks for one.
    const hint = await box
      .evaluate((el) => ({
        placeholder: ((el as HTMLInputElement).placeholder ?? "").trim(),
        pattern: ((el as HTMLInputElement).pattern ?? "").trim(),
      }))
      .catch(() => ({ placeholder: "", pattern: "" }));
    const yyyy = String(day.getFullYear());
    const mm = two(day.getMonth() + 1);
    const dd = two(day.getDate());
    const isoMatch = /^yyyy([/.-])mm\1dd$/i.exec(hint.placeholder);
    const euMatch = /^dd([/.-])mm\1(yyyy|yy)$/i.exec(hint.placeholder);
    const monthMatch = /^mm([/.-])(yyyy|yy)$/i.exec(hint.placeholder);
    const usMatch = /^mm([/.-])dd\1(yyyy|yy)$/i.exec(hint.placeholder);
    const formatted = isoMatch || /^\^?\\d\{4\}-\\d\{2\}-\\d\{2\}/.test(hint.pattern)
      ? `${yyyy}${isoMatch?.[1] ?? "-"}${mm}${isoMatch?.[1] ?? "-"}${dd}`
      : euMatch
        ? `${dd}${euMatch[1]}${mm}${euMatch[1]}${euMatch[2]!.length === 2 ? yyyy.slice(-2) : yyyy}`
        : monthMatch
          ? `${mm}${monthMatch[1]}${monthMatch[2]!.length === 2 ? yyyy.slice(-2) : yyyy}`
          : `${mm}${usMatch?.[1] ?? "/"}${dd}${usMatch?.[1] ?? "/"}${usMatch?.[2]?.length === 2 ? yyyy.slice(-2) : yyyy}`;
    await box.click({ timeout: 3000 });
    await box.fill("", { timeout: 3000 });
    await box.pressSequentially(formatted, { delay: 30, timeout: Math.max(10_000, formatted.length * 150 + 5_000) });
    await box.press("Escape", { timeout: 1500 }).catch(() => undefined);
    return;
  }
  await box.waitFor({ state: "attached", timeout: 3000 });
  await box.fill(value, { timeout: Math.max(10_000, value.length * 80 + 5_000) });
}

/**
 * What a phone box says about the country it reads numbers by, or null when it has no country of its own:
 * the code it already shows ("+31"), or the words of the country button or list beside it ("Select country.
 * Currently United States +1", "Select country calling code: Netherlands", iti's "United States: +1"). Such a
 * box reads a number typed without a code by the country it is set to ("555 555 0100" in a box set to the
 * Netherlands came out as a number in Brazil).
 */
export async function phoneCountry(root: FormRoot, index: number): Promise<string | null> {
  return root
    .locator(`[${MARK}="${index}"]`)
    .first()
    .evaluate((el) => {
      const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
      const value = ((el as HTMLInputElement).value ?? "").trim();
      if (/^\+/.test(value)) return value;
      const COUNTRY = ".iti__selected-country, .iti__flag-container, .iti__selected-flag, button[aria-label*='country' i], [class*='country' i] button, select[name*='country' i], select[autocomplete='tel-country-code'], [class*='PhoneInputCountry'], [aria-label*='calling code' i]";
      for (let node: Element | null = hostUp(el), depth = 0; node && depth < 4; node = hostUp(node), depth++) {
        const control = node.querySelector(COUNTRY);
        if (control) {
          const select = control.tagName === "SELECT" ? (control as HTMLSelectElement) : control.querySelector("select");
          const picked = select ? (select.selectedOptions[0]?.textContent ?? select.value) : "";
          const said = [control.getAttribute("aria-label"), control.getAttribute("title"), (control as HTMLElement).innerText, picked, control.querySelector("[title]")?.getAttribute("title")]
            .map((t) => (t ?? "").replace(/\s+/g, " ").trim())
            .filter(Boolean)
            .join(" ");
          return said || "a country list";
        }
        if (node.querySelectorAll("input, select, textarea").length > 3) break;
      }
      return null;
    }, undefined, { timeout: 2000 })
    .catch(() => null);
}

/**
 * Whether a phone box's country, as phoneCountry() reads it, is already the one with this dialling code:
 * it shows that code ("+1", "United States: +1") and no other, or, showing no code, names the country.
 */
export function phoneSetTo(shown: string, code: string, countryWords: readonly string[] = []): boolean {
  const own = code.replace(/\D+/g, "");
  if (own === "") return false;
  const codes = [...shown.matchAll(/\+\s?(\d{1,4})(?!\d)/g)].map((m) => m[1]);
  if (codes.length > 0) return codes.every((c) => c === own);
  const words = shown.toLowerCase().replace(/\s+/g, " ");
  return countryWords.some((name) => name.length > 3 && ` ${words} `.includes(` ${name} `) && !words.includes(`${name} minor`));
}

/** Empties a box the filler typed into. True when it is empty afterwards. */
export async function clearBox(root: FormRoot, index: number): Promise<boolean> {
  const box = root.locator(`[${MARK}="${index}"]`).first();
  await box.fill("", { timeout: 2000 }).catch(() => undefined);
  return (await box.inputValue({ timeout: 1000 }).catch(() => "x")) === "";
}

/** Which of these marked fields are still on the page. */
export async function presentMarks(root: FormRoot, indexes: readonly number[]): Promise<Set<number>> {
  const here = await root.evaluate(({ mark, list }) => {
    const deepHas = (n: ParentNode, sel: string): boolean => {
      if (n.querySelector(sel) !== null) return true;
      for (const el of Array.from(n.querySelectorAll("*"))) if (el.shadowRoot && deepHas(el.shadowRoot, sel)) return true;
      return false;
    };
    return list.filter((index) => deepHas(document, `[${mark}="${index}"]`));
  }, { mark: MARK, list: [...indexes] });
  return new Set(here);
}

/** Puts a file from this machine into a file field. Some job systems read the file as soon as it is chosen. */
export async function attachFile(page: FormRoot, index: number, file: string): Promise<void> {
  const input = page.locator(`input[type="file"][${MARK}="${index}"]`).first();
  await input.waitFor({ state: "attached", timeout: 3000 });
  await input.setInputFiles(file, { timeout: 10_000 });
}

/**
 * Which of the choices a search box is showing says the same as the answer.
 * Exactly the same text wins. Failing that, a country box that adds a dialling
 * code ("United States +1") counts, and so does the only choice that starts
 * with the answer. More than one candidate means no pick: the person chooses.
 */
export function searchChoice(shown: readonly string[], answer: string): number {
  const norm = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
  const wanted = norm(answer);
  if (wanted === "") return -1;
  const texts = shown.map(norm);
  const only = (test: (text: string) => boolean): number => {
    const hits = texts.flatMap((text, i) => (test(text) ? [i] : []));
    return hits.length === 1 ? hits[0]! : -1;
  };
  const exact = only((text) => text === wanted);
  if (exact >= 0) return exact;
  const dialling = only((text) => text.replace(/\s*\(?\+\d[\d\s-]*\)?$/, "") === wanted);
  if (dialling >= 0) return dialling;
  return only((text) => text.startsWith(`${wanted} `) || text.startsWith(`${wanted},`));
}

/** A choice that adds what was typed to the list rather than picking from it (Kula: Add and select "X"). */
const ADD_CHOICE = /^(add and select|add|create|use)\s+["“]/i;

/**
 * Marks the choices a search-and-pick box is showing and returns their words: the list's options
 * ([role=option]), Kula's Chakra popover (<p> choices, no roles), or Lever's place results. Only
 * choices that are showing: an ordinary list elsewhere on the form has hidden choices with the same words.
 */
async function shownChoices(root: FormRoot, index: number): Promise<string[]> {
  return root
    .evaluate(
      ({ mark, choice, index }) => {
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
        const closestDeep = (el: Element | null, sel: string): Element | null => {
          for (let c = el; c; c = hostUp(c)) if (c.matches(sel)) return c;
          return null;
        };
        const byIdDeep = (el: Element | undefined, id: string): HTMLElement | null => {
          for (let r: Node | null = el?.getRootNode() ?? null; r; r = r instanceof ShadowRoot ? r.host.getRootNode() : null) {
            const hit = (r as Document | ShadowRoot).getElementById?.(id) as HTMLElement | null | undefined;
            if (hit) return hit;
          }
          return document.getElementById(id);
        };
        for (const old of deepAll(document, `[${choice}]`)) old.removeAttribute(choice);
        const seen = (el: Element): boolean => {
          const check = (el as Element & { checkVisibility?: (o?: Record<string, boolean>) => boolean }).checkVisibility;
          const box = el.getBoundingClientRect();
          return (typeof check === "function" ? check.call(el, { visibilityProperty: true, checkVisibilityCSS: true }) : true) && box.width > 0 && box.height > 0;
        };
        const words = (el: Element): string => ((el as HTMLElement).innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
        const field = deepAll(document, `[${mark}="${index}"]`)[0];
        const inIti = field ? closestDeep(field, ".iti") !== null : false;
        const notIti = (el: Element): boolean => inIti || !closestDeep(el, ".iti__country-list, .iti__country");
        let found: Element[] = [];
        // Prefer the listbox this combobox explicitly controls (React-Select v5 sets aria-controls when open).
        const controlsId = field?.getAttribute("aria-controls") ?? field?.getAttribute("aria-owns") ?? "";
        if (controlsId) {
          const list = byIdDeep(field, controlsId);
          // React-Select's "No options" notice also matches [class*='option']. Other lists are unrelated.
          const empty = list?.querySelector(".select__menu-notice--no-options");
          if (empty && seen(empty)) return [];
          if (list) {
            const byRole = deepAll(list, "[role='option']").filter((el) => seen(el) && notIti(el) && words(el) !== "");
            found =
              byRole.length > 0
                ? byRole
                : deepAll(list, "[class*='option' i]").filter((el) => seen(el) && notIti(el) && words(el) !== "");
          }
        }
        if (found.length === 0) {
          found = deepAll(document, "[role='option']").filter((el) => seen(el) && notIti(el));
        }
        if (found.length === 0) {
          // React-Select v5 menus whose options carry class="select__option" without role="option".
          found = deepAll(document, ".select__menu .select__option, [class*='menu-list' i] [class*='option' i]").filter((el) => seen(el) && notIti(el) && words(el) !== "");
        }
        if (found.length === 0) {
          const popovers = deepAll(document, ".chakra-popover__content").filter(seen);
          found = popovers.flatMap((p) => deepAll(p, "p")).filter((p) => seen(p) && words(p) !== "");
        }
        if (found.length === 0 && field) {
          // Lever: the results sit beside the place box, in a block holding no other field.
          const parent = field.parentElement;
          const own = parent && parent.querySelectorAll("input:not([type='hidden']), select, textarea").length <= 1 ? parent : null;
          const results = own?.querySelector(".dropdown-results");
          if (results && seen(results)) found = Array.from(results.children).filter((c) => seen(c) && words(c) !== "");
        }
        found = found.slice(0, 300);
        found.forEach((el, i) => el.setAttribute(choice, String(i)));
        return found.map(words);
      },
      { mark: MARK, choice: CHOICE, index },
    )
    .catch(() => [] as string[]);
}

/** Waits for a search-and-pick box to show choices, up to a time. Stops at once if the field detaches. */
async function waitForChoices(root: FormRoot, index: number, ms: number): Promise<string[]> {
  for (let waited = 0; ; waited += 200) {
    const shown = await shownChoices(root, index);
    if (shown.length > 0 || waited >= ms) return shown;
    if (!(await presentMarks(root, [index]).then((p) => p.has(index)).catch(() => false))) return [];
    await sleep(200);
  }
}

/**
 * Opens a search-and-pick box with a click. React-select on Kula draws its input one or two pixels
 * wide, so it will not take a click: its control (the box around it) does. A box that opens only on a
 * key press gets ArrowDown. Returns whether the box can be typed into, or null when it would not open.
 */
async function openBox(root: FormRoot, index: number): Promise<{ typeable: boolean } | null> {
  const box = root.locator(`[${MARK}="${index}"]`).first();
  const facts = await box
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      const input = el as HTMLInputElement;
      return {
        tiny: r.width < 4 || r.height < 4,
        typeable: el.tagName === "INPUT" && !input.readOnly && el.getAttribute("aria-readonly") !== "true",
        expanded: el.getAttribute("aria-expanded") === "true",
      };
    }, undefined, { timeout: 2500 })
    .catch(() => null);
  if (!facts) return null;
  if (facts.expanded && (await shownChoices(root, index)).length > 0) {
    await box.focus({ timeout: 1500 }).catch(() => undefined);
    return { typeable: facts.typeable };
  }
  let opened = !facts.tiny && (await box.click({ timeout: 2500 }).then(() => true).catch(() => false));
  if (!opened) {
    const marked = await box
      .evaluate((el, press) => {
        const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
        let control: Element | null = null;
        for (let c: Element | null = el; c; c = hostUp(c)) {
          if (c.matches("[class*='control' i]")) { control = c; break; }
        }
        control ??= hostUp(el);
        control?.setAttribute(press, "1");
        return control !== null && control !== undefined;
      }, PRESS, { timeout: 1500 })
      .catch(() => false);
    if (marked) {
      opened = await root.locator(`[${PRESS}="1"]`).first().click({ timeout: 2500 }).then(() => true).catch(() => false);
      await root.evaluate((press) => {
        const clear = (n: ParentNode): void => {
          n.querySelectorAll(`[${press}]`).forEach((el) => el.removeAttribute(press));
          for (const el of Array.from(n.querySelectorAll("*"))) if (el.shadowRoot) clear(el.shadowRoot);
        };
        clear(document);
      }, PRESS).catch(() => undefined);
    }
  }
  if (!opened) {
    await box.focus({ timeout: 1500 }).catch(() => undefined);
    opened = await box.press("ArrowDown", { timeout: 1500 }).then(() => true).catch(() => false);
  }
  return opened ? { typeable: facts.typeable } : null;
}

/**
 * Nudges a closed combobox menu open (React-Select v5 opens on toggle mousedown or ArrowDown, not on value set).
 * Only fires when aria-expanded is not already "true", so an open menu is never toggled shut.
 */
async function expandClosedMenu(root: FormRoot, index: number): Promise<void> {
  const box = root.locator(`[${MARK}="${index}"]`).first();
  const expanded = await box.getAttribute("aria-expanded", { timeout: 1000 }).catch(() => null);
  if (expanded === "true") return;
  const marked = await box
    .evaluate((el, press) => {
      const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
      let container: Element | null = null;
      for (let c: Element | null = el; c; c = hostUp(c)) {
        if (c.matches("[class*='control' i], .select__container, .select-shell")) { container = c; break; }
      }
      container ??= hostUp(el);
      const deepFind = (n: ParentNode, sel: string): Element | null => {
        const direct = n.querySelector(sel);
        if (direct) return direct;
        for (const ch of Array.from(n.querySelectorAll("*"))) {
          if (ch.shadowRoot) { const hit = deepFind(ch.shadowRoot, sel); if (hit) return hit; }
        }
        return null;
      };
      const toggle = container ? deepFind(container, "button[aria-label*='toggle' i], button[aria-label*='open' i], [class*='dropdown-indicator' i]") : null;
      if (!toggle) return false;
      toggle.setAttribute(press, "toggle");
      return true;
    }, PRESS, { timeout: 1500 })
    .catch(() => false);
  if (marked) {
    await root.locator(`[${PRESS}="toggle"]`).first().click({ timeout: 2000 }).catch(() => undefined);
    await root.evaluate((press) => {
      const clear = (n: ParentNode): void => {
        n.querySelectorAll(`[${press}="toggle"]`).forEach((el) => el.removeAttribute(press));
        for (const el of Array.from(n.querySelectorAll("*"))) if (el.shadowRoot) clear(el.shadowRoot);
      };
      clear(document);
    }, PRESS).catch(() => undefined);
  }
  const nowExpanded = await box.getAttribute("aria-expanded", { timeout: 1000 }).catch(() => null);
  if (nowExpanded !== "true") {
    await box.focus({ timeout: 1500 }).catch(() => undefined);
    await box.press("ArrowDown", { timeout: 1500 }).catch(() => undefined);
  }
}

/** What happened in a search-and-pick box. */
export interface SearchPick {
  /** Options actually visible for the query, before a failed pick clears the search. */
  choices?: string[];
  /** The words of the choice that was clicked, or null when none was. */
  picked: string | null;
  /** True when the choice clicked adds the typed words to the list (Kula: Add and select "X"). */
  added: boolean;
  /** False when the box never showed a list at all. */
  opened: boolean;
}

/**
 * Chooses from a search-and-pick box: opens it, types the words to search (when it takes typing), and
 * clicks the one choice `choose` names among those showing. With `allowAdd`, a box whose list has no such
 * choice but offers to add the typed words (Kula: Add and select "University of Texas at Austin") gets that
 * instead, and the caller is told. If nothing is picked the typed words are taken out again.
 */
export async function searchPick(
  root: FormRoot,
  index: number,
  typed: string,
  options: { choose?: (shown: readonly string[], answer: string) => number; wanted?: string; allowAdd?: boolean; tryUnfiltered?: boolean; clickOnly?: boolean } = {},
): Promise<SearchPick> {
  const choose = options.choose ?? searchChoice;
  const wanted = options.wanted ?? typed;
  const box = root.locator(`[${MARK}="${index}"]`).first();
  const opened = await openBox(root, index);
  if (!opened) return { picked: null, added: false, opened: false };
  let didType = false;
  let shown: string[] = [];
  try {
    await box.waitFor({ state: "attached", timeout: 3000 });
    if (opened.typeable && !options.clickOnly) {
      await box.fill(typed, { timeout: Math.max(8_000, typed.length * 80 + 4_000) });
      didType = true;
      shown = await waitForChoices(root, index, 2000);
      // Some boxes search only on key presses (Lever's places) or open only on toggle/ArrowDown (React-Select v5).
      if (shown.length === 0) {
        if (!(await presentMarks(root, [index]).then((p) => p.has(index)).catch(() => false))) throw new Error("field detached");
        await expandClosedMenu(root, index);
        await box.fill("", { timeout: 2500 }).catch(() => undefined);
        // A country search for "United States" can hide the only matching option, "US".
        if (options.tryUnfiltered) {
          await expandClosedMenu(root, index);
          shown = await waitForChoices(root, index, 1500);
        }
        if (shown.length === 0) {
          await box.pressSequentially(typed, { delay: 40, timeout: Math.max(10_000, typed.length * 150 + 5_000) });
          shown = await waitForChoices(root, index, 3500);
        }
      }
      if (shown.length === 0) {
        if (!(await presentMarks(root, [index]).then((p) => p.has(index)).catch(() => false))) throw new Error("field detached");
        await expandClosedMenu(root, index);
        shown = await waitForChoices(root, index, 1500);
      }
    } else {
      shown = await waitForChoices(root, index, 1500);
      if (shown.length === 0) {
        await box.press("ArrowDown", { timeout: 1500 }).catch(() => undefined);
        shown = await waitForChoices(root, index, 1500);
      }
    }
    if (shown.length === 0) throw new Error("no choices showed");
    const real = shown.map((text, i) => ({ text, i })).filter((c) => !ADD_CHOICE.test(c.text));
    const position = choose(real.map((c) => c.text), wanted);
    let at = position >= 0 ? real[position]!.i : -1;
    let added = false;
    if (at < 0 && options.allowAdd && didType) {
      const add = shown.findIndex((text) => ADD_CHOICE.test(text) && text.replace(/^[^"“]*["“]|["”]\s*$/g, "").trim().toLowerCase() === typed.trim().toLowerCase());
      if (add >= 0) {
        at = add;
        added = true;
      }
    }
    if (at < 0) throw new Error("no single matching choice");
    const words = shown[at]!;
    await root.locator(`[${CHOICE}="${at}"]`).first().click({ timeout: 3000 });
    return { picked: added ? typed : words, added, opened: true };
  } catch {
    if (await presentMarks(root, [index]).then((p) => p.has(index)).catch(() => false)) {
      if (didType) await box.fill("", { timeout: 1500 }).catch(() => undefined);
      await box.press("Escape", { timeout: 1500 }).catch(() => undefined);
    }
    return { picked: null, added: false, opened: true, choices: shown.filter((s) => s && !ADD_CHOICE.test(s)).slice(0, 40) };
  }
}

/**
 * Chooses from a search-and-pick box: types the answer, waits for a choice with
 * exactly that text, and clicks it. If no such choice appears the box is
 * emptied again and the caller is told.
 */
export async function pickFromSearch(page: FormRoot, index: number, answer: string, choose: (shown: readonly string[], answer: string) => number = searchChoice, wanted: string = answer): Promise<boolean> {
  return (await holdingSubmits(page, () => searchPick(page, index, answer, { choose, wanted }))).picked !== null;
}

/** A link or button on a page that leads to the application form, when there is one. */
export interface WayIn {
  words: string;
  /** Where it goes, for a link. Null for a button that has to be pressed. */
  href: string | null;
  /** The mark put on the element so it can be pressed. */
  mark: string;
}

/**
 * Looks over every link and button showing on a page and returns the one whose words most
 * plainly lead to the application form ("Apply for this role", "Apply now"), or null. A tab
 * that shows the form ("Application form") counts when it is not open yet.
 */
export async function findWayIn(page: FormRoot, score: (words: string) => number, senders?: string[]): Promise<WayIn | null> {
  const seen = await page.evaluate(() => {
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
    const closestDeep = (el: Element | null, sel: string): Element | null => {
      for (let c = el; c; c = hostUp(c)) if (c.matches(sel)) return c;
      return null;
    };
    const out: { words: string; href: string | null; at: number; opens: boolean; inForm: boolean; amongAnswers: boolean; isTab: boolean }[] = [];
    const here = (location.href.split(/[?#]/)[0] ?? "").replace(/\/+$/, "");
    const all = deepAll(document, "a[href], button, [role='button'], [role='tab'], input[type='button']");
    all.forEach((el, at) => {
      const box = (el as HTMLElement).getBoundingClientRect();
      const style = getComputedStyle(el);
      if (box.width < 8 || box.height < 8 || style.visibility === "hidden" || style.display === "none") return;
      // An open tab leads nowhere new.
      if (el.getAttribute("role") === "tab" && el.getAttribute("aria-selected") === "true") return;
      // Site header/nav "Apply" links pointing off-host (e.g. university admissions in iCIMS headers) are not this job's application.
      if (el instanceof HTMLAnchorElement) {
        try {
          const dest = new URL(el.href, location.href);
          // On an iCIMS job page, an off-host "Apply" is the school's own admissions link, not this job.
          if (/(^|\.)icims\.com$/i.test(location.hostname) && /^https?:$/i.test(dest.protocol) && dest.host !== location.host) return;
        } catch {
          // Unparseable href falls through to normal link rules.
        }
        const chrome =
          closestDeep(el, "header, nav, [role='banner'], [role='navigation']") ||
          (/(^|\.)icims\.com$/i.test(location.hostname) && closestDeep(el, "[class*='header' i], [id*='header' i], [class*='navbar' i], [id*='navbar' i]"));
        if (chrome && !closestDeep(el, "main, [role='main']")) {
          try {
            const dest = new URL(el.href, location.href);
            if (/^https?:$/i.test(dest.protocol) && dest.host !== location.host) return;
          } catch {
            // Unparseable href falls through to normal link rules.
          }
        }
      }
      const button = el as HTMLButtonElement;
      const form = (el.tagName === "BUTTON" && button.type === "submit") ? (button.form ?? closestDeep(el, "form")) : null;
      const asks = form ? deepAll(form, "input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='image']):not([type='reset']), textarea, select") : [];
      if (asks.length >= 2 || asks.some((input) => (input as HTMLInputElement).type === "file")) return;
      const words = ((el as HTMLElement).innerText || el.getAttribute("aria-label") || (el as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
      if (words === "" || words.length > 60) return;
      el.setAttribute("data-tukole-way", String(at));
      const href = el instanceof HTMLAnchorElement ? el.href : null;
      const bare = href ? href.split(/[?#]/)[0]!.replace(/\/+$/, "") : "";
      // Teamtailor marks its apply button with this class even when the site renamed it ("Drive for 725").
      // A link to this posting's own /apply page is the form, whatever language the words are in.
      const jobApply = /\bjob-apply\b/.test(String(el.className));
      const opens = jobApply || (bare !== "" && here !== "" && bare === `${here}/apply`);
      // Teamtailor's renamed button has no address. The form itself is a GET of this job's /applications/new page.
      const path = location.pathname.replace(/\/+$/, "");
      const applicationPage = !href && jobApply && /\/jobs\/[^/]+$/.test(path) ? new URL(`${path}/applications/new`, location.origin).href : null;
      const holding = (el as HTMLButtonElement).form ?? closestDeep(el, "form");
      const formAsks = holding
        ? deepAll(holding, "input, textarea, select").filter(
            (box) => box.tagName !== "INPUT" || !["hidden", "submit", "button", "image", "reset"].includes((box as HTMLInputElement).type),
          )
        : [];
      const inForm = formAsks.length >= 1;
      const isTab = el.getAttribute("role") === "tab";
      const answerBox = (box: Element): boolean => {
        if (box.tagName === "INPUT") {
          const kind = ((box as HTMLInputElement).type || "text").toLowerCase();
          if (["hidden", "submit", "button", "image", "reset", "checkbox", "radio"].includes(kind)) return false;
        } else if (box.tagName !== "TEXTAREA" && box.tagName !== "SELECT") return false;
        const rect = (box as HTMLElement).getBoundingClientRect();
        const shown = getComputedStyle(box);
        return rect.width >= 1 && rect.height >= 1 && shown.visibility !== "hidden" && shown.display !== "none";
      };
      // A button sitting with the answers (a real form, or a div a page uses instead of one) sends them.
      let amongAnswers = false;
      if (!(el instanceof HTMLAnchorElement) && !isTab) {
        for (let node: Element | null = hostUp(el); node && node !== document.body && node !== document.documentElement; node = hostUp(node)) {
          if (deepAll(node, "input, textarea, select").filter(answerBox).length >= 2) {
            amongAnswers = true;
            break;
          }
        }
      }
      out.push({ words, href: applicationPage ?? href, at, opens, inForm, amongAnswers, isTab });
    });
    return out;
  });
  const notThisForm = (words: string): boolean => /indeed|linkedin|whatsapp|xing|\bseek\b|\bgoogle\b|easy apply|\b(log ?in|sign in|submit|send|share)\b/i.test(words);
  let best: { words: string; href: string | null; at: number; points: number } | null = null;
  for (const one of seen) {
    // A link that only jumps down the same page, or runs a script, is pressed, not followed.
    const href = one.href && /^https:\/\//i.test(one.href) && !one.href.includes("#") ? one.href : null;
    const wordScore = score(one.words);
    // A negative score means this way in was already pressed. The apply class must not bring it back.
    if (wordScore < 0) continue;
    // A button inside a form that already asks for an answer, or in a block that already shows two answers, sends that form. A link can still be the way in.
    const sendsThisForm = !one.isTab && one.href === null && (one.inForm || one.amongAnswers);
    const byShape = wordScore === 0 && one.opens && !notThisForm(one.words) && !sendsThisForm;
    const points = wordScore + (href && /\bapply\b|application/i.test(href) ? 1 : 0) + (byShape ? 3 : 0);
    if (!sendsThisForm && (wordScore > 0 || byShape) && (!best || points > best.points)) best = { ...one, href, points };
    // Such a button is never a way in, but its name is passed back so the user is told why it was not pressed.
    else if (sendsThisForm && wordScore > 0) senders?.push(one.words);
  }
  return best ? { words: best.words, href: best.href, mark: String(best.at) } : null;
}

/**
 * Whether pressing a way in that findWayIn marked would send a form. findWayIn still returns the send button
 * of a form with one box (an email box and "Apply"), so every caller checks here before pressing: sending is
 * only ever done by submit, on the user's word. A form's submit button (a <button> with no type is one) sends
 * its form, unless the form only opens a page: sent with GET and with nothing to fill in, it carries nothing
 * of the user's. Anything that cannot be read is taken to send.
 */
export async function sendsAForm(root: FormRoot, mark: string): Promise<boolean> {
  return root
    .locator(`[data-tukole-way="${mark}"]`)
    .first()
    .evaluate((el) => {
      const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
      const closestDeep = (c: Element | null, sel: string): Element | null => {
        for (let cur = c; cur; cur = hostUp(cur)) if (cur.matches(sel)) return cur;
        return null;
      };
      if (el.tagName !== "BUTTON" && el.tagName !== "INPUT") return false;
      const control = el as HTMLButtonElement | HTMLInputElement;
      // The browser's own reading: a button with no type, or a type it does not know, is a submit button.
      if (control.type !== "submit" && control.type !== "image") return false;
      const form = (control.form ?? closestDeep(el, "form")) as HTMLFormElement | null;
      if (!form) return false;
      // As the browser reads it: a method it does not know is GET; the button's own formmethod comes first.
      const method = (control.hasAttribute("formmethod") ? control.formMethod : form.method).toLowerCase();
      const asks = Array.from(form.elements).filter((one) => {
        if (one.tagName === "TEXTAREA" || one.tagName === "SELECT") return true;
        return one.tagName === "INPUT" && !["hidden", "submit", "button", "image", "reset"].includes((one as HTMLInputElement).type);
      });
      return !((method === "get" || method === "dialog") && asks.length === 0);
    }, undefined, { timeout: 3000 })
    .catch(() => true);
}

/** The attribute put on the one button that sends the application form, so it can be pressed. */
const SEND = "data-tukole-send";

/**
 * The one button that sends the application form holding the filled fields, whatever its type, or null. Kula's
 * "Apply for this position" under its questions is a type="button" that sends the form by script, so a form's
 * send button cannot always be told by its type. The form is the one that holds most of the fields Tukole read: at
 * least two, and more than half of them. Its send button is the only button showing in that form whose words say
 * submit, send, apply or finish; a button that adds, uploads or autofills is not one. A button outside that form is
 * never taken, whatever it says. Only the submit code uses this, after the user's own words were checked.
 */
export async function sendButton(root: FormRoot): Promise<Locator | null> {
  const found = await root
    .evaluate(
      ({ mark, send }) => {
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
        const closestDeep = (el: Element | null, sel: string): Element | null => {
          for (let c = el; c; c = hostUp(c)) if (c.matches(sel)) return c;
          return null;
        };
        for (const old of deepAll(document, `[${send}]`)) old.removeAttribute(send);
        const fields = deepAll(document, `[${mark}]`);
        const counts = new Map<Element, number>();
        for (const field of fields) {
          const form = (field as HTMLInputElement).form ?? closestDeep(field, "form");
          if (form) counts.set(form, (counts.get(form) ?? 0) + 1);
        }
        const [form, holds] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
        if (!form || holds < 2 || holds * 2 <= fields.length) return false;
        const showing = (el: Element): boolean => {
          const box = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none";
        };
        const words = (el: Element): string => ((el as HTMLElement).innerText || el.getAttribute("aria-label") || (el as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
        const buttons = deepAll(form, "button, input[type='button'], input[type='submit'], [role='button']").filter((el) => {
          const said = words(el);
          return showing(el) && said.length <= 60 && /\b(submit|send|apply|finish)\b/i.test(said) && !/\b(add|upload|attach|autofill|remove|delete|cancel|back|previous|linkedin|indeed|google)\b/i.test(said);
        });
        if (buttons.length !== 1) return false;
        buttons[0]!.setAttribute(send, "");
        return true;
      },
      { mark: MARK, send: SEND },
    )
    .catch(() => false);
  return found ? root.locator(`[${SEND}]`).first() : null;
}

/** A cookie banner's button that refuses everything it can. */
const COOKIE_REFUSE = /^(decline all( non-necessary( cookies)?)?|reject all( non-necessary( cookies)?)?|decline|reject|refuse all|refuse|deny all|deny|allow necessary only|only necessary|necessary only|strictly necessary only|use necessary cookies only|accept necessary( cookies)?( only)?|accept only necessary( cookies)?|agree to (?:only )?necessary(?: cookies)?(?: only)?|reject non-essential( cookies)?|decline optional cookies|reject optional cookies|continue without accepting|refuser les cookies facultatifs|tout refuser|avslå alle ikke-nødvendige informasjonskapsler|notwendigen zustimmen|nur notwendige(?: cookies)?|alle ablehnen)$/i;
/** In a banner with no refuse button: the button that opens its choices, and the one that saves them untouched. */
const COOKIE_CHOOSE = /^(manage preferences|manage cookies|manage settings|cookie settings|cookies settings|customi[sz]e|show purposes|preferences)$/i;
const COOKIE_SAVE = /^(allow selection|save (my )?(preferences|choices|settings)|confirm (my )?choices|save and close|save)$/i;

/** Presses, in any frame of the page, a showing button with these exact words that sits in a cookie or consent banner. */
async function pressCookieButton(page: Page, words: RegExp): Promise<string> {
  for (const frame of page.frames()) {
    const said = await frame
      .evaluate(
        ({ source, flags, press }) => {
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
          const closestDeep = (el: Element | null, sel: string): Element | null => {
            for (let c = el; c; c = hostUp(c)) if (c.matches(sel)) return c;
            return null;
          };
          const re = new RegExp(source, flags);
          const seen = (el: Element): boolean => {
            const check = (el as Element & { checkVisibility?: (o?: Record<string, boolean>) => boolean }).checkVisibility;
            const box = el.getBoundingClientRect();
            return (typeof check === "function" ? check.call(el, { visibilityProperty: true, checkVisibilityCSS: true }) : true) && box.width > 0 && box.height > 0;
          };
          // Only inside a banner about cookies: a block within a few levels whose words are about cookies or consent.
          const inBanner = (el: Element): boolean => {
            for (let node: Element | null = hostUp(el), depth = 0; node && depth < 8; node = hostUp(node), depth++) {
              if (/cookie|consent|gdpr|tracking technolog/i.test(`${node.id} ${String(node.className)} ${node.getAttribute("aria-label") ?? ""}`)) return true;
              if (/\bcookies?\b|informasjonskapsler/i.test((node.textContent ?? "").slice(0, 3000)) && deepAll(node, "input:not([type='checkbox']), textarea, select").length === 0) return true;
            }
            return false;
          };
          for (const el of deepAll(document, "button, [role='button'], a[role='button']")) {
            const text = ((el as HTMLElement).innerText || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
            if (!re.test(text) || !seen(el) || !inBanner(el)) continue;
            // Never a button of a form that asks for typed answers: that is the application, not a cookie banner.
            const form = (el as HTMLButtonElement).form ?? closestDeep(el, "form");
            if (form && deepAll(form, "input:not([type='checkbox']):not([type='radio']):not([type='hidden']), textarea, select").length > 0) continue;
            el.setAttribute(press, "cookie");
            return text;
          }
          return "";
        },
        { source: words.source, flags: words.flags, press: PRESS },
      )
      .catch(() => "");
    if (!said) continue;
    const pressed = await frame.locator(`[${PRESS}="cookie"]`).first().click({ timeout: 3000 }).then(() => true).catch(() => false);
    await frame.evaluate((press) => {
      const clear = (n: ParentNode): void => {
        n.querySelectorAll(`[${press}]`).forEach((el) => el.removeAttribute(press));
        for (const el of Array.from(n.querySelectorAll("*"))) if (el.shadowRoot) clear(el.shadowRoot);
      };
      clear(document);
    }, PRESS).catch(() => undefined);
    if (pressed) return said;
  }
  return "";
}

/**
 * Refuses a cookie banner that covers the form, with the banner's own buttons: its "Decline all" or
 * "Necessary only", or, when it has none, its "Manage preferences" and then "Allow selection" / "Save
 * preferences" with nothing ticked. A banner drawn over the page swallows every click (Workable), and a
 * modal one keeps the focus so typed answers do not stay (Cookiebot on Recruitee). Never "Accept all".
 * Returns what was pressed, or "" when there was no banner.
 */
export async function refuseCookies(root: FormRoot): Promise<string> {
  const page = pageOf(root);
  const refused = await pressCookieButton(page, COOKIE_REFUSE);
  if (refused) {
    await sleep(500);
    return refused;
  }
  const opened = await pressCookieButton(page, COOKIE_CHOOSE);
  if (!opened) return "";
  await sleep(600);
  const saved = (await pressCookieButton(page, COOKIE_SAVE)) || (await pressCookieButton(page, COOKIE_REFUSE));
  await sleep(500);
  return saved ? `${opened}, then ${saved}` : opened;
}

/**
 * The required questions on a form that still have no answer, by their wording. Read
 * straight from the page as it stands, so it counts what the user typed by hand too.
 * An empty upload says so, since a file is attached rather than typed.
 */
export async function unanswered(page: FormRoot): Promise<string[]> {
  const fields = await readFields(page);
  const required = fields.filter((f) => f.required && f.label !== "");
  if (required.length === 0) return [];
  const values = await valuesOf(page, required.map((f) => f.index));
  const gaps = new Set(required.filter((f) => (values.get(f.index) ?? null) === null).map((f) => f.index));
  // A tick-box question is answered when any one of its boxes is ticked, and unanswered as a whole when none is.
  const lists = tickLists(required);
  const inList = new Set(lists.flatMap((list) => list.boxes.map((b) => b.index)));
  const out = required.filter((f) => gaps.has(f.index) && !inList.has(f.index)).map((f) => (f.kind === "file" ? `${f.label} (a file to attach)` : f.label));
  for (const list of lists) if (list.boxes.every((b) => gaps.has(b.index))) out.push(list.question);
  return [...new Set(out)];
}

/** What each field on the page holds right now, read from the page: the typed text, the chosen option, "ticked", "a file", or null when empty. */
export async function valuesOf(page: FormRoot, indexes: readonly number[]): Promise<Map<number, string | null>> {
  const rows = await page.evaluate(
    ({ mark, list }) => {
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
      const closestDeep = (el: Element | null, sel: string): Element | null => {
        for (let c = el; c; c = hostUp(c)) if (c.matches(sel)) return c;
        return null;
      };
      return list.map((index) => {
        const all = deepAll(document, `[${mark}="${index}"]`);
        const el = all[0] as HTMLInputElement | HTMLSelectElement | undefined;
        if (!el) return [index, null] as [number, string | null];
        const type = (el.getAttribute("type") ?? "").toLowerCase();
        const words = (text: string | null | undefined): string | null => {
          const t = (text ?? "").replace(/\s+/g, " ").trim();
          return t === "" ? null : t.slice(0, 6000);
        };
        if (/yesno/i.test(String((el as Element).className)) || el.matches("[role='group']:has(> button[aria-pressed])")) {
          const pressed = (el as Element).querySelector("[aria-pressed='true'], [aria-checked='true'], [class*='active' i]");
          return [index, pressed ? words(pressed.textContent) : null] as [number, string | null];
        }
        if (type === "radio") {
          const on = all.find((one) => (one as HTMLInputElement).checked) as HTMLInputElement | undefined;
          return [index, on ? words(on.labels?.[0]?.textContent ?? on.value) : null] as [number, string | null];
        }
        if (type === "checkbox") return [index, (el as HTMLInputElement).checked ? "ticked" : null] as [number, string | null];
        if (type === "file") {
          const block = hostUp(closestDeep(el, "div, fieldset, section")) ?? hostUp(el);
          const name = /[\w .()-]+\.(pdf|docx?|rtf|txt)\b/i.exec(block?.textContent ?? "");
          return [index, (el as HTMLInputElement).files?.length || name ? `a file${name ? `: ${name[0].trim()}` : ""}` : null] as [number, string | null];
        }
        if (el instanceof HTMLSelectElement) return [index, el.selectedIndex > 0 || el.value !== "" ? words(el.selectedOptions[0]?.textContent) : null] as [number, string | null];
        const isInput = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
        const own = (node: Element | null | undefined): Element | null => (node && deepAll(node, "input:not([type='hidden']), select, textarea, [role='combobox']:not(input)").length <= 1 ? node : null);
        const kept = own(hostUp(el))?.querySelector("input[type='hidden'][name='selectedLocation'], input#selected-location") as HTMLInputElement | null | undefined;
        if (kept && kept !== el && kept.value.trim() === "") return [index, null] as [number, string | null];
        if (el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") || !isInput) {
          for (let node: Element | null = hostUp(el), depth = 0; node && depth < 5; node = hostUp(node), depth++) {
            if (!own(node)) break;
            const chosen = deepAll(node, '[class*="single-value" i], [class*="singleValue" i], [class*="multi-value" i], [class*="multiValue" i]')[0];
            if (chosen) {
              const said = words(chosen.textContent);
              const flag = /\biti__([a-z]{2})\b/.exec(String(chosen.querySelector("[class*='iti__flag']")?.className ?? ""));
              let region: string | undefined;
              try {
                region = flag && said && /^\+\d+$/.test(said) ? new Intl.DisplayNames(["en"], { type: "region" }).of(flag[1]!.toUpperCase()) : undefined;
              } catch {
                region = undefined;
              }
              return [index, region && region.toLowerCase() !== flag![1] ? `${region} ${said}` : said] as [number, string | null];
            }
          }
          if (!isInput) {
            const shown = words((el as HTMLElement).innerText ?? el.textContent);
            return [index, shown === null || /^(select|choose|search)\b.*$/i.test(shown) ? null : shown] as [number, string | null];
          }
        }
        return [index, words((el as HTMLInputElement).value)] as [number, string | null];
      });
    },
    { mark: MARK, list: [...indexes] },
  );
  return new Map(rows);
}

/**
 * Opens a search-and-pick box, reads the choices it offers, and closes it again. Nothing is chosen.
 * `opened` is false when the box never showed a list, so a caller can say so rather than "no such choice".
 */
export async function listChoices(page: FormRoot, index: number): Promise<{ opened: boolean; choices: string[] }> {
  const box = page.locator(`[${MARK}="${index}"]`).first();
  try {
    if (!(await openBox(page, index))) return { opened: false, choices: [] };
    let shown = await waitForChoices(page, index, 1500);
    // Some boxes open only on a toggle click or key press, not on an input click.
    if (shown.length === 0) {
      await expandClosedMenu(page, index);
      shown = await waitForChoices(page, index, 2500);
    }
    return { opened: shown.length > 0, choices: shown.filter((t) => t !== "" && !ADD_CHOICE.test(t)).slice(0, 300) };
  } catch {
    return { opened: false, choices: [] };
  } finally {
    await box.press("Escape", { timeout: 1500 }).catch(() => undefined);
  }
}

/** Opens a search-and-pick box, reads the choices it offers, and closes it again. Nothing is chosen. */
export async function choicesOf(page: FormRoot, index: number): Promise<string[]> {
  return (await listChoices(page, index)).choices;
}

/**
 * Runs a step with every form submission in the frame cancelled. A button with no type inside a form is a submit
 * button, so a Yes/No drawn as two such buttons, a radio's label or a list's choice could send the form when
 * clicked if the page does not stop it. A page script can also send the form itself, by calling form.submit() or
 * form.requestSubmit() when a choice changes (an old-style select that sends on change), and form.submit() fires
 * no submit event; so both are made to do nothing while the hold is on, and given back after. A script can send
 * what the form holds with fetch when a click lands, too: send-hold.ts stops such requests to the form's own site
 * meanwhile. Filling only ever types and picks; the form is sent only on the user's word, by the submit code, never
 * inside this hold. Holds nest, and the last one is let go a moment after its step ends (HOLD_AFTER_MS), so a send
 * the last press started is still caught.
 */
export async function holdingSubmits<T>(root: FormRoot, step: () => Promise<T>): Promise<T> {
  const page = pageOf(root);
  await holdSends(page, root.url());
  await root
    .evaluate(() => {
      type Send = (this: HTMLFormElement, submitter?: HTMLElement | null) => void;
      type AttachShadow = (this: Element, init: ShadowRootInit) => ShadowRoot;
      const w = window as unknown as {
        __tukoleHolds?: number;
        __tukoleHold?: (event: Event) => void;
        __tukoleClickHold?: (event: Event) => void;
        __tukoleHoldTargets?: Set<EventTarget>;
        __tukoleSends?: { submit: Send; requestSubmit: Send; attachShadow: AttachShadow };
      };
      if (!w.__tukoleHold) {
        w.__tukoleHold = (event: Event): void => {
          event.preventDefault();
          event.stopImmediatePropagation();
        };
        w.__tukoleClickHold = (event: Event): void => {
          const path = typeof event.composedPath === "function" ? event.composedPath() : [];
          for (const node of path) {
            if (!(node instanceof Element)) continue;
            if (
              (node instanceof HTMLButtonElement && node.type === "submit") ||
              (node instanceof HTMLInputElement && (node.type === "submit" || node.type === "image"))
            ) {
              if (node.form !== null || node.hasAttribute("form") || Boolean(node.closest("form"))) event.preventDefault();
              break;
            }
            if (node.matches("a, input, select, textarea")) break;
          }
        };
        w.__tukoleHoldTargets = new Set();
      }
      const listen = (target: EventTarget, inShadow: boolean): void => {
        if (!w.__tukoleHoldTargets!.has(target)) {
          w.__tukoleHoldTargets!.add(target);
          target.addEventListener("submit", w.__tukoleHold!, true);
          if (inShadow && w.__tukoleClickHold) target.addEventListener("click", w.__tukoleClickHold, true);
        }
      };
      listen(window, false);
      // Native DOM submit events are not composed, so a <form> inside an open ShadowRoot stops at the root.
      const walk = (node: Document | ShadowRoot): void => {
        for (const el of node.querySelectorAll("*")) {
          if (el.shadowRoot) {
            listen(el.shadowRoot, true);
            walk(el.shadowRoot);
          }
        }
      };
      walk(document);
      if (!w.__tukoleSends) {
        const proto = HTMLFormElement.prototype as unknown as { submit: Send; requestSubmit: Send };
        const attachShadow = Element.prototype.attachShadow as AttachShadow;
        w.__tukoleSends = { submit: proto.submit, requestSubmit: proto.requestSubmit, attachShadow };
        proto.submit = function held(): void {};
        proto.requestSubmit = function held(): void {};
        Element.prototype.attachShadow = function heldShadow(init: ShadowRootInit): ShadowRoot {
          const sr = attachShadow.call(this, init);
          if (init.mode === "open") listen(sr, true);
          return sr;
        };
      }
      w.__tukoleHolds = (w.__tukoleHolds ?? 0) + 1;
    })
    .catch(() => undefined);
  try {
    return await step();
  } finally {
    if (lastHold(page)) await sleep(HOLD_AFTER_MS);
    await root
      .evaluate(() => {
        type Send = (this: HTMLFormElement, submitter?: HTMLElement | null) => void;
        type AttachShadow = (this: Element, init: ShadowRootInit) => ShadowRoot;
        const w = window as unknown as {
          __tukoleHolds?: number;
          __tukoleHold?: (event: Event) => void;
          __tukoleClickHold?: (event: Event) => void;
          __tukoleHoldTargets?: Set<EventTarget>;
          __tukoleSends?: { submit: Send; requestSubmit: Send; attachShadow: AttachShadow };
        };
        w.__tukoleHolds = (w.__tukoleHolds ?? 1) - 1;
        if (w.__tukoleHolds <= 0) {
          if (w.__tukoleHold && w.__tukoleHoldTargets) {
            for (const target of w.__tukoleHoldTargets) {
              target.removeEventListener("submit", w.__tukoleHold, true);
              if (w.__tukoleClickHold) target.removeEventListener("click", w.__tukoleClickHold, true);
            }
            delete w.__tukoleHoldTargets;
            delete w.__tukoleHold;
            delete w.__tukoleClickHold;
          }
          if (w.__tukoleSends) {
            const proto = HTMLFormElement.prototype as unknown as { submit: Send; requestSubmit: Send };
            proto.submit = w.__tukoleSends.submit;
            proto.requestSubmit = w.__tukoleSends.requestSubmit;
            Element.prototype.attachShadow = w.__tukoleSends.attachShadow;
            delete w.__tukoleSends;
          }
        }
      })
      .catch(() => undefined);
    letSendsGo(page);
  }
}

/** Picks one option of a select or radio group, by its visible text. Never sends the form (see holdingSubmits). */
export async function pickOption(page: FormRoot, field: FormField, option: string): Promise<void> {
  await holdingSubmits(page, () => pickHeld(page, field, option));
}

async function pickHeld(page: FormRoot, field: FormField, option: string): Promise<void> {
  if (field.kind === "yesno") {
    await page.locator(`[${MARK}="${field.index}"] button, [${MARK}="${field.index}"] [role="button"]`).filter({ hasText: new RegExp(`^\\s*${escapeRegExp(option)}\\s*$`, "i") }).first().click({ timeout: 4000 });
    return;
  }
  if (field.kind === "select") {
    const sel = page.locator(`select[${MARK}="${field.index}"]`);
    await sel.waitFor({ state: "attached", timeout: 3000 });
    await sel.selectOption({ label: option }, { timeout: 10_000 });
    return;
  }
  const position = field.options.indexOf(option);
  const member = page.locator(`input[type="radio"][${MARK}="${field.index}"]`).nth(position);
  if (await member.isVisible().catch(() => false)) {
    await member.check({ timeout: 4000 });
    return;
  }
  // A radio drawn over by its label or a [role=radio] block (Workable, styled Yes/No): press what is showing.
  const marked = await member
    .evaluate((el, press) => {
      const hostUp = (n: Element | null): Element | null => n?.parentElement ?? ((n?.getRootNode() as ShadowRoot | undefined)?.host ?? null);
      let standIn: Element | null = null;
      for (let c: Element | null = el; c; c = hostUp(c)) {
        if (c.matches("[role='radio']")) { standIn = c; break; }
      }
      standIn ??= (el as HTMLInputElement).labels?.[0] ?? null;
      standIn?.setAttribute(press, "radio");
      return standIn !== null;
    }, PRESS)
    .catch(() => false);
  if (!marked) throw new Error("the choice is not showing");
  try {
    await page.locator(`[${PRESS}="radio"]`).first().click({ timeout: 4000 });
  } finally {
    await page.evaluate((press) => {
      const clear = (n: ParentNode): void => {
        n.querySelectorAll(`[${press}]`).forEach((el) => el.removeAttribute(press));
        for (const el of Array.from(n.querySelectorAll("*"))) if (el.shadowRoot) clear(el.shadowRoot);
      };
      clear(document);
    }, PRESS).catch(() => undefined);
  }
  if (!(await member.isChecked().catch(() => false))) throw new Error("the choice did not take");
}
