/**
 * Whether the user's own latest message plainly tells Tukole to submit. The
 * chat app passes the message as the user wrote it; the app also asks the user
 * to allow the call, because submit_application is marked destructive. The
 * check is by fixed rules: a "submit" or "send" aimed at the application, with nothing turning it into a no, a "not
 * yet", a question, a condition, the user's own plan to send it themselves, or
 * words someone else said.
 *
 * Every sentence that speaks of submitting or sending must be a plain
 * instruction; one that is not is enough to refuse. A wrong refusal costs the
 * user one more message; a wrong yes sends an application.
 */

const SAYS_SUBMIT =
  /\bsubmit\b|\bsend\s+(?:it|them|these|those|both|all|each|the\s+(?:application|applications|form|forms|\w+\s+(?:one|ones|application))|my\s+(?:application|applications)|the\s+\d+|\d+|(?:it|them)\s+(?:in|off|now))\b|\bgo ahead and (?:submit|send|apply)\b|\bapply (?:now|for me)\b/i;
const SAYS_NO =
  /\b(?:don'?t|do not|dont|not yet|never|no|wait|hold(?: off)?|stop|cancel|before you|until|without)\b[^.?!]{0,40}\b(?:submit|send|apply)|\b(?:submit|send)\b[^.?!]{0,20}\b(?:later|tomorrow|next week)\b|\bnot\s+(?:to\s+)?(?:submit|send|apply)\b/i;
/** Words that put the whole message on hold, wherever they are. */
const HOLDS = /\b(?:wait|hold on|hold off|not yet|not now|on second thought)\b/i;
const VERB = /\b(?:submit|send|apply)\b/i;
/** A sentence that opens as a question asks; it does not tell. */
const QUESTION_START = /^(?:should|shall|can|could|would|will|do|does|did|is|are|am|has|have|was|were|why|how|what|when|where|which|who)\b/i;
/** The user means to send it themselves. */
const OWN_PLAN =
  /\b(?:i'?ll|i will|i'?m going to|i am going to|i'?m gonna|i want to|i wanna|i'?d like to|i would like to|i'?d rather|i can|i could|i shall|i should|i need to|i have to|let me|we'?ll|we will|we can)\s+(?:\w+\s+){0,2}?(?:submit|send|apply)\b|\bmyself\b|\bon my own\b/i;
/** Words someone else said: a page, a recruiter, a button. */
const REPORTED = /\b(?:says?|said|saying|told (?:me|us) to|tells (?:me|us) to|asked (?:me|us) to|asks (?:me|us) to|wants? (?:me|us) to|the word)\b[^.?!]{0,20}\b(?:submit|send|apply)\b|["“'‘](?:submit|send)\b/i;
/** Asks for the form to be filled in the same breath: the user has not seen it filled yet. */
const FILLS = /\bfill(?:s|ing)?\b(?!\s+(?:out|in)\s+(?:the|that|this|my)\s+(?:last|missing|empty|remaining)\b)/i;
/** A condition or a later time: not a plain "now". */
const CONDITIONAL = /\b(?:if|unless|once|after|until|before|maybe|perhaps|might|later|tomorrow|tonight)\b/i;

export interface WordsCheck {
  ok: boolean;
  why: string;
}

const no = (why: string): WordsCheck => ({ ok: false, why });

export function saysSubmit(words: string): WordsCheck {
  const text = words.replace(/\s+/g, " ").trim();
  if (text === "") return no("no words were given; pass the user's latest message exactly as they wrote it");
  if (text.length > 2000) return no("that is longer than a message; pass only the user's latest message");
  if (!SAYS_SUBMIT.test(text)) return no('the user\'s latest message does not tell Tukole to submit. Show them the filled form and ask them to say "submit" when they have checked it');
  if (SAYS_NO.test(text) || HOLDS.test(text)) return no("the user's message says not to submit yet");
  if (FILLS.test(text)) return no("the user's message asks to fill the form too, so they have not seen it filled. Fill it, show them the result, and submit when their next message says to");
  const sentences = words
    .split(/(?<=[.!?;])\s+|\s*\n+\s*/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  // A short question next to a "submit" ("Submit. Should I?", "Right?") asks about it.
  if (sentences.some((s) => s.endsWith("?") && s.split(" ").length <= 4)) return no("the user's message asks a question about submitting; answer it, and submit only when they say to");
  let told = false;
  for (const sentence of sentences) {
    if (!VERB.test(sentence)) continue;
    if (sentence.includes("?") || QUESTION_START.test(sentence)) return no("the user's message asks a question about submitting; answer it, and submit only when they say to");
    if (OWN_PLAN.test(sentence)) return no("the user's message says they will send it themselves");
    if (REPORTED.test(sentence)) return no("the user's message repeats words someone else said; it does not tell Tukole to submit");
    if (CONDITIONAL.test(sentence)) return no('the user\'s message sets a condition or a later time; submit only when they plainly say "submit" now');
    if (SAYS_SUBMIT.test(sentence)) told = true;
  }
  if (!told) return no('the user\'s latest message does not plainly tell Tukole to submit. Ask them to say "submit" when they have checked the form');
  return { ok: true, why: "the user's latest message says to submit" };
}
