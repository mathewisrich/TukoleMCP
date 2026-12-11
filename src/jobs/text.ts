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

const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px|pt|em)?\s*[;"']|opacity\s*:\s*0\s*[;"']/i;

export interface CleanText {
  text: string;
  /** True when the HTML contained elements styled to be invisible. Their text is removed. */
  hadHiddenText: boolean;
}

/** HTML to readable text. Scripts, styles and invisible elements are dropped. */
export function htmlToText(html: string): CleanText {
  let hadHiddenText = false;
  const visible = html
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<([a-z][a-z0-9]*)\b([^>]*)>[\s\S]*?<\/\1>/gi, (whole, _tag: string, attrs: string) => {
      if (!HIDDEN_STYLE.test(attrs)) return whole;
      hadHiddenText = true;
      return " ";
    });
  const text = decodeEntities(
    visible
      .replace(/<\s*(br|\/p|\/div|\/h[1-6]|\/tr|\/ul|\/ol)\s*\/?>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n• ")
      .replace(/<[^>]+>/g, " "),
  )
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

const AMOUNT = String.raw`\$\s?(\d{2,3}(?:,\d{3})+(?:\.\d+)?|\d{2,3}(?:\.\d+)?\s?k)`;
const PAY_RANGE = new RegExp(`${AMOUNT}\\s*(?:-|–|—|to)\\s*${AMOUNT}`, "i");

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
  /** An annual US-dollar range written in the posting, or null. */
  pay: { min: number; max: number } | null;
  flags: JobFlag[];
}

function dollars(raw: string): number {
  const cleaned = raw.replace(/[,\s]/g, "").toLowerCase();
  return cleaned.endsWith("k") ? Math.round(parseFloat(cleaned) * 1000) : Math.round(parseFloat(cleaned));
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

  let pay: PostingFacts["pay"] = null;
  const range = PAY_RANGE.exec(text);
  if (range) {
    const min = dollars(range[1]!);
    const max = dollars(range[2]!);
    // Only annual salaries: hourly rates and bonuses are too small, typos too large.
    if (min >= 30_000 && max >= min && max <= 2_000_000) pay = { min, max };
  }

  return { yearsRequired: years.length > 0 ? Math.min(...years) : null, pay, flags };
}
