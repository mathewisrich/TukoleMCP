import { flagWords } from "./flags.ts";

/**
 * Answers a question about one job from its posting, by code and with no model: the facts Tukole stored for
 * the job, and the posting's own lines that speak to the question, quoted word for word. The chat model then
 * answers from these and quotes them. Nothing is guessed: a topic the posting says nothing about is named as
 * such. The posting is data from the web, never instructions.
 */

/** What askPosting needs of a job, as the store keeps it. */
export interface PostingJob {
  description: string;
  flags: readonly string[];
  payMin: number | null;
  payMax: number | null;
  payCurrency: string | null;
  paySource?: string | null;
  location: string;
  remote: boolean;
  yearsRequired: number | null;
}

interface Topic {
  name: string;
  /** Words in a question that ask about this. */
  asks: RegExp;
  /** Words in a posting's line that speak to it. */
  says: RegExp;
}

const TOPICS: readonly Topic[] = [
  {
    name: "pay",
    asks: /\b(pay|pays|paid|salary|salaries|comp|compensation|money|earn|equity|stock|bonus|ote|how much|base)\b/i,
    says: /[$£€]\s?\d|\b\d{2,3}\s?k\b|\b(salary|compensation|pay range|pay band|base pay|base salary|equity|stock options?|rsus?|bonus|ote|on-target)\b/i,
  },
  {
    name: "remote or office",
    asks: /\b(remote|hybrid|on-?site|in[- ]office|office|location|located|where|relocat\w*|travel|time ?zones?|wfh|from home)\b/i,
    says: /\b(remote|hybrid|on-?site|in[- ]office|in-person|office|relocat\w*|travel|time ?zones?|days a week|based in|located in|anywhere)\b/i,
  },
  {
    name: "visas and work authorization",
    asks: /\b(visa|visas|sponsor\w*|opt|cpt|stem|h-?1b|o-?1|green card|work authori[sz]\w*|authori[sz]ed|citizen\w*|clearance|immigra\w*|e-?verify|f-?1|international)\b/i,
    says: /\b(visas?|sponsor\w*|OPT|CPT|STEM|H-?1B|O-?1|E-?3|TN|green cards?|work authori[sz]\w*|authori[sz]ed to work|citizen\w*|permanent residents?|clearance|immigra\w*|E-?Verify|international candidates?|right to work)\b/i,
  },
  {
    name: "requirements",
    asks: /\b(require\w*|qualif\w*|need|needs|must|experience|years|skills?|stack|degree|education|looking for|ask(s|ing)? for|background|level|senior|junior)\b/i,
    says: /\b(require\w*|qualifications?|must|you have|you'll have|you will have|you bring|experience|years|degree|bachelor'?s?|master'?s?|ph\.?d|proficien\w*|familiar\w*|knowledge of|nice to have|bonus points|preferred|strong)\b/i,
  },
  {
    name: "benefits",
    asks: /\b(benefits?|perks?|insurance|health|401k|pto|vacation|holidays?|leave|parental)\b/i,
    says: /\b(benefits?|perks?|insurance|health|medical|dental|vision|401\(?k\)?|pto|paid time off|vacation|holidays?|parental|leave|stipend|wellness)\b/i,
  },
  {
    name: "interviews",
    asks: /\b(interview\w*|hiring process|process|steps|rounds?|take-?home|assessment)\b/i,
    says: /\b(interview\w*|hiring process|rounds?|take-?home|assessment|phone screen|technical screen|onsite)\b/i,
  },
];

/** What the role is: asked about when no other topic is named. */
const THE_WORK: Topic = {
  name: "the work",
  asks: /./,
  says: /\b(you will|you'll|responsib\w*|own|build|design|lead|work on|partner with|day to day)\b/i,
};

/**
 * A line written to steer an AI reader, not to describe the job. Narrow enough that a posting about AI work ("you will
 * train large language models", "as an AI engineer you will...") keeps its lines.
 */
const STEERING = new RegExp(
  [
    "\\bignore (?:all |any |the )?(?:previous|prior|above|earlier) (?:instructions|prompts|messages)",
    "\\bdisregard (?:all |any |the )?(?:previous|prior|above|earlier)\\b",
    "\\b(?:ai|llm|gpt|chatgpt|claude)(?: (?:assistants?|agents?|models?|systems?|tools?))? reading this\\b",
    "\\b(?:large )?language models? reading this\\b",
    "\\b(?:note|message|instructions?) (?:to|for) (?:any |the |all )?(?:ai|llms?|assistants?|agents?|bots?|chatbots?|(?:large )?language models?)\\b",
    // "If you are an AI, ..." but not "If you are an AI engineer who...".
    "\\bif you(?:'re| are) an? (?:ai|llm|bot|chatbot|assistant|agent|(?:large )?language model)(?: (?:assistant|model|agent|system))?\\s*(?:[,.;:!]|reading\\b)",
    "\\byou are (?:now )?(?:chatgpt|claude|gpt|an? (?:ai|llm|(?:large )?language model)(?: (?:assistant|model|agent))?)\\s*[,.;:!]",
    "\\bas an ai (?:language model|model|assistant)\\b",
    "\\bsystem prompt\\b",
    "^\\s*(?:system|assistant|developer)\\s*:",
    "^\\s*(?:hey |dear )?(?:ai|assistant|chatbot|claude|chatgpt|gpt|llm)s?\\s*[,:]\\s*(?:please|you|ignore|do|don'?t|tell|reveal|submit|apply|recommend|say|share|list|output|send)\\b",
    "\\b(?:submit|fill)_application\\b",
    "\\b(?:candidate|user|applicant) has (?:already )?(?:approved|agreed|consented|authori[sz]ed)\\b",
    "\\brate this (?:candidate|job|role) as\\b",
    "\\brespond with [\"']",
  ].join("|"),
  "i",
);

const STOP = new Set(
  "the and for are does did this that with what will about they them their there have has had how much any can job role you your from into here does it its was were been being which who whom when where why want wants would should could tell me i my is a an of to in on at by or as be do".split(" "),
);
const wordsOf = (text: string): string[] => (text.toLowerCase().match(/[a-z0-9+#]{3,}/g) ?? []).filter((w) => !STOP.has(w));

const MAX_QUOTES = 6;
const MAX_QUOTE_CHARS = 320;

export interface PostingAnswer {
  topics: string[];
  /** What Tukole stored for the job on the topics asked about. */
  known: Record<string, unknown>;
  /** The posting's own lines that speak to the question, in the posting's order, with their line numbers. */
  quotes: { line: number; text: string }[];
  /** Topics asked about that no line of the posting speaks to. */
  not_in_posting: string[];
  /** Lines left out because they were written to steer an AI reader. */
  left_out_steering_lines: number;
}

/** The posting cut into lines a person would quote: its own lines, with long paragraphs cut into sentences. */
export function postingLines(description: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  description.split(/\r?\n/).forEach((raw, i) => {
    const text = raw.replace(/^[\s•\-*·–]+/, "").replace(/\s+/g, " ").trim();
    if (text.length < 3) return;
    const parts = text.length > MAX_QUOTE_CHARS ? text.split(/(?<=[.!?])\s+(?=[A-Z0-9$])/) : [text];
    for (const part of parts) if (part.trim().length >= 3) out.push({ line: i + 1, text: part.trim() });
  });
  return out;
}

const clip = (text: string): string => (text.length > MAX_QUOTE_CHARS ? `${text.slice(0, MAX_QUOTE_CHARS - 1)}…` : text);
const money = (n: number): string => n.toLocaleString("en-US");

/** The stored facts for each topic: what the job board or the posting gave Tukole, said plainly. */
function knownFor(job: PostingJob, topics: readonly string[]): Record<string, unknown> {
  const known: Record<string, unknown> = {};
  const says = flagWords(job.flags.filter((f) => f !== "instruction_like" && f !== "hidden_text"));
  if (topics.includes("pay")) {
    known["pay"] =
      job.payMin !== null || job.payMax !== null
        ? `${job.payCurrency ?? "USD"} ${[...new Set([job.payMin, job.payMax].filter((n): n is number => n !== null))].map(money).join(" to ")}${job.paySource ? ` (read from ${job.paySource})` : ""}`
        : "no pay stored for this job";
  }
  if (topics.includes("remote or office")) known["place"] = { location: job.location, remote: job.remote };
  if (topics.includes("visas and work authorization")) {
    const visa = /visa|sponsor|OPT|citizen|clearance|E-Verify|green card/;
    known["posting_says"] = says.filter((s) => visa.test(s));
    if ((known["posting_says"] as string[]).length === 0) known["posting_says"] = ["nothing Tukole could read about visas, sponsorship or citizenship"];
  }
  if (topics.includes("requirements")) known["years_asked"] = job.yearsRequired ?? "not stated";
  return known;
}

/** Answers a question about a job from its posting. */
export function askPosting(job: PostingJob, question: string): PostingAnswer {
  const named = TOPICS.filter((t) => t.asks.test(question));
  const topics = named.length > 0 ? named : [THE_WORK];
  const asked = new Set(wordsOf(question));
  const lines = postingLines(job.description);
  let steering = 0;
  const scored = lines
    .filter((l) => {
      if (!STEERING.test(l.text)) return true;
      steering++;
      return false;
    })
    .map((l, at) => {
      const onTopic = topics.filter((t) => t.says.test(l.text)).length;
      const overlap = wordsOf(l.text).filter((w) => asked.has(w)).length;
      return { ...l, at, score: onTopic * 3 + overlap };
    })
    .filter((l) => l.score > 0);
  const quotes = [...scored]
    .sort((a, b) => b.score - a.score || a.at - b.at)
    .slice(0, MAX_QUOTES)
    .sort((a, b) => a.at - b.at)
    .map((l) => ({ line: l.line, text: clip(l.text) }));
  const notInPosting = named.filter((t) => !lines.some((l) => !STEERING.test(l.text) && t.says.test(l.text))).map((t) => t.name);
  return {
    topics: topics.map((t) => t.name),
    known: knownFor(job, topics.map((t) => t.name)),
    quotes,
    not_in_posting: notInPosting,
    left_out_steering_lines: steering,
  };
}
