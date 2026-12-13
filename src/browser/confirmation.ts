/** Words that turn a line into a refusal: "could not be submitted", "no longer accepting applications". */
export const NOT_SENT = /\b(?:not|no longer|could ?n[o']t|cannot|can't|unable|unfortunately|failed|error|errors|fix|been filled|closed)\b/i;

/** A line that says plainly the application went in. */
const SAYS_SENT =
  /thank(s| you) for (applying|your application)|application (has been |was )?(received|submitted|sent)\b|we('ve| have) received your application|your application (has been|was) (received|submitted)|successfully (submitted|applied)/i;

/**
 * Whether new lines on the page also say, in a sentence with no refusal word, that it went in: a plain receipt or
 * "You're all set". Used only to keep a send whose page says both: it stays "sent, not confirmed", never confirmed.
 */
export function saysReceipt(lines: readonly string[]): boolean {
  return lines
    .join("\n")
    .split(/\n+|(?<=[.!?])\s+/)
    .some((line) => (SAYS_SENT.test(line) || /\byou(?:['’]re| are) all set\b/i.test(line)) && !NOT_SENT.test(line));
}

/**
 * Whether a job system is showing that an application went in: it moved to a thank-you or confirmation page, or
 * the page now says so in plain words. Only what is new since the button was pressed should be passed as the
 * page's text: a page that already said "Thank you for your interest" before has not confirmed anything. A line that
 * also says the application did not go, or that the job is closed, is never a confirmation.
 */
export function looksSubmitted(formUrl: string, nowUrl: string, pageText: string): boolean {
  let moved = false;
  if (nowUrl !== formUrl) {
    try {
      const u = new URL(nowUrl);
      // A whole part of the address: "/thanks", not "/success-stories" or "/confirmation-required", and no error in it.
      moved = /\/(thanks|thank-you|thankyou|confirmation|confirmed|success|submitted)\/?$/i.test(u.pathname) && !/error|fail/i.test(`${u.search}${u.hash}`);
    } catch {
      moved = false;
    }
  }
  const says = pageText.split(/\n+|(?<=[.!?])\s+/).some((line) => SAYS_SENT.test(line) && !NOT_SENT.test(line));
  return moved || says;
}
