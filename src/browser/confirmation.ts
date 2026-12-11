/**
 * Whether a job system is showing that an application went in: it moved to a thank-you or confirmation page, or
 * the page now says so in plain words. Only what is new since the button was pressed should be passed as the
 * page's text: a page that already said "Thank you for your interest" before has not confirmed anything.
 */
export function looksSubmitted(formUrl: string, nowUrl: string, pageText: string): boolean {
  const moved = nowUrl !== formUrl && /\/(thanks|thank-you|thankyou|confirmation|confirmed|success|submitted)\b/i.test(nowUrl);
  const says =
    /thank(s| you) for (applying|your application|your interest)|application (has been|was) (received|submitted|sent)|we('ve| have) received your application|your application (has been|was) (received|submitted)|successfully (submitted|applied)/i.test(
      pageText,
    );
  return moved || says;
}
