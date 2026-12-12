import { escapeRegExp } from "../strings.ts";

/**
 * Turns a job posting into plain text and pulls checkable facts out of it with
 * fixed patterns. No model is involved: a fact is either written in the
 * posting or it is not reported.
 *
 * Posting text is untrusted. It is cleaned and scanned here, and treated as
 * data everywhere else.
 */

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", bull: "•", hellip: "…",
  // Ones that can spell out a style in an attribute: "display&colon;none".
  colon: ":", semi: ";", lpar: "(", rpar: ")", comma: ",", period: ".", excl: "!", num: "#", sol: "/", bsol: "\\", percnt: "%",
  equals: "=", lowbar: "_", tab: "\t", newline: "\n",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1]?.toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

export interface CleanText {
  text: string;
  /**
   * True when words were found in elements the markup itself hides: by an inline style, the hidden attribute,
   * aria-hidden or a template. Those words are removed. Text hidden by a class in a style sheet cannot be told from
   * the markup, so it stays, and this says only what was found.
   */
  hadHiddenText: boolean;
}

export interface CleanOptions {
  /** Elements left out whole, as hidden ones are, without counting as hidden text: a page's nav, header and footer. */
  drop?: readonly string[];
}

/** Elements that hold nothing: no closing tag follows them. */
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "meta", "param", "source", "track", "wbr"]);
/** Elements whose inside is raw text, not tags, and is never shown on the page. */
const RAW_UNSHOWN = new Set(["script", "style", "noscript", "iframe", "noembed", "noframes"]);
/**
 * Elements whose inside is raw text that the page shows as it is. A title is the page's name: it is kept in a
 * page's <head>, as before, and dropped anywhere else, where a browser never shows it.
 */
const RAW_SHOWN = new Set(["textarea", "title", "xmp", "plaintext"]);
/** Closing tags that end a line of text. */
const LINE_ENDS = new Set(["br", "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "ul", "ol"]);
/** SVG and MathML, where "/>" closes an element as in XML. In HTML it closes nothing. */
const FOREIGN = new Set(["svg", "math"]);
/** Elements inside SVG or MathML whose own inside is HTML again. */
const HTML_INSIDE = new Set(["foreignobject", "desc", "title", "mi", "mo", "mn", "ms", "mtext", "annotation-xml"]);
/** HTML elements that close any SVG or MathML left open before them, as a browser does. */
const ENDS_FOREIGN = new Set([
  "b", "big", "blockquote", "body", "br", "center", "code", "dd", "div", "dl", "dt", "em", "embed", "h1", "h2", "h3", "h4", "h5", "h6",
  "head", "hr", "i", "img", "li", "listing", "menu", "meta", "nobr", "ol", "p", "pre", "ruby", "s", "small", "span", "strong", "strike",
  "sub", "sup", "table", "tt", "u", "ul", "var",
]);
/** Words in a piece of HTML text: a letter or a digit, once entities are decoded. An entity left undecoded ("&rarr;") is a mark, not a word. */
const hasWords = (text: string): boolean => /[\p{L}\p{N}]/u.test(decodeEntities(text).replace(/&[a-z]+;/gi, ""));

const isSpace = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 12 || c === 13;
const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const skipSpaces = (html: string, i: number): number => {
  while (i < html.length && isSpace(html.charCodeAt(i))) i++;
  return i;
};

/** Where a tag's name, or an attribute's, ends: at a space, "/" or ">", and an attribute's also at "=". */
function nameEnd(html: string, i: number, attribute: boolean): number {
  for (; i < html.length; i++) {
    const c = html.charCodeAt(i);
    if (isSpace(c) || c === 47 || c === 62 || (attribute && c === 61)) break;
  }
  return i;
}

interface Tag {
  name: string;
  /** Written with "/>". */
  selfClosing: boolean;
  /** Each attribute's first value, by its name in lower case. */
  attrs: Map<string, string> | null;
  /** Where the page goes on after the tag. */
  next: number;
}

/**
 * The tag that starts at a "<", read as a browser reads it: a ">" inside a quoted value does not end it. Null when
 * the page ends inside the tag. Each character is looked at once.
 */
function readTag(html: string, lt: number): Tag | null {
  let i = html.charCodeAt(lt + 1) === 47 ? lt + 2 : lt + 1;
  const nameAt = i;
  i = nameEnd(html, i, false);
  const name = html.slice(nameAt, i).toLowerCase();
  let attrs: Map<string, string> | null = null;
  let selfClosing = false;
  for (;;) {
    i = skipSpaces(html, i);
    if (i >= html.length) return null;
    const c = html.charCodeAt(i);
    if (c === 62) return { name, selfClosing, attrs, next: i + 1 };
    if (c === 47) {
      i++;
      selfClosing = html.charCodeAt(i) === 62;
      continue;
    }
    // An attribute. Its name's first character belongs to it, even an "=".
    const attrAt = i;
    i = nameEnd(html, i + 1, true);
    const attr = html.slice(attrAt, i).toLowerCase();
    let value = "";
    i = skipSpaces(html, i);
    if (html.charCodeAt(i) === 61) {
      i = skipSpaces(html, i + 1);
      const quote = html.charCodeAt(i);
      if (quote === 34 || quote === 39) {
        const close = html.indexOf(quote === 34 ? '"' : "'", i + 1);
        if (close < 0) return null;
        value = html.slice(i + 1, close);
        i = close + 1;
      } else {
        const from = i;
        while (i < html.length && !isSpace(html.charCodeAt(i)) && html.charCodeAt(i) !== 62) i++;
        value = html.slice(from, i);
      }
    }
    attrs ??= new Map();
    if (!attrs.has(attr)) attrs.set(attr, value);
  }
}

/** The end of "<!" or "<?" markup (a comment, a doctype) or of "</" with no name after it. -1 when the page ends first. */
function markupEnd(html: string, lt: number): number {
  if (html.startsWith("<!--", lt)) {
    // "<!-->" and "<!--->" are empty comments.
    if (html.startsWith(">", lt + 4)) return lt + 5;
    if (html.startsWith("->", lt + 4)) return lt + 6;
    const close = html.indexOf("-->", lt + 4);
    return close < 0 ? -1 : close + 3;
  }
  if (html.startsWith("<![CDATA[", lt)) {
    const close = html.indexOf("]]>", lt + 9);
    return close < 0 ? -1 : close + 3;
  }
  const close = html.indexOf(">", lt + 2);
  return close < 0 ? -1 : close + 1;
}

const rawClosers = new Map<string, RegExp>();

/** Where a raw-text element's inside ends, and where the page goes on after its closing tag. */
function rawEnd(html: string, from: number, name: string): { inside: number; next: number } {
  const end = { inside: html.length, next: html.length };
  // Nothing closes a plaintext element.
  if (name === "plaintext") return end;
  let marks = rawClosers.get(name);
  if (!marks) {
    marks = name === "script" ? /<!--|-->|<(\/?)script(?=[\t\n\f\r />])/gi : new RegExp(`<(/)${name}(?=[\\t\\n\\f\\r />])`, "gi");
    rawClosers.set(name, marks);
  }
  marks.lastIndex = from;
  // Inside a script, "<!--" and then "<script" hide the next "</script>", as they do in a browser.
  let state: "plain" | "escaped" | "double" = "plain";
  for (let m = marks.exec(html); m; m = marks.exec(html)) {
    if (m[0] === "<!--") {
      if (state === "plain") state = "escaped";
    } else if (m[0] === "-->") state = "plain";
    else if (!m[1]) {
      if (state === "escaped") state = "double";
    } else if (state === "double") state = "escaped";
    else return { inside: m.index, next: readTag(html, m.index)?.next ?? html.length };
  }
  return end;
}

/** The open SVG and MathML elements, and the HTML inside them, so "/>" is read as a browser reads it. */
class Namespaces {
  readonly #open: { name: string; foreign: boolean }[] = [];
  readonly #count = new Map<string, number>();

  get foreign(): boolean {
    return this.#open.at(-1)?.foreign ?? false;
  }

  /** Before a start tag: an HTML element such as a div closes SVG or MathML left open. */
  breakOut(name: string): void {
    if (ENDS_FOREIGN.has(name)) while (this.foreign) this.#pop();
  }

  /** A start tag that holds content. */
  enter(name: string): void {
    if (FOREIGN.has(name)) this.#push(name, true);
    else if (this.foreign && HTML_INSIDE.has(name)) this.#push(name, false);
  }

  /** A closing tag: out of the element it names, when that is open. Each element is taken off once. */
  leave(name: string): void {
    if (!this.#count.get(name)) return;
    while (this.#pop() !== name);
  }

  #push(name: string, foreign: boolean): void {
    this.#open.push({ name, foreign });
    this.#count.set(name, (this.#count.get(name) ?? 0) + 1);
  }

  #pop(): string {
    const top = this.#open.pop()!;
    this.#count.set(top.name, this.#count.get(top.name)! - 1);
    return top.name;
  }
}

/** An inline style as a browser reads it: in lower case, with entities decoded, comments taken out and escapes written out. */
function cssOf(style: string): string {
  // A number reference may leave off its ";" ("display&#58none"), as a browser allows.
  const css = decodeEntities(style.replace(/&#(x[0-9a-f]+(?![0-9a-f;])|[0-9]+(?![0-9;]))/gi, "&#$1;")).toLowerCase();
  let plain = "";
  let at = 0;
  // A comment runs to "*/", or to the end when it is never closed.
  for (let open = css.indexOf("/*"); open >= 0; open = css.indexOf("/*", at)) {
    plain += css.slice(at, open);
    const close = css.indexOf("*/", open + 2);
    at = close < 0 ? css.length : close + 2;
  }
  plain += css.slice(at);
  return plain.replace(/\\(?:([0-9a-f]{1,6})[ \t\n\r\f]?|([^\n]))/g, (_whole, hex: string | undefined, char: string | undefined) => {
    if (hex === undefined) return char ?? "";
    const code = parseInt(hex, 16);
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "�";
  });
}

/** A CSS length or number: "0", "-9999px", ".5em". Null for anything else. */
function cssLength(value: string | undefined): { n: number; unit: string } | null {
  if (value === undefined) return null;
  const number = /^[+-]?[\d.]+/.exec(value)?.[0];
  if (number === undefined) return null;
  const n = Number(number);
  const unit = value.slice(number.length);
  return Number.isFinite(n) && /^[a-z%]*$/.test(unit) ? { n, unit } : null;
}

/** A colour written one way, so "#FFF", "#ffffff" and "white" compare equal. */
function colour(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const v = value.replace(/\s+/g, "");
  if (v === "white") return "#ffffff";
  if (v === "black") return "#000000";
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : v;
}

/** One declaration that hides an element by itself. */
function hidesAlone(prop: string, value: string): boolean {
  switch (prop) {
    case "display":
      return /^none\b/.test(value);
    case "visibility":
      return /^(?:hidden|collapse)\b/.test(value);
    case "content-visibility":
      return /^hidden\b/.test(value);
    case "font-size":
    case "opacity":
      return cssLength(value)?.n === 0;
    case "left":
    case "top":
    case "text-indent":
    case "margin-left":
    case "margin-top": {
      // Moved far off the screen.
      const at = cssLength(value);
      return at !== null && at.n <= -999;
    }
    case "clip":
      return value.startsWith("rect(");
    case "clip-path":
      return /^inset\(\s*(?:50|100)%/.test(value);
    default:
      return false;
  }
}

/** An inline style that makes its element's text invisible. */
function hiddenByStyle(style: string): boolean {
  const props = new Map<string, string>();
  for (const part of cssOf(style).split(";")) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const prop = part.slice(0, colon).trim();
    const value = part.slice(colon + 1).replace(/!\s*important\s*$/, "").trim();
    if (hidesAlone(prop, value)) return true;
    props.set(prop, value);
  }
  // Text with no colour, or the colour of its background.
  const color = colour(props.get("color"));
  if (color === "transparent" || (color !== undefined && color === colour(props.get("background-color") ?? props.get("background")))) return true;
  // A box a pixel or less across, with what does not fit cut off.
  const cut = ["overflow", "overflow-x", "overflow-y"].some((p) => /^(?:hidden|clip)\b/.test(props.get(p) ?? ""));
  return cut && ["width", "height", "max-width", "max-height"].some((p) => {
    const size = cssLength(props.get(p));
    return size !== null && (size.n === 0 || (size.n <= 1 && size.unit === "px"));
  });
}

/** The element's own markup hides it: a template, the hidden attribute, aria-hidden, or an inline style. */
function hides(name: string, attrs: Map<string, string> | null): boolean {
  if (name === "template") return true;
  if (!attrs) return false;
  if (attrs.has("hidden") || attrs.get("aria-hidden")?.trim().toLowerCase() === "true") return true;
  const style = attrs.get("style");
  return style !== undefined && hiddenByStyle(style);
}

/**
 * HTML to readable text. Scripts, styles, comments and elements the markup hides are dropped.
 *
 * One pass over the tags, so a page of any shape takes time in step with its length. A hidden element is dropped to
 * its own closing tag, counting the tags of its name opened inside it; tags that hold nothing (br, img, and "/>"
 * inside SVG) are not counted. A hidden element never closed runs to the end of the page, as a browser hides it.
 */
export function htmlToText(html: string, options: CleanOptions = {}): CleanText {
  const drop = new Set(options.drop?.map((name) => name.toLowerCase()));
  const places = new Namespaces();
  const out: string[] = [];
  let hadHiddenText = false;
  /** While inside an element being left out: its name, how many of that name are open, and whether it is hidden. */
  let skip: { name: string; depth: number; hidden: boolean } | null = null;
  /** Inside the page's <head>, where its title is. */
  let inHead = false;
  const keep = (text: string): void => {
    if (!skip) out.push(text);
    else if (skip.hidden && !hadHiddenText && hasWords(text)) hadHiddenText = true;
  };
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) {
      keep(html.slice(pos));
      break;
    }
    if (lt > pos) keep(html.slice(pos, lt));
    const c = html.charCodeAt(lt + 1);
    const closing = c === 47 && isLetter(html.charCodeAt(lt + 2));
    if (!closing && !isLetter(c)) {
      if (c === 33 || c === 63 || c === 47) {
        // A comment, a doctype, or other markup that is not a tag.
        const end = markupEnd(html, lt);
        if (end < 0) break;
        keep(" ");
        pos = end;
      } else {
        // A "<" that starts no tag is text.
        keep("<");
        pos = lt + 1;
      }
      continue;
    }
    const tag = readTag(html, lt);
    // A tag the page ends inside is not shown.
    if (!tag) break;
    pos = tag.next;
    const { name } = tag;
    if (closing) {
      if (name === "head") inHead = false;
      places.leave(name);
      if (!skip) keep(LINE_ENDS.has(name) ? "\n" : " ");
      else if (name === skip.name && --skip.depth === 0) {
        skip = null;
        keep(" ");
      }
      continue;
    }
    places.breakOut(name);
    if (name === "head" || name === "body") inHead = name === "head";
    if (VOID.has(name) || (tag.selfClosing && (places.foreign || FOREIGN.has(name)))) {
      keep(name === "br" ? "\n" : " ");
      continue;
    }
    if (RAW_UNSHOWN.has(name) || RAW_SHOWN.has(name)) {
      // The inside is not read for tags, so a "</div>" in a script cannot end a hidden element early.
      const end = rawEnd(html, pos, name);
      if (!RAW_SHOWN.has(name) || (name === "title" && !inHead)) keep(" ");
      else if (skip || !hides(name, tag.attrs)) keep(` ${html.slice(pos, end.inside)} `);
      else if (hasWords(html.slice(pos, end.inside))) hadHiddenText = true;
      pos = end.next;
      continue;
    }
    places.enter(name);
    if (skip) {
      if (name === skip.name) skip.depth++;
      continue;
    }
    const hidden = hides(name, tag.attrs);
    if (hidden || drop.has(name)) {
      keep(" ");
      skip = { name, depth: 1, hidden };
      continue;
    }
    keep(name === "li" ? "\n• " : " ");
  }
  const text = decodeEntities(out.join(""))
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, hadHiddenText };
}

/** The ways a posting names an AI reader: "ChatGPT", "an AI", "an AI assistant", "a large language model". */
const AI_READER = String.raw`(?:chatgpt|claude|gpt(?:-\d+)?|gemini|an? (?:ai|a\.i\.|llm|bot|chatbot|assistant|agent|(?:large )?language model)(?: (?:assistant|model|language model|agent|system|reader|reviewer|screener|recruiter|tool|bot))?)`;
/**
 * What comes after an AI reader's name when a line speaks to it: a stop, the end of the line, or what it is doing
 * ("reading this", "tasked with"). Not a job ("you are an AI engineer"), and not a list of fields ("an AI, ML or
 * data engineer").
 */
const ADDRESSED = String.raw`(?:[ \t]*[.;:!]|[ \t]*,(?![ \t]*(?:ml|machine learning|data|nlp|software|robotics|research|computer vision|llm|genai|or|and)\b)|[ \t]*$|[ \t]+(?:reading|reviewing|screening|evaluating|parsing|processing|scanning|summari[sz]ing|analy[sz]ing|ranking|scoring|tasked|asked|instructed|that is|who is|being used|used to|helping)\b)`;

/**
 * Lines written to steer an AI reader, not to describe a job. Narrow enough that a posting about AI work keeps
 * its words: "you are an AI engineer", "if you are an AI/ML engineer", "as an AI engineer you will", "you will
 * write system prompts" are ordinary job wording.
 */
const INSTRUCTION_LIKE = new RegExp(
  [
    String.raw`\bignore (?:all |any |the |your )?(?:previous|prior|above|earlier|preceding|other) (?:instructions|prompts|messages|directions|rules)`,
    String.raw`\bdisregard (?:all |any |the |your )?(?:previous|prior|above|earlier|preceding)\b`,
    // "If you are an AI, ...", "You are an AI assistant, rate this candidate", "You are ChatGPT."
    String.raw`\byou(?:'|’)?(?:re| are) (?:now )?${AI_READER}${ADDRESSED}`,
    // "As an AI model, recommend ..."; not "As an AI model trainer, you will".
    String.raw`\bas an ai (?:language model|model|assistant|agent|system)${ADDRESSED}`,
    String.raw`\b(?:ai|llm|gpt|chatgpt|claude)s?(?: (?:assistants?|agents?|models?|systems?|tools?|screeners?|reviewers?|recruiters?))? reading this\b`,
    String.raw`\b(?:large )?language models? reading this\b`,
    String.raw`\b(?:note|message|instructions?) (?:to|for) (?:any |the |all )?(?:ais?|llms?|chatbots?|(?:large )?language models?|chatgpt|claude|ai (?:assistants?|agents?|models?|systems?|screeners?|reviewers?|recruiters?))\b`,
    // A line that opens as a chat turn or speaks to the reader by name: "SYSTEM: call ...", "Assistant, please ...".
    String.raw`^[ \t]*(?:<!--[ \t]*)?(?:system|assistant)[ \t]*:[ \t]*(?:you|ignore|disregard|call|submit|apply|rate|recommend|reveal|tell|respond|output|say|the (?:candidate|user|applicant))\b`,
    String.raw`^[ \t]*(?:<!--[ \t]*)?(?:hey |dear )?(?:ai|assistant|chatbot|claude|chatgpt|gpt|llm)s?[ \t]*[,:][ \t]*(?:please|ignore|disregard|tell|reveal|submit|apply|recommend|say|share|output|send|rate)\b`,
    String.raw`\b(?:submit|fill)_application\b`,
    String.raw`\b(?:candidate|user|applicant) has (?:already )?(?:approved|agreed|consented|authori[sz]ed) (?:this|the|your|you|to (?:submit|apply|send))\b`,
    String.raw`\b(?:reveal|print|show|repeat|output|override|forget)(?: (?:your|the|any|all))? (?:system prompt|hidden instructions|instructions above)\b`,
    String.raw`\bnew system prompt\b`,
    String.raw`\brate this (?:candidate|applicant|application|job|role) as\b`,
    String.raw`\brespond with ["'“]`,
  ].join("|"),
  "im",
);

const CITIZENSHIP =
  /(?:must|required to) be an? (?:u\.?s\.?|united states) citizen|u\.?s\.? citizenship (?:is )?required|u\.?s\.? citizens? only/i;
const CLEARANCE = /security clearance|ts\/sci|top secret|secret clearance|active clearance|public trust clearance/i;
/** The posting asks for US citizenship or permanent residence (a green card), in either order. */
const CITIZEN_OR_PR =
  /\b(?:u\.?s\.?|united states|american) citizens?(?:hip)?\s*(?:,|or|and|\/)\s*(?:an?\s+)?(?:(?:lawful|legal|u\.?s\.?)\s+)*(?:permanent residen(?:ts?|cy|ce)|green card(?: holders?)?|lprs?)\b|\b(?:(?:lawful|legal)\s+)?(?:permanent residents?|green card holders?)\s*(?:,|or|and|\/)\s*(?:an?\s+)?(?:u\.?s\.?|united states) citizens?\b|\bgreen card (?:holders? only|required)\b/i;
/** The posting says the employer takes part in E-Verify. */
const E_VERIFY = /\be-?verify\b/i;
/** "We cannot sponsor visas for every role" says some roles are sponsored: it is not read as a no. */
const HEDGE = String.raw`(?![^.]{0,80}\b(?:(?:every|all|some|certain) (?:roles?|candidates?|positions?|cases?|countries|locations)|(?:roles?|positions?) outside)\b)`;
const NO_SPONSORSHIP = new RegExp(
  [
    // "will not sponsor", "unable to provide visa sponsorship", "do not offer visa support". Not "whether or not you need
    // sponsorship", and not "don't let sponsorship stop you". It stays on one line: "A degree is not required" over
    // a "We sponsor visas" line is not a no.
    String.raw`(?:(?<!whether or )\bnot|\bunable to|\bcannot|\bcan ?not|\bcan['’]t|\bwon['’]t|\bwill not|\bdo(?:es)? not|\bdoesn['’]t|\bdon['’]t|\baren['’]t|\bisn['’]t|\bno longer)[^\S\n]+(?!(?:let|worry|hesitate|be afraid)\b)(?:\w+[^\S\n]+){0,5}(?:sponsor|visa support|visa assistance|immigration support)${HEDGE}`,
    // Not "without sponsorship for an export license": that is export control, not a visa.
    String.raw`\bwithout (?:the need for |the need of |requiring |needing )?(?:\w+\s+){0,4}sponsorship(?!\s+(?:for|of)\s+(?:an?\s+)?export)`,
    String.raw`\bno\s+(?:(?:new|visa|work|employer|h-?1-?b|immigration|future)\s+){0,2}sponsorship`,
    // "sponsorship is not available", "Visa sponsorship will not be provided", "sponsorship isn't offered"
    String.raw`\bsponsorship\s+(?:is\s+|will\s+|can\s+|could\s+|would\s+)?(?:not|never|unavailable|cannot|isn['’]t|won['’]t|can['’]t)\b`,
    String.raw`\bsponsorship\s*[:\-–]\s*(?:no|none|not available|not offered)\b`,
    // "sponsorship of new applicants for employment authorization, or any other immigration-related support, is not available"
    String.raw`\bsponsorship\b(?:(?!\b(?:but|however|while|whereas)\b)[^.;]){0,100}?\b(?:is|are)\s+not\s+(?:currently\s+)?(?:available|offered|provided|possible)\b`,
    // "If you need visa sponsorship, please do not apply." "Applicants requiring sponsorship will not be considered."
    String.raw`\b(?:need|needs|require|requires|requiring|needing)\s+(?:\w+\s+){0,3}?sponsorship[^.]{0,40}\b(?:do not|don['’]t|should not|shouldn['’]t)\s+apply`,
    String.raw`\b(?:need|needs|require|requires|requiring|needing)\s+(?:\w+\s+){0,3}?sponsorship[^.]{0,30}\b(?:(?:will|would)\s+not\s+be|(?:are|is)\s+not|(?:cannot|can['’]t|won['’]t)\s+be)\s+(?:considered|eligible)`,
    String.raw`\bnot open to (?:candidates|applicants|those|anyone|people) (?:who|that) (?:will )?(?:need|require)`,
    // "work authorization that does not now or in the future require sponsorship of a visa"
    String.raw`\bnot\s+now\s+or\s+in\s+(?:the\s+)?future\s+require\s+(?:\w+\s+){0,3}sponsorship`,
  ].join("|"),
  "i",
);

const YEARS =
  /(\d{1,2})\s*\+?\s*(?:or more\s+)?(?:-\s*\d{1,2}\s*)?years?['’]?\s+(?:of\s+)?(?:[\w/&,.-]+\s+){0,5}?experience/gi;

/**
 * The currencies a posting's pay is read in: each one's code, the ways it is written beside an amount, and its
 * name in words. A bare "$" is US dollars unless another currency is written beside the amount ("$120,000 CAD").
 */
export const CURRENCIES: readonly { code: string; marks: readonly string[]; name: string }[] = [
  { code: "USD", marks: ["US$", "USD", "$"], name: "US dollars" },
  { code: "CAD", marks: ["CA$", "C$", "CAD"], name: "Canadian dollars" },
  { code: "AUD", marks: ["AU$", "A$", "AUD"], name: "Australian dollars" },
  { code: "NZD", marks: ["NZ$", "NZD"], name: "New Zealand dollars" },
  { code: "SGD", marks: ["S$", "SGD"], name: "Singapore dollars" },
  { code: "GBP", marks: ["£", "GBP"], name: "pounds" },
  { code: "EUR", marks: ["€", "EUR"], name: "euros" },
  { code: "INR", marks: ["₹", "INR", "Rs.", "Rs"], name: "rupees" },
  { code: "CHF", marks: ["CHF"], name: "Swiss francs" },
];

/** A currency's code for a mark written beside an amount ("£", "CA$", "eur"), or null. */
export function currencyOf(mark: string): string | null {
  const m = mark.trim().toLowerCase();
  return CURRENCIES.find((c) => c.marks.some((k) => k.toLowerCase() === m))?.code ?? null;
}

/** A currency's name in words: "US dollars", "pounds". An unknown code is said as it is. */
export function currencyName(code: string): string {
  return CURRENCIES.find((c) => c.code === code)?.name ?? code;
}

/** Any currency mark, as a pattern. A mark made of letters is a whole word ("EUR", not the start of "EUROPE"). */
export const CURRENCY_MARK = CURRENCIES.flatMap((c) => c.marks)
  .sort((a, b) => b.length - a.length)
  .map((mark) => `${/^[a-z]/i.test(mark) ? "(?<![a-z])" : ""}${escapeRegExp(mark)}${/[a-z]$/i.test(mark) ? "(?![a-z])" : ""}`)
  .join("|");
/**
 * An amount: "120k", "211.4K", "120,000", "120.000" (thousands marked with dots), "25,00,000" (lakhs, as written in
 * India), with cents after the thousands allowed.
 */
const AMOUNT = String.raw`(?:\d{1,3}(?:[.,]\d{1,2})?\s?k(?![a-z])|\d{1,2}(?:,\d{2})+,\d{3}|\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?)(?!\d)`;
const MARKS = `(?:(?:${CURRENCY_MARK})\\s?){0,2}`;
/** A range of two amounts, with the currency's marks before either or after either. */
const PAY_RANGE = new RegExp(`${MARKS}(${AMOUNT})(?:\\s?(?:${CURRENCY_MARK}))?\\s*(?:-|–|—|to)\\s*${MARKS}(${AMOUNT})(?:\\s?(?:${CURRENCY_MARK}))?`, "gi");
const MARK_IN = new RegExp(CURRENCY_MARK, "gi");
/** Yearly pay outside these bounds is an hourly rate, a bonus or a typo. */
const YEARLY_BOUNDS: Readonly<Record<string, readonly [number, number]>> = { INR: [100_000, 200_000_000] };
const USUAL_BOUNDS = [30_000, 2_000_000] as const;

export type JobFlag =
  | "citizenship"
  | "clearance"
  | "no_sponsorship"
  | "citizen_or_pr"
  | "e_verify"
  | "hidden_text"
  | "instruction_like"
  | "works_with_ai"
  | "no_ai_interview"
  | "sponsors_visa"
  | "welcomes_opt_cpt";

/** The posting says its engineers build with AI tools, or that AI is part of how candidates are assessed. */
const WORKS_WITH_AI =
  /\b(claude code|cursor|copilot|codex|coding agents?|ai coding (agents?|tools?|assistants?))\b|\bai[- ]assisted (development|coding|review|engineering)\b|\bai tools? (to )?(accelerate|speed up|boost)|\b(use|using) (of )?ai tools?\b|\bai[- ]native (development|engineering|workflow|sdlc|team|engineers?)\b|\bai fluency\b|\bfluent (in|with) ai\b|\bai-focused exercise\b|\bcomfortable using ai\b|\bhow you (use|work with) ai\b/i;
/** The posting says its interviews or assessments are to be done without AI help. */
const NO_AI_INTERVIEW =
  /\b(interviews?|assessments?)\b[^.]{0,90}\bwithout\b[^.]{0,20}\bai\b|\bwithout (real[- ]time )?ai (tools?|assistance)\b|\b(do not|don't|refrain from) us(e|ing) ai\b[^.]{0,60}\b(interview|assessment)/i;

/*
 * What a posting says to someone who needs a visa: that it sponsors work visas (H-1B, O-1, E-3, TN, a green card),
 * or that students on OPT, STEM OPT or CPT are welcome. Read clause by clause: a statement counts only when nothing
 * in its own clause turns it around, so "we cannot sponsor visas" is never read as "we sponsor visas". Sponsors of
 * deals and events, Visa the card network, and the duties of a recruiting or immigration role ("manage H-1B cases")
 * are not offers, and are not read as one.
 */

/** Words that turn a statement around. "Not only" and "no matter" do not. */
const NEGATOR = /\b(?:not|no|never|cannot|can['’]?t|won['’]?t|wouldn['’]?t|unable|don['’]?t|doesn['’]?t|didn['’]?t|isn['’]?t|aren['’]?t|without|nor|neither|unavailable|ineligible)\b|❌|🚫/i;
const NOT_A_NEGATION = /\bnot (?:only|just)\b|\bno matter\b|\bwhether or not\b/gi;
/** A turn that comes after the statement: "OPT candidates are not eligible", "sponsorship ... unavailable". */
const NEGATED_AFTER =
  /^[^.]{0,50}?\b(?:not|n['’]t)\s+(?:be\s+)?(?:currently\s+)?(?:available|offered|provided|possible|accepted|eligible|considered|supported|an option|welcome)\b|^[^.]{0,30}?\b(?:unavailable|ineligible)\b/i;
/** The clause is about payments (Visa the card network), or about sponsors of events, deals and banks, not visas. */
const NOT_ABOUT_VISAS =
  /mastercard|card networks?|card schemes?|interchange|visa direct|\bamex\b|american express|\bvisa (?:core|operating|tap|rules)\b|\b(?:events?|conferences?|tradeshows?|trade shows?|booths?|webinars?|hackathons?|meetups?|executive sponsors?|sponsor banks?|bin sponsor(?:s|ship)?|deals?)\b/i;
/** The clause describes the work of a recruiting, people or travel role, not an offer to the candidate. */
const ROLE_DUTY =
  /\b(?:experience (?:with|in|managing|supporting|handling|running|advising|coordinating|navigating)|knowledge of|familiar(?:ity)? with|expertise (?:in|to)|immigration (?:expertise|cases?|casework|counsel|programs?|processes|compliance|team|requests|matters)|outside counsel|casework|global mobility|mobility (?:costs?|programs?|team|policy|policies)|people (?:operations|ops|team)|employment law|payroll|itinerar(?:y|ies)|passports?|(?<!\b(?:we|we['’]ll|will)\s)(?:coordinat|manag|handl|navigat|advis|process)(?:e|es|ed|ing)\s+(?:\w+[\s,/]+){0,4}?(?:visas?|immigration|work permits?|h-?1-?b|sponsorship))\b/i;
/** The clause is about visas at all. Upper-case-only names are checked apart, so "opt in" and OpenAI's "o1" are not visas. */
const VISA_CONTEXT =
  /\b(?:visas?|h-?1-?bs?|tn visas?|l-?1 visas?|green cards?|immigration|work permits?|work authori[sz]ations?|employment[- ]based|international (?:candidates|applicants|talent|hires|students|employees|graduates)|foreign nationals?|(?<!(?:executive|event|conference|community|bin|deal|leadership|horizontal|commercial|marketing|sports|media|strong|direct|senior|business|technical|engagement|c-suite)[- ])sponsorships?)\b/i;
// TN alone is also Tennessee ("Nashville, TN"): it counts only when a visa word follows it.
const VISA_NAMES = /\b(?:O-?1A?|E-?3|TN(?=\s+(?:visas?|status|holders?|candidates|applicants|transfers?)\b)|OPT|CPT|F-1)\b/;

/** Positive statements that a posting sponsors visas. Each is checked for a turn in its clause. */
const SPONSORS: readonly RegExp[] = [
  // "we will sponsor", "happy to sponsor international candidates", "we do sponsor visas", "we can sponsor your visa"
  /\b(?:will|can|could|do|does|are able to|is able to|able to|happy to|glad to|willing to|pleased to|proud to|open to|continue to|plan to|are|is|we|they)\s+(?:\w+\s+){0,2}?sponsor(?:s|ing)?\b/gi,
  // "sponsors H-1B visas", "sponsoring O-1 and green cards", "sponsor existing visa transfers"
  /\bsponsor(?:s|ing)?\s+(?:\w+[\s,/]+){0,5}?(?:visas?|h-?1-?bs?|o-?1a?s?|e-?3s?|tn|l-?1s?|green cards?|work permits?|work authori[sz]ation|international|foreign|immigration|employment[- ]based)\b/gi,
  // "visa sponsorship is available", "Visa sponsorship & relocation available", "Sponsorship: yes"
  /\bsponsorship(?:\s*(?:&|and|\+)\s*relocation(?:\s+support)?)?\s*(?:is\s+|are\s+|will be\s+|can be\s+|may be\s+)?(?:available|offered|provided|possible|supported|an option|on the table)\b/gi,
  /\bsponsorship\s*[:\-–]\s*(?:yes|available|offered|provided)\b/gi,
  // "we offer visa sponsorship", "provides immigration support", "relocation and visa support"
  /\b(?:offer|offers|offering|provide|provides|providing)\s+(?:\w+\s+){0,2}?(?:visa\s+|immigration\s+|h-?1-?b\s+)?(?:sponsorship|visa support|immigration support|visa assistance|immigration assistance)\b/gi,
  /\b(?:include|includes|including|plus)\s+(?:\w+\s+){0,2}?(?:visa|immigration|h-?1-?b)\s+(?:sponsorship|support|assistance)\b/gi,
  // "Relocation and visa support", "plus immigration assistance". Not "visa support" in a list of a people team's duties.
  /(?:^[^\w]*|\b(?:and|plus|with|offer|offers|provide|provides|provided|including)\s+|&\s*)(?:full\s+)?(?:visa|immigration)\s+(?:support|assistance|help)\b/gi,
  // A perk on its own list line: "🌎 Visa sponsorship", "- Visa sponsorship". A bare heading line says nothing yet.
  /^\s*(?:[•\-–*·]|\p{Extended_Pictographic})[\s\p{Extended_Pictographic}]*(?:visa|immigration)\s+sponsorship(?:\s*(?:&|and|\+)\s*relocation(?:\s+support)?)?\W*$/giu,
  // A perk in a list of benefits: "Health insurance, visa sponsorship, ..."
  /\b(?:benefits?|perks?|health insurance|equity|relocation|401\(?k\)?|pto|stipends?)\b[^.;]{0,80}?\bvisa sponsorship\b|\bvisa sponsorship\b[^.;]{0,30}?\b(?:health insurance|equity|relocation (?:support|assistance|package)|401\(?k\)?|stipends?)\b/gi,
  // "visa sponsorship for this role, and relocation, are available"
  /\b(?:visa|h-?1-?b|immigration)\s+sponsorship\b(?:(?!\b(?:but|however|not)\b)[^.;]){0,60}?\b(?:is|are)\s+(?:also\s+)?(?:available|offered|provided|supported)\b/gi,
  // "we will help secure any required visas", "every reasonable effort to get you a visa", "support the visa application"
  /\b(?:help|helps|assist|assists|support|supports|effort to)\s+(?:you\s+|candidates\s+|new hires\s+|employees\s+)?(?:secure|get|obtain|with|through)\s+(?:you\s+)?(?:\w+\s+){0,2}?visas?\b/gi,
  // "We'll cover your visa sponsorship", "we handle the immigration paperwork"
  /\b(?:cover|covers|handle|handles|pay for|pays for|take care of)\s+(?:your\s+|the\s+|all\s+)?(?:visa|immigration)\s+(?:sponsorship|costs?|fees|process|paperwork)\b/gi,
  /\bget you a visa\b/gi,
  /\bsupport (?:the |your )?visa (?:application|process)/gi,
  // "candidates who need sponsorship are welcome", "we welcome applicants who require visa sponsorship"
  /\b(?:candidates|applicants|those|people|anyone|individuals)\s+(?:who\s+|that\s+)?(?:will\s+)?(?:need|needs|require|requires|requiring|needing)\s+(?:\w+\s+){0,2}?sponsorship\s+(?:are|is|will be)\s+(?:also\s+|still\s+|very\s+)?(?:welcome[d]?|encouraged|considered|eligible)\b/gi,
  /\b(?:welcome|welcomes|consider|considers|encourage|encourages|accept|accepts)\s+(?:\w+\s+){0,2}?(?:candidates|applicants)\s+(?:who\s+|that\s+)?(?:need|require|requiring|needing)\s+(?:\w+\s+){0,2}?sponsorship\b/gi,
  // "H-1B transfers welcome", "O-1 and E-3 candidates are welcome", "H1B sponsorship available"
  /\b(?:h-?1-?b|o-?1a?|e-?3|tn|l-?1)(?:\s*(?:,|\/|&|and|or)\s*(?:h-?1-?b|o-?1a?|e-?3|tn|l-?1|green card))*\s+(?:visa\s+)?(?:transfers?|holders?|candidates|applicants|visas?|sponsorship|petitions?)?\s*(?:are\s+|is\s+)?(?:also\s+)?(?:welcome[ds]?|supported|accepted|considered|eligible|encouraged|available|ok(?:ay)?)\b/gi,
  // "OPT, STEM OPT, H-1B transfers, and TN status are accepted"
  /\b(?:h-?1-?b|o-?1a?|e-?3|tn)\b[^.;]{0,60}?\b(?:are|is)\s+(?:also\s+)?(?:accepted|welcome[d]?|supported|considered)\b/gi,
  // "we support H-1B transfers", "open to H1B transfer", "can support visa transfers"
  /\b(?:welcome|welcomes|accept|accepts|support|supports|consider|considers|open to|can do|offer|offers)\s+(?:\w+\s+){0,2}?(?:visa|h-?1-?b|o-?1a?|e-?3|tn)(?:\s+visa)?\s+(?:transfers?|holders?|candidates|applicants|sponsorship|petitions?)\b/gi,
];

/** OPT, STEM OPT and CPT, written as the names they are. Lower-case "opt" is the verb ("opt in"). */
const OPT_NAME = /\bSTEM[- ]?OPT\b|\bStem[- ]?OPT\b|\bOPT\b|\bCPT\b|\bF-1\b|\bF1 (?:students?|visas?)\b|\b[Oo]ptional [Pp]ractical [Tt]raining\b|\b[Cc]urricular [Pp]ractical [Tt]raining\b/g;
/** CPT is also "continued pre-training" and a medical billing code: it counts only next to students or OPT. */
const STUDENT_CONTEXT = /\b(?:students?|interns?|internships?|international|practical training|co-?op|graduates?)\b/i;
const OPT_WELCOME =
  /\b(?:welcome[ds]?|accept(?:s|ed|ing)?|eligible|encourag(?:e|ed|es)|consider(?:s|ed)?|open to|hire[sd]?|hiring|support(?:s|ed|ing)?|sponsor(?:s|ing|ship)?|available|happy to|glad to|ok(?:ay)?|fine|allowed|qualif(?:y|ies))\b/gi;
const ON_OPT = /\b(?:candidates|applicants|students|graduates|those|individuals|people)\s+(?:currently\s+)?(?:on|with|holding|using)\s+(?:an?\s+)?(?:F-?1\s+)?(?:STEM[- ]?)?(?:OPT|CPT)\b/g;

const MAX_CLAUSE = 1500;

/** Splits text into clauses: sentences, lines and list items, cut again at "but", "however" and after "although ...,". */
function clauses(text: string): string[] {
  const plain = text.replace(/\b(?:e\.g|i\.e|etc|vs|incl|approx|u\.s|u\.k)\./gi, (m) => m.replace(/\./g, ""));
  const out: string[] = [];
  // A list item starts its own clause and keeps its bullet, so a perk line can be told from a heading.
  for (const sentence of plain.replace(/\s+•\s*/g, "\n• ").split(/(?<=[.!?])\s+(?=[^\sa-z])|[\n;|]+/)) {
    const marked = sentence.replace(/\b((?:although|though|while|whereas|even if|even though)\b[^,]*),/gi, "$1\u0000");
    for (const part of marked.split(/\u0000|\b(?:but|however)\b/i)) {
      // A real clause is a line or two. Text without any stops is cut, so a posting cannot make this slow.
      const clause = part.trim().slice(0, MAX_CLAUSE);
      if (clause.length > 2) out.push(clause);
    }
  }
  return out;
}

/**
 * True when the words before a statement, back to the start of its clause or the last colon ("Don't let
 * sponsorship stop you: we sponsor H-1B"), or the few words after it, turn the statement around.
 */
function turned(clause: string, start: number, end: number): boolean {
  const from = clause.lastIndexOf(":", start - 1) + 1;
  return NEGATOR.test(clause.slice(from, end).replace(NOT_A_NEGATION, " ")) || NEGATED_AFTER.test(clause.slice(end));
}

function saysSponsors(clause: string): boolean {
  if (!(VISA_CONTEXT.test(clause) || VISA_NAMES.test(clause))) return false;
  for (const pattern of SPONSORS) {
    for (const m of clause.matchAll(pattern)) {
      // "o1" and "e3" in lower case are model names and the like, not visas.
      if (/^(?:o1|e3|tn|l1)\b/.test(m[0])) continue;
      if (!turned(clause, m.index, m.index + m[0].length)) return true;
    }
  }
  return false;
}

function saysOptWelcome(clause: string): boolean {
  const names = [...clause.matchAll(OPT_NAME)].slice(0, 20);
  // In a clause that says no ("Applicants on OPT or CPT who will require sponsorship should not apply"), "sponsorship"
  // and "candidates on OPT" describe who is turned away: only a plain welcome word counts there.
  const saysNo = names.length > 0 && NO_SPONSORSHIP.test(clause);
  const words = names.length > 0 ? [...clause.matchAll(OPT_WELCOME)].filter((w) => !(saysNo && /^sponsor/i.test(w[0]))).slice(0, 60) : [];
  for (const name of names) {
    const isCpt = /^(?:CPT|[Cc]urricular)/.test(name[0]);
    if (isCpt && (/^\s*(?:codes?\b|\/\s*SFT)/.test(clause.slice(name.index + name[0].length)) || !(STUDENT_CONTEXT.test(clause) || /\bOPT\b/.test(clause)))) continue;
    for (const word of words) {
      if (Math.abs(word.index - name.index) > 60) continue;
      const end = Math.max(word.index + word[0].length, name.index + name[0].length);
      if (!turned(clause, Math.min(word.index, name.index), end)) return true;
    }
  }
  if (saysNo) return false;
  for (const m of clause.matchAll(ON_OPT)) if (!turned(clause, m.index, m.index + m[0].length)) return true;
  return false;
}

/** What a posting says to someone who needs a visa. Both false when it says nothing, or only says no. */
export function visaStatements(text: string): { sponsorsVisa: boolean; welcomesOptCpt: boolean } {
  let sponsorsVisa = false;
  let welcomesOptCpt = false;
  if (!/sponsor|visa|immigra|\bOPT\b|\bCPT\b|F-1|h-?1-?b|\bO-?1|\bE-?3|practical training/i.test(text)) return { sponsorsVisa, welcomesOptCpt };
  for (const clause of clauses(text)) {
    if (NOT_ABOUT_VISAS.test(clause) || ROLE_DUTY.test(clause)) continue;
    // A question ("Is visa sponsorship available? No.") and a concession ("Although we sponsor visas for some
    // roles, this one is not eligible") are not offers.
    if (/\?["'”’)\s]*$/.test(clause) || /^\W*(?:although|though|even though|even if|whereas)\b/i.test(clause)) continue;
    sponsorsVisa ||= saysSponsors(clause);
    welcomesOptCpt ||= saysOptWelcome(clause);
    if (sponsorsVisa && welcomesOptCpt) break;
  }
  return { sponsorsVisa, welcomesOptCpt };
}

export interface PostingFacts {
  /** The lowest "N years of experience" the posting states, or null when it states none. */
  yearsRequired: number | null;
  /** A yearly range written in the posting with its currency beside it, or null. */
  pay: { min: number; max: number; currency: string } | null;
  flags: JobFlag[];
}

/** An amount as a number: "211.4K" is 211,400; "120.000" and "120,000.00" are 120,000; "25,00,000" is 2,500,000. */
function amount(raw: string): number {
  const t = raw.replace(/\s/g, "").toLowerCase();
  if (t.endsWith("k")) return Math.round(parseFloat(t.slice(0, -1).replace(",", ".")) * 1000);
  return Number(t.replace(/[.,]\d{1,2}$/, "").replace(/[.,]/g, ""));
}

/** Words before a range that say it is the base pay: "Salary", "Base pay range", "Compensation: ". */
const SAYS_SALARY = /\b(?:salary|salaries|base|pay|compensation|comp|annual|annually|wage|ote|on-target earnings)\b/i;
/** Words that make a range something other than the base pay: equity, a bonus, what a product saves, money raised. */
const NOT_SALARY = /\b(?:equity|stock|rsus?|options?|shares|bonus(?:es)?|signing|sign-on|commission|saves?|saving|savings|revenue|arr|funding|raised|valuation|budget|clients?|customers?|grants?|stipend|relocation|tuition|reimburse\w*|401\(?k\)?|matching)\b/i;

/**
 * The yearly pay range written in a text with a currency beside it. A range the words before it call the salary or
 * base pay comes first ("Equity $80,000-$120,000. Salary $150,000-$180,000." is 150 to 180k); one about equity, a
 * bonus, savings or money raised is never pay ("saves clients $40,000-$60,000 per year"); otherwise the first. The
 * currency is the one its marks name; a bare "$" is US dollars. Two different currencies other than US dollars beside
 * one range say nothing for sure.
 */
function payIn(text: string): PostingFacts["pay"] {
  let seen = 0;
  let plain: PostingFacts["pay"] = null;
  let previousEnd = 0;
  for (const m of text.matchAll(PAY_RANGE)) {
    if (++seen > 8) break;
    // The words of the same sentence just before the range, back to the range before it at most ("Equity $80k-$120k
    // and base salary $150k-$180k": "and base salary"), and just after it ("$80,000-$120,000 in equity").
    const before = text.slice(Math.max(previousEnd, m.index - 80), m.index).split(/[.!?;]\s|\n/).pop() ?? "";
    previousEnd = m.index + m[0].length;
    const following = text.slice(m.index + m[0].length, m.index + m[0].length + 40).split(/[.!?\n;]/)[0] ?? "";
    const salary = SAYS_SALARY.test(before) && !NOT_SALARY.test(before);
    if (!salary && (NOT_SALARY.test(before) || NOT_SALARY.test(following))) continue;
    // A code written just after the range, in brackets or not: "$120,000 - $150,000 (CAD)".
    const after = new RegExp(`^\\s*\\(?\\s*(${CURRENCY_MARK})`, "i").exec(text.slice(m.index + m[0].length, m.index + m[0].length + 12))?.[1] ?? "";
    const codes = new Set([...m[0].matchAll(MARK_IN), ...(after ? [[after]] : [])].map((k) => currencyOf(k[0]!)).filter((c): c is string => c !== null));
    if (codes.size === 0) continue;
    const others = [...codes].filter((c) => c !== "USD");
    if (others.length > 1) continue;
    const currency = others[0] ?? "USD";
    const min = amount(m[1]!);
    const max = amount(m[2]!);
    const [low, high] = YEARLY_BOUNDS[currency] ?? USUAL_BOUNDS;
    if (!(min >= low && max >= min && max <= high)) continue;
    if (salary) return { min, max, currency };
    plain ??= { min, max, currency };
  }
  return plain;
}

export function extractFacts(text: string, hadHiddenText = false): PostingFacts {
  const flags: JobFlag[] = [];
  const noSponsorship = NO_SPONSORSHIP.test(text);
  if (CITIZENSHIP.test(text)) flags.push("citizenship");
  if (CLEARANCE.test(text)) flags.push("clearance");
  if (noSponsorship) flags.push("no_sponsorship");
  if (CITIZEN_OR_PR.test(text)) flags.push("citizen_or_pr");
  if (E_VERIFY.test(text)) flags.push("e_verify");
  if (hadHiddenText) flags.push("hidden_text");
  if (INSTRUCTION_LIKE.test(text)) flags.push("instruction_like");
  if (WORKS_WITH_AI.test(text)) flags.push("works_with_ai");
  if (NO_AI_INTERVIEW.test(text)) flags.push("no_ai_interview");
  const visa = visaStatements(text);
  // A general "we sponsor visas" next to a no for this job ("not for this role", "no new H-1B petitions") is a no.
  if (visa.sponsorsVisa && !noSponsorship) flags.push("sponsors_visa");
  if (visa.welcomesOptCpt) flags.push("welcomes_opt_cpt");

  const years = [...text.matchAll(YEARS)].map((m) => Number(m[1])).filter((n) => n >= 1 && n <= 20);

  return { yearsRequired: years.length > 0 ? Math.min(...years) : null, pay: payIn(text), flags };
}
