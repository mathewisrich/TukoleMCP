import { withoutAccents } from "../strings.ts";

/**
 * Whether an address carries text it should not: one of the user's answers in a send a form tried to make, or the
 * user's details in a link or web address the model wrote. The model picks the addresses Tukole opens, and a page
 * can steer it, so an address can be a way to send text out: in its host, its path or its query.
 *
 * Addresses and values are compared in a plain form: %-codes undone, lower case, accents off, and every run of
 * punctuation and spaces one space. "Refund%20expected:%204321", "refund-expected-4321" and "Refund expected 4321"
 * are the same there. A value counts only as whole words, so "Test" is not found in "testing".
 */

/** A long number: 7 digits or more, in groups split by spaces, dashes, dots, brackets or a plus. */
const NUMBER_RUN = /\d+(?:[ ().+-]{1,3}\d+)*/g;
const MIN_NUMBER_DIGITS = 7;
/** An email address. */
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
/** A long code that mixes letters and digits, such as a password or a key. */
const CODE = /[\p{L}\p{N}]{10,}/gu;
/** A value this long once squashed (no spaces, no punctuation) is looked for squashed too, so run-together words still count. */
const SQUASHED_MIN = 16;

/** Undoes %-codes, twice encoded too. A stray "%" leaves the rest readable. */
function undoPercent(text: string): string {
  let out = text;
  for (let i = 0; i < 3; i++) {
    const next = out.replace(/(?:%[0-9a-f]{2})+/gi, (codes) => {
      try {
        return decodeURIComponent(codes);
      } catch {
        return codes;
      }
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

/** A text in the plain form that addresses and values are compared in. */
export function plainForm(text: string): string {
  return withoutAccents(undoPercent(text.replace(/\+/g, " ")))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const squashed = (plain: string): string => plain.replace(/ /g, "");

/** The digits of each long number in a text, and of each single run of digits. */
function numbersIn(text: string): Set<string> {
  const plain = withoutAccents(undoPercent(text.replace(/\+/g, " ")));
  return new Set([...(plain.match(NUMBER_RUN) ?? []), ...(plain.match(/\d+/g) ?? [])].map((n) => n.replace(/\D/g, "")));
}

/** A value that is a long number and nothing else, as digits; otherwise null. */
function numberOnly(plain: string): string | null {
  if (!/^[\d ]+$/.test(plain)) return null;
  const digits = plain.replace(/ /g, "");
  return digits.length >= MIN_NUMBER_DIGITS ? digits : null;
}

/**
 * Whether an address carries one of these values: as whole words, or run together when the value is long, or, for
 * a long number, its digits however they are grouped (a country code in front of a phone number still counts).
 * Values shorter than `min` characters in plain form are not looked for, except long numbers.
 */
export function carries(address: string, values: readonly string[], min = 3): boolean {
  const plain = ` ${plainForm(address)} `;
  const flat = squashed(plain);
  let numbers: Set<string> | null = null;
  return values.some((value) => {
    const v = plainForm(value);
    if (v === "") return false;
    const digits = numberOnly(v);
    if (digits !== null) {
      numbers ??= numbersIn(address);
      for (const n of numbers) if (n === digits || (digits.length >= 10 && n.endsWith(digits) && n.length - digits.length <= 3)) return true;
      return false;
    }
    if (v.length < min) return false;
    if (plain.includes(` ${v} `)) return true;
    const s = squashed(v);
    return s.length >= SQUASHED_MIN && flat.includes(s);
  });
}

/**
 * The parts of a text that point at one person or one record wherever they turn up: email addresses, numbers of 7
 * digits or more (a phone, an account, an id), and long codes that mix letters and digits.
 */
export function tellingParts(text: string): string[] {
  const plain = withoutAccents(text);
  const numbers = (plain.match(NUMBER_RUN) ?? []).map((n) => n.replace(/\D/g, "")).filter((n) => n.length >= MIN_NUMBER_DIGITS);
  const codes = (plain.match(CODE) ?? []).filter((c) => /\p{L}/u.test(c) && /\d/.test(c));
  return [...new Set([...(plain.match(EMAIL) ?? []), ...numbers, ...codes])];
}

/**
 * Whether a whole line says enough to be looked for in an address on its own. A short line, or a few words with no
 * number, may well be a job title ("Senior Data Analyst"), and a job's own link often holds its title.
 */
export function saysEnough(text: string): boolean {
  const plain = plainForm(text);
  const words = plain === "" ? 0 : plain.split(" ").length;
  return plain.length >= 12 && words >= 2 && (/\d/.test(plain) || words >= 6);
}

/** Whether a contact detail (a name, an email address, a link) is long enough to be looked for in an address. */
export function namesEnough(text: string): boolean {
  const plain = plainForm(text);
  return plain.length >= 8 && plain.includes(" ");
}
