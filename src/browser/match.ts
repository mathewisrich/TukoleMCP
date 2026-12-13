import { withoutAccents } from "../strings.ts";

/**
 * Decides what an application-form field is asking for, from its label alone.
 * Fixed rules, no model. A field that matches nothing is left for the user,
 * and so is anything personal that a person should answer themselves.
 */

export interface FormField {
  /** Position on the page, used to find the field again. */
  index: number;
  label: string;
  /** text, email, tel, url, textarea, select, radio, checkbox, file, combobox. */
  kind: string;
  required: boolean;
  /** The choices, for a select or a radio group. */
  options: string[];
  /** The field's own id or name in the page, when it has one. */
  name?: string;
  /** For a file box: the test or data name the job system gives it ("input-resume", "resume"). */
  hint?: string;
  /**
   * Set when the field sits in one entry of an education or work list (Kula, Workable and Greenhouse
   * draw one block per school or job): the entry's place in the list, 0 for the first.
   */
  entry?: number;
  /** Which kind of list that entry is in, when the page says: a school, or a job. */
  section?: "education" | "work";
}

export type FieldPlan =
  | { action: "fill"; answerKey: string; sensitive?: true }
  | { action: "leave"; reason: string; ask?: true; own?: true };

/**
 * The kinds of field that offer fixed choices. The user's own work-authorization, citizenship and
 * personal answers are only ever picked from one of these, never typed into a box.
 */
export const CHOICE_KINDS: ReadonlySet<string> = new Set(["select", "radio", "yesno", "combobox"]);

const RULES: readonly (readonly [key: string, pattern: RegExp])[] = [
  // "First & Last Name" (Ashby), "First and last name", "Full legal name": the whole name, not its last part.
  ["full_name", /\bfirst\b[^?]{0,20}\blast[ -]?name\b|\bfull (legal )?name\b|\blegal (full )?name\b/],
  ["first_name",/\b(first|given|preferred first)\s*name\b|^preferred name\b|^first$/],
  ["state", /\b(which|what) (u\.?s\.? )?state\b|state or (canadian )?province|\bprovince\b|^state\b|state of residence/],
  ["last_name", /\b(last|family)\s*name\b|\bsurname\b|^last$/],
  ["email", /\be-?mail\b/],
  ["phone", /\b(phone|mobile|cell)\b/],
  ["linkedin", /linkedin/],
  ["github", /github/],
  ["website", /^(?!other\b).*\b(website|portfolio|personal (site|url))\b/],
  ["employed_before", /\b(ever|previously|formerly|before) (been )?(employed|worked)\b|\bpreviously been employed\b|\b(are|were) you (currently |ever |formerly |previously )?(a|an) (current |former )?(?:[\w.&'-]+ ){0,4}employee\b|\bcurrent employee (with|of|at)\b|\bworked (for|at) [\w .&'-]{2,40} before\b/],
  ["country", /^country$|country (of residence|where you (currently )?(reside|live))|country (in which|where) you (currently )?(reside|live)|select the country where you/],
  ["current_company", /current (or (previous|most recent) )?(employer|company)|most recent (employer|company)|^(employer|company)( name)?$/],
  ["current_title", /current (or (previous|most recent) )?(job )?title|most recent (job )?title|^(job )?title$/],
  ["school", /^school\b|^university\b|^college\b|^institution\b|school name|name of (school|university|institution)/],
  ["degree", /^degree\b|highest (level of )?(education|degree)/],
  ["location", /\b(current location|location|city|where are you (currently |presently |now )?(based|located))\b|where do you plan (on|to) work(ing)? from/],
  ["full_name", /^(full |legal |your )?name\b|\bfull name\b|\blegal name\b/],
  ["home_address", /^(home |mailing |street |current )?address( line 1)?\b|^home address\b/],
  ["postal_code", /\b(zip|postal)( ?code)?\b/],
];

/**
 * A question about the right to work, in any of the ways forms put it: work or employment paired with authorization,
 * eligible, legal, allowed, permitted or a right ("Do you have authorization to work...", "Are you legally able to
 * work...", "eligible for employment", "unrestricted work rights").
 */
const AUTHORIZED =
  /authori[sz]ed to work|legally (authori[sz]ed|eligible|permitted)|eligible to work|right to work|work authori[sz]ation|\b(?:authori[sz]ation|authori[sz]ed|eligib(?:le|ility)|allowed|permitted|permission|entitled)\b(?: [\w.'-]+){0,3}? (?:to|for)(?: [\w.'-]+){0,2}? (?:work|employment|be employed)\b|\b(?:legal(?:ly)?|lawful(?:ly)?)\b(?: [\w.'-]+){0,3}? (?:work|working|employ\w*)\b|\b(?:work|working|employment|employ(?:ed)?)\b(?: [\w.'-]+){0,4}? (?:legally|lawfully)\b|\b(?:work|employment)\b(?: [\w.'-]+){0,2}? (?:authori[sz]ation|authori[sz]ed|eligibility|permits?|permission|rights?)\b|\brights? to (?:employment|be employed)\b/;
const SPONSORSHIP = /sponsor/;
/** The plain yes-or-no authorization question, not a request to describe a status. */
const AUTHORIZED_PLAIN =
  /\b(are|am) (you|i)\b[^.?]{0,40}\b(authori[sz]ed|eligible|permitted|allowed) to work\b|\bwould you be legally (eligible|authori[sz]ed|permitted) to (begin|start) (employment|work)|\bdo (you|i)\b(?: (?:currently|presently|now|legally|lawfully))*\s+(?:have|hold)\s+(?:(?:the|a|an)\s+)?(?:(?:current|valid|legal|lawful|full|unrestricted)\s+){0,2}(?:work authori[sz]ation|authori[sz]ation to work|right to work)\b/;
/** The plain sponsorship question: "will you (now or in the future) require/need ... sponsorship". */
const NEEDS_SPONSORSHIP = /\b(require|need)\b[^.?]{0,80}sponsor/;
/** Wording that turns the question round. */
const TWISTED = /\bwithout\b|\bunless\b|\bnot (require|need)\b|\bno (need|requirement)\b|\bnever\b|\bonly if\b/;
/**
 * Visa, citizenship and immigration words: a question naming one is about the user's eligibility ("Are you on OPT?",
 * "Are you a U.S. person under ITAR?"). "Opt in" and "CPT codes" are not.
 */
const VISA = /\bvisa\b|immigra|citizen|permanent residen|green card|work permit|\bh-?1b\b|\b(stem )?opt\b(?![ -]?(in|out)\b)|\bcpt\b(?! cod)|\bu\.? ?s\.? persons?\b|\bitar\b|\bexport control/;
/** Pay questions: allowed in change_form_answer (never stored, never drafted as open essays). */
export const PAY_WORDS = /\b(salary|compensation|pay (?:expectations?|requirements?)|desired pay|financial expectations?)\b/i;

/** Questions a person should answer themselves. They are never filled. */
const PERSONAL = /\b(gender|transgender|\bsex\b|lgbt|race|ethnic|hispanic|latino|veteran|military (service|status)|disab|pronouns?\b|sexual orientation|nationality|national origin|marital|religio|date of birth|age\b|how old|salary|compensation|pay (?:expectations?|requirements?)|desired pay|financial expectations?|armed forces|military\b|uniformed services?\b|active duty\b|national guard\b|reservists?\b|served in the (?:u\.? ?s\.? )?(?:army|navy|air force|marines?|marine corps|coast guard|space force|reserves?)\b)/;
/**
 * A question about work in some place other than the United States, or in "the country you are applying
 * for", which the form does not name. The saved answers are about the US, so such a question is left.
 */
const OTHER_PLACE = /\bthe (country|countries|location|region)\b|\bcountry (for which|where|in which|of the (role|job|position))\b|\bother than\b|\boutside\b|\b(canada|mexico|united kingdom|uk|england|scotland|ireland|germany|france|netherlands|spain|portugal|italy|poland|switzerland|sweden|norway|denmark|finland|belgium|austria|israel|india|singapore|japan|australia|new zealand|brazil|eu|european union|europe|emea|apac|latam)\b/;
/** Words that say where, other than "this country": a question with one names some place the saved answers may not be about. */
const PLACE_WORD = /\b(?:countr(?:y|ies)|nations?|states?|provinces?|territor(?:y|ies)|regions?|jurisdictions?|cit(?:y|ies)|abroad|overseas|internationally|worldwide|globally|anywhere|elsewhere)\b/;
/** What may follow "in", "within" and the like without naming a place: "in the future", "in a full-time role". */
const NOT_A_PLACE = new Set([
  "future", "past", "next", "coming", "near", "meantime", "order", "accordance", "addition", "lieu", "respect", "regard", "regards", "relation",
  "connection", "light", "case", "general", "particular", "short", "full", "full-time", "part-time", "person", "writing", "advance", "role",
  "position", "job", "capacity", "way", "manner", "form", "company", "organization", "organisation", "team", "field", "industry", "office", "time",
  "now", "years", "year", "months", "month", "weeks", "process", "application", "question", "support", "compliance", "good", "standing",
  "employer", "employers", "us",
]);
const DETERMINER = new Set(["the", "a", "an", "any", "this", "that", "our", "your", "their", "my", "its"]);

/**
 * Which place a work-authorization question is about: "us" when it names the United States, "none" when it names no
 * place at all ("Will you now or in the future require visa sponsorship?", "...to work in this country?"), and "other"
 * when it names, or may name, any other place. Every place not known to be the US counts as other: the saved answers
 * are about the US, and a question about anywhere else is the user's.
 */
export function placeNamed(question: string): "us" | "none" | "other" {
  const plain = question.toLowerCase().replace(/\s+/g, " ").trim();
  if (OTHER_PLACE.test(plain)) return "other";
  // The United States as forms write it, made one word. A lower-case "us" is the country only after "in" and the like.
  const l = question
    .replace(/\bUS\b/g, " the-us ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\b(?:the )?(?:united states(?: of america)?|u\.\s?s\.?(?:\s?a\.?)?|usa|america)(?![a-z])/g, " the-us ")
    .replace(/\b(in|within|inside|throughout|across) (?:the )?us\b/g, "$1 the-us")
    .replace(/\b(?:the )+the-us\b/g, "the-us")
    .replace(/\bthis country\b/g, " ")
    .replace(/\s+/g, " ");
  if (PLACE_WORD.test(l)) return "other";
  // Whatever follows "in", "within" or "from" must be the US or a word that is not a place ("in South Korea" is one).
  // "at our Toronto office" names a place as well as "in Toronto" does.
  for (const m of l.matchAll(/\b(?:in|within|inside|throughout|across|from|at)\s+([a-z0-9.'-]+)(?:\s+([a-z0-9.'-]+))?/g)) {
    const first = m[1]!;
    const next = DETERMINER.has(first) ? (m[2] ?? "") : first;
    if (next !== "the-us" && !NOT_A_PLACE.has(next)) return "other";
  }
  // "In the US or Mexico": a second place joined to the US.
  if (/the-us\s*(?:,|\/|&|\bor\b|\band\b)\s*(?!(?:will|would|do|does|did|are|is|have|has|can|could|require|requires|need|needs|now|if|for|on|without|with|the-us)\b)[a-z]/.test(l)) return "other";
  return /\bthe-us\b/.test(l) ? "us" : "none";
}

/** Canadian provinces, written short: "Toronto, ON" is not in a US state. */
const PROVINCE = /^(?:ab|bc|mb|nb|nl|ns|nt|nu|on|pe|qc|sk|yt)$/i;
/** The US itself, as a job's location writes it. */
const US_NAME = /^(?:the )?(?:united states(?: of america)?|u\.?s\.?a?\.?|america)$/i;

/**
 * State codes that are also countries' codes: "Toronto, CA" is Canada, "Tel Aviv, IL" Israel, "Bengaluru, KA, IN"
 * India. A location ending in one of these is not read as the US unless it says so ("San Francisco, CA, US"): a ZIP
 * code or a dollar sign is no sign, since "10115 Berlin, DE" has five digits and feeds call any pay dollars.
 */
const ALSO_A_COUNTRY = new Set(["AL", "AR", "AZ", "CA", "CO", "DE", "GA", "ID", "IL", "IN", "KY", "LA", "MA", "MD", "ME", "MN", "MO", "MS", "MT", "NC", "NE", "PA", "SC", "SD", "TN", "VA"]);

/** Whether one place in a job's location is in the US: the US itself, or a city in a state ("Austin, TX", "Austin, Texas"). */
function placeInUS(place: string): boolean {
  const parts = place
    .replace(/\b(?:remote|hybrid|on-?site|in[- ]office|based|anywhere in)\b/gi, " ")
    .replace(/\b\d{5}(?:-\d{4})?\b/g, " ")
    .split(/[,()[\]–—-]/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (parts.length === 0) return false;
  const last = parts[parts.length - 1]!;
  if (US_NAME.test(last)) return true;
  if (parts.length < 2 || parts.some((p) => PROVINCE.test(p))) return false;
  // A state written short, as US locations write it ("TX"), or in full; Georgia is also a country, so only "GA" says it.
  // "City, Region, IN" is a country's code after a region: a US place says "City, ST, US".
  if (/^[A-Z]{2}$/.test(last)) return STATES[last] !== undefined && !ALSO_A_COUNTRY.has(last);
  return last.toLowerCase() !== "georgia" && Object.values(STATES).some((s) => s.toLowerCase() === last.toLowerCase());
}

/**
 * Whether a job is in the United States, by its location: every place it names is in the US. "Remote", no location,
 * or any place not known to be in the US is not. Only then does a work-authorization question that names no place
 * take the user's saved answers, which are about the US.
 */
export function jobInUS(location: string): boolean {
  // "or" and "and" join places only in small letters: "Portland, OR" is Oregon.
  const places = location.split(/\s*(?:;|\||\/|•|\n)\s*|\s+(?:or|and)\s+/).map((p) => p.trim()).filter(Boolean);
  return places.length > 0 && places.every(placeInUS);
}

/**
 * The words of a check that a person is there, drawn as an ordinary field of the form: "I'm not a robot", "Type the
 * characters you see in the picture", "What is 3 + 4?". Such a field is never ticked, typed or picked by Tukole.
 * The words count wherever they stand in the label ("Verify security code", "Add 3+4 and enter the result"), because
 * a check that is missed could be answered from the chat.
 */
/** "human" as a word about being a person, not "human resources", "human factors" or "human-centered design". */
const HUMAN = String.raw`human(?![- ]?(?:resources?|factors|rights|capital|services|centered|centred|in[- ]the[- ]loop|computer|interest|interface))\b`;
const PERSON = String.raw`(?:an? )?(?:real |actual |live )?(?:person|${HUMAN}|people)`;
const PERSON_CHECK = new RegExp(
  [
    String.raw`captcha|\bnot an? (?:ro)?bot\b|\bare you an? (?:ro)?bot\b|\bare you ${PERSON}\b|^(?:i am|i'm|i’m|im) ${PERSON}\.?$|\b(?:i am|i'm|i’m|im) (?:an? )?(?:real|actual|live) (?:person|human)\b`,
    String.raw`\b(?:prove|verify|confirm|show)(?: that)? you(?:'re|’re| are)? (?:not (?:an? )?(?:ro)?bot|${PERSON}|not (?:an? )?(?:automated|machine|computer|script|program))\b`,
    String.raw`\b${HUMAN} (?:verification|check|test)\b|\b(?:robot|bot|spam) (?:check|test|verification|question|protection)\b|\banti[- ]?(?:spam|bot|robot)\b|\bsecurity (?:question|check|code)\b`,
    String.raw`\b(?:characters?|letters?|numbers?|digits?|words?|code|text) (?:that )?you see\b|\b(?:characters?|letters?|code|text|word) (?:shown|displayed) (?:in|on|above|below)\b`,
    String.raw`\b(?:type|enter) the (?:characters?|letters?|text|words?|numbers?) (?:(?:in|from|on) the (?:picture|image)|(?:shown )?(?:above|below))\b|\b(?:type|enter) the code (?:(?:in|from|on) the (?:picture|image)|shown (?:above|below|in the (?:picture|image)))\b`,
    String.raw`\b(?:what is|what's|solve|how much is|calculate) \d+ ?(?:\+|plus|x|×|\*|times|minus) ?\d+\b|\b\d+ ?(?:\+|plus|×) ?\d+\b|\b(?:sum|total|product) of \d+ and \d+\b`,
    String.raw`\b(?:first|second|third|fourth|fifth|last) (?:letter|word|digit|character) of\b|\bwhich of these is an? (?:animal|colou?r|fruit|number|vegetable|shape)\b`,
  ].join("|"),
);
/** A label that is only about robots or being human ("Robot", "Human?", "Not a robot", "Human or robot"), nothing more. */
const PERSON_CHECK_SHORT = /^(?:human|robots?|bots?|not an? (?:ro)?bot|(?:i am |i'm |i’m )?(?:an? )?human|human or (?:an? )?(?:ro)?bot|(?:ro)?bot or (?:an? )?human)$/;
/**
 * Ordinary questions that carry a check's words, each as a whole label. Read as a check such a question cannot be
 * answered at all and holds the form back, so these are taken out. A label is ordinary only when all of it is one of
 * these, built from the pieces listed here, with nothing after it but end marks and one listed note in brackets. Any
 * other word, number or ending leaves the label a check ("Percentage in 10+2 (to stop spam)", "Shift pattern 2+2+3
 * totals", "Are you a person with a pulse?"): it is left for the user, never guessed at.
 */
const SUMS = String.raw`\d+ ?\+ ?\d+(?: ?\+ ?\d+)?`;
const SUM_CHOICES = String.raw`${SUMS}(?:(?:,| or| and|,? or|,? and) ${SUMS}){0,3}`;
/** A pattern of work: days or weeks on and off, written as a sum ("Rotation 14+14", "a 4+4 shift"). */
const ROTA = String.raw`(?:(?:work(?:ing)? )?(?:shift|rotation|rota|roster|schedule|hitch)(?: pattern)?|(?:work(?:ing)?|hybrid) pattern)s?`;
/** A word about schooling. Beside "10+2" it makes that the school level it is in India, not a sum. */
const SCHOOLING = String.raw`(?:percentage|percent|marks|cgpa|aggregate|board|stream|year of passing|passing year)`;
const SCHOOL_LEVEL = String.raw`\(?10 ?\+ ?2(?: ?\+ ?[34])?\)?`;
/** Vetting of the applicant. "A security check", never "the security check", which may be the one on this page. */
const VETTING = String.raw`(?:an? |any )?(?:background(?: check| screening)?(?: (?:and|&|or|\/))? )?security check`;
/** Work on such systems, as a thing the applicant has done. Never the name of a check itself ("bot check", "security code"). */
const CHECK_TECH = String.raw`(?:anti[- ]?spam|anti[- ]?bot|bot protection|spam protection|security code reviews?)(?: (?:or|and) (?:fraud|abuse|risk))?(?: (?:systems?|tools?|software|products?|solutions?|vendors?|filters?|filtering|engineering))?`;
const ORDINARY = new RegExp(
  String.raw`^[^a-z0-9]*(?:` +
    [
      // A kind of person, not a person or a program.
      String.raw`are you (?:an? )?(?:person with (?:a |any )?(?:disability|disabilities)|people[- ](?:managers?|leaders?|leads?|person|oriented|focused))`,
      // A school level, with a word about schooling beside it.
      String.raw`${SCHOOLING}(?: (?:obtained |secured |scored )?(?:in|of|for))?:? ${SCHOOL_LEVEL}|${SCHOOL_LEVEL} ${SCHOOLING}(?: name)?|education:? ${SCHOOL_LEVEL}`,
      // A pattern of work, and years or months written as a sum.
      String.raw`(?:your |the )?(?:preferred |current |usual )?${ROTA}:? \(?${SUM_CHOICES}\)?|(?:can you|are you able to|are you willing to|are you comfortable with|would you) (?:work |do )?(?:an? |the )?${SUM_CHOICES}[- ]${ROTA}(?: offshore| onshore)?|which ${ROTA} do you prefer,? ${SUM_CHOICES}`,
      String.raw`(?:total |relevant |overall )?experience:? ${SUMS} (?:years|yrs)|notice period:? ${SUMS} (?:months|weeks)|are you enrolled in an? ${SUMS} (?:program(?:me)?|degree|course)`,
      // Vetting the applicant agrees to or has been through.
      String.raw`(?:(?:are you|would you be) (?:willing|able|prepared|happy) to (?:undergo|consent to|agree to|submit to)|(?:do you |i )?(?:consent|agree) to|have you (?:ever |previously |recently |already )?(?:passed|held|undergone|completed|had)) ${VETTING}(?: (?:before|in the (?:last|past) (?:\d+|two|three|five|seven|ten) years))?`,
      String.raw`background (?:check )?(?:and|&|or|\/) security check(?: consent| clearance)?`,
      // The applicant's own work on such systems.
      String.raw`(?:(?:please )?describe your |do you have |years of |your )?experience (?:with|in|of) ${CHECK_TECH}|${CHECK_TECH} experience|have you (?:ever )?(?:built|worked on|worked with|used|led|run|designed|managed|implemented|developed|shipped) ${CHECK_TECH}`,
    ].join("|") +
    String.raw`)[\s?.!:*]*(?:\((?:in )?(?:years?|yrs?|months?|%|percent|percentage|optional|required|if any|if applicable|or equivalent|offshore|onshore|days|weeks|yes ?\/ ?no)\)[\s?.!:*]*)?$`,
);

/** The label ends here, but for marks and one remark in brackets: "?", " *", " (required)". */
const ENDS = String.raw`[\s?.!:*]*(?:\([^)]*\)[\s?.!:*]*)?$`;
/**
 * A box the form asks everyone to leave empty, a trap for programs that fill every box: "Leave this field empty",
 * "If you are human, leave this field blank", "Do not fill in this field". The label says nothing else, so
 * "Middle name (leave this blank if none)" is an ordinary question. Tukole leaves such a box empty, lets nobody
 * answer it from the chat, and does not hold the form for it.
 */
const IF_HUMAN = String.raw`(?:if|when) you(?:'re|’re| are) (?:not (?:an? )?(?:ro)?bot|${PERSON})(?: (?:seeing|reading) this(?: field)?)?`;
/** What such a label may open with: the trap named for what it is ("Anti-spam: leave this field empty"). */
const TRAP_NAMED = String.raw`(?:(?:anti-?spam|honey-?pot|(?:spam|(?:ro)?bot) (?:check|filter|protection|trap|prevention))\s*(?::| [-–—])\s*)?`;
const KEPT_EMPTY_WORDS = new RegExp(
  String.raw`^${TRAP_NAMED}(?:please )?(?:${IF_HUMAN},? (?:please )?)?(?:` +
    [
      String.raw`(?:leave|keep) (?:(?:this|the|that|it)(?: (?:field|box|input|space|line|one))? )?(?:blank|empty|unchanged|unchecked|unticked)`,
      String.raw`(?:do not|don't|don’t|dont) (?:fill|write|type|enter|put)(?: anything)? (?:(?:in|into|out) )?(?:(?:this|the|that) (?:field|box|input)|(?:this|it) (?:in|out))`,
      String.raw`(?:do not|don't|don’t|dont) (?:check|tick) (?:this|the|that) box`,
      String.raw`(?:this|the) (?:field|box|input) (?:is for validation purposes and )?(?:should|must) be left (?:blank|empty|unchanged)`,
    ].join("|") +
    String.raw`)(?: ${IF_HUMAN}| unless you(?:'re|’re| are) (?:an? )?(?:ro)?bot)?${ENDS}`,
);

/** Whether the form asks everyone to leave this box empty. */
export function keptEmpty(field: { label: string }): boolean {
  return KEPT_EMPTY_WORDS.test(field.label.toLowerCase().replace(/\s+/g, " ").trim());
}

/** Why a box the form asks everyone to leave empty is left. */
export const KEPT_EMPTY = "nothing to do: the form asks everyone to leave this box empty, so Tukole leaves it empty and nothing is typed, ticked or picked in it";

/** Whether a field of the form is a check that a person is there, by its words or its name in the page. */
export function isPersonCheck(field: { label: string; name?: string }): boolean {
  if (keptEmpty(field)) return false;
  if (/captcha/i.test(field.name ?? "")) return true;
  const l = field.label.toLowerCase().replace(/\s+/g, " ").trim();
  if (ORDINARY.test(l)) return false;
  return PERSON_CHECK.test(l) || PERSON_CHECK_SHORT.test(l.replace(/[^\p{L}\p{N}' ’]+/gu, " ").replace(/\s+/g, " ").trim());
}

/** Why a check that a person is there is left. */
export const PERSON_CHECK_LEFT =
  "a check that a person is there; only you clear it, in Tukole's window (fill the form again with visible: true). Tukole never ticks, types or solves it";

/** Password or passcode boxes: never filled, never remembered, and never typed into from chat. */
const PASSWORD_LABEL = /\b(?:pass ?word|passcode|passphrase)\b/i;
export function isPasswordField(field: { label: string; kind?: string }): boolean {
  return field.kind === "password" || PASSWORD_LABEL.test(field.label);
}
export const PASSWORD_LEFT = "a password or passcode box; Tukole never types into one, so this one is yours in Tukole's window";

/** Signature, initials, or "type your full name to sign/attest/certify" (including BambooHR's "[FULL NAME] below"). */
const SIGNATURE_LABEL = new RegExp(
  [
    String.raw`\b(?:e-?|electronic |digital |applicant |candidate |your )?signature\b`,
    String.raw`\binitials\b|^(?:applicant |candidate |your )?initial(?:\s+here)?$`,
    String.raw`\bsign here\b|\bsign your (?:full |legal )?name\b`,
    String.raw`\b(?:type|enter|write|sign)(?:\s+in)?\s+(?:your\s+)?(?:\[?\s*(?:full|legal|full legal)\s+name\s*\]?|name)\b[^?]{0,60}\b(?:to\s+)?(?:sign|attest|certify|confirm|acknowledge|agree)\b`,
    String.raw`\b(?:sign|attest|certify)\b[^?]{0,50}\b(?:your\s+)?(?:full |legal )?name\b`,
    String.raw`\b(?:please\s+)?(?:type|enter|write)\s+(?:your\s+)?\[?\s*(?:full|legal|full legal)\s+name\s*\]?\s+below\b`,
  ].join("|"),
  "i",
);
export function isSignatureField(field: { label: string }): boolean {
  return SIGNATURE_LABEL.test(field.label.replace(/\s+/g, " ").trim());
}
export const SIGNATURE_LEFT = "a signature, initials or attestation box; signing is your own act, so Tukole leaves it for you";

/** Secondary / alternate / other contact boxes never copy primary email or phone. */
const SECONDARY_CONTACT = /\b(?:alternate|alternative|alt|secondary|second|2nd|other|additional|backup|another)\b/;
export const SECONDARY_CONTACT_LEFT = "asks for an alternate, secondary or other email or phone, not your primary one; left for you";
/** Referral questions never take employed_before or another company's remembered referral. */
const REFERRAL_ASK = /\b(?:referr(?:ed|al|er|ing)|who referred)\b/;
const NOT_EMPLOYED_BEFORE = /\b(?:referr\w*|referred|referral|relat(?:ed|ives?)|family|spouse|friend|acquaint\w*|contacted|introduced|recommended|know)\b/;
export const REFERRAL_LEFT = "a referral question; yours to answer";
const NON_PHONE = /\bmobile (apps?|applications?|engineer\w*|develop\w*|platforms?|devices?|features?|experience|teams?|products?|games?|web|first)\b|\bcell (biology|culture|line|therapy|types?)\b/;
/** Words that make a question about a name ask how to say it, not what it is. */
const PRONOUNCE = /\bpronunciation\b|\bpronounce\b|\bphonetic/;
/** "Start date month", "End date year", "Graduation year": one part of a school entry's dates. */
const EDUCATION_DATE = /^(start|from|end|to|graduation)(?: date)? (month|year)\b/;
/** A phone number's country-code list, or a box for its area code. */
const PHONE_CODE = /\b(phone|mobile) country\b|\b(country|calling|dial(l?ing)?|area) code\b/;

/**
 * The saved answers that may go into the first entry of an education or work list: the first school, its degree and
 * dates, and the latest employer and title, all read from the resume. Nothing else is ever put into an entry.
 */
export const ENTRY_ANSWER_KEYS: ReadonlySet<string> = new Set([
  "school", "degree", "current_company", "current_title",
  "education_start_month", "education_start_year", "education_end_month", "education_end_year",
]);
/** The keys whose answers are links to the user's own pages. */
const LINK_KEYS: ReadonlySet<string> = new Set(["linkedin", "github", "website"]);

/** Why a private question in a box that takes typing is left. */
export const PRIVATE_BOX = "a work-authorization or personal question in a box you type into; Tukole only ever picks your own saved answer from a list of choices, never types it, so this one is yours";

/**
 * Whether a question is about work authorization, citizenship, a visa, or a personal matter (gender,
 * pronouns, race, veteran or disability status, pay, age). The filler never types anything into a box
 * asking one of these; at most it picks the user's own saved answer from a list.
 */
export function isPrivateQuestion(label: string): boolean {
  const l = label.toLowerCase().replace(/\s+/g, " ");
  return PERSONAL.test(l) || SPONSORSHIP.test(l) || AUTHORIZED.test(l) || VISA.test(l);
}

/** Why a private question that has no saved answer of the user's is left. */
const PRIVATE_LEFT = "a work-authorization or personal question with no saved answer of yours for it; yours to answer";

/** What the filler knows about the job: whether it is in the United States (jobInUS). */
export interface JobFacts {
  inUS?: boolean;
}

export function planField(field: FormField, job: JobFacts = {}): FieldPlan {
  // A box the form asks everyone to leave empty stays empty.
  if (keptEmpty(field)) return { action: "leave", reason: KEPT_EMPTY };
  // A check that a person is there is the user's alone: never ticked, typed, remembered or asked of a model.
  if (isPersonCheck(field)) return { action: "leave", reason: PERSON_CHECK_LEFT };
  // Never type into a password or passcode box, whatever else its label says.
  if (isPasswordField(field)) return { action: "leave", reason: isPrivateAsk(field.label, field.options) ? PRIVATE_BOX : PASSWORD_LEFT };
  // Signing, initials, and name-to-sign / attest boxes are the user's own act: never filled or remembered.
  if (isSignatureField(field)) return { action: "leave", reason: SIGNATURE_LEFT };
  const plan = planByWords(field, job);
  // The user's own work-authorization, citizenship and personal answers are used only on a
  // plainly worded question with exactly one matching choice. A box that takes typing has no choices,
  // so such an answer never goes into one, whatever the question says.
  // (The words "work-authorization" and "personal question" in the reason are how the form browser knows
  // to keep such a field's value out of what it shows a model.)
  if (plan.action === "fill" && plan.sensitive === true) {
    return CHOICE_KINDS.has(field.kind) ? plan : { action: "leave", reason: PRIVATE_BOX };
  }
  // Any other question on a private matter ("Are you a U.S. permanent resident?", "Do you identify as transgender?",
  // or a list known by its choices: "Which best describes you?" offering "Caucasian", "Middle Eastern") is the
  // user's alone: never a standing or remembered answer, never typed or picked, and its value is kept from a model
  // like the others.
  if (isPrivateAsk(field.label, field.options)) {
    return plan.action === "leave" && /work-authorization|personal question/.test(plan.reason) ? { action: "leave", reason: plan.reason } : { action: "leave", reason: PRIVATE_LEFT };
  }
  return plan;
}

/** Why a work-authorization question about another place, or about no place on a job not known to be in the US, is left. */
const ELSEWHERE =
  "a work-authorization question that names a place other than the United States, or names no place on a job not known to be in the US; your saved answers are about the US, so this one is yours to answer";

function planByWords(field: FormField, job: JobFacts): FieldPlan {
  // A search box read by its placeholder ("Search institution") asks for what it searches.
  const label = field.label.toLowerCase().replace(/\s+/g, " ").trim().replace(/^search (for )?(?=\S)/, "");
  if (label === "") return { action: "leave", reason: "the field has no label" };
  if (field.kind === "file") {
    return { action: "leave", reason: "attach this file yourself; Tukole only attaches the resume made for the job" };
  }
  // The user's own answers to the two plainly worded eligibility questions and to
  // gender and veteran status. The wording has to be the plain form: a question
  // that mixes the two ("authorized without sponsorship?") flips the meaning of
  // yes, so anything else about eligibility is left for the person.
  // Two plainly worded questions about citizenship, answered only from the user's own saved words.
  if (/\b(become|became|are you|were you) (a |an )?(lawful |legal )?permanent resident (in|of) (any )?(other|another)\b/.test(label)) return { action: "fill", answerKey: "resident_elsewhere", sensitive: true };
  if (/\bcountry(\/region)?( or countries)? of citizenship\b|\bwhich country(\/region)? do you (have|hold) citizenship\b|\bcountry(\/region)? (do|where) you (have|hold) citizenship\b|^citizenship$|^country of citizenship$/.test(label) && !/\bother than\b|\bdual\b|\bsecond\b/.test(label)) {
    return { action: "fill", answerKey: "citizenship", sensitive: true };
  }
  // "In what countries are you legally authorized to work?": the user's own saved list, never guessed.
  if (/\b(which|what) countr(y|ies)\b.*\b(legally )?authori[sz]ed to work\b|\bcountr(y|ies) (are you|you are) (legally )?authori[sz]ed to work\b/.test(label)) return { action: "fill", answerKey: "authorized_countries", sensitive: true };
  const eligibility = SPONSORSHIP.test(label) || AUTHORIZED.test(label) || VISA.test(label);
  if (eligibility) {
    if (!TWISTED.test(label) && !OTHER_PLACE.test(label)) {
      const key =
        NEEDS_SPONSORSHIP.test(label) && (!AUTHORIZED.test(label) || /\bwill you (now|in the future|now or in the future|now, or in the future,?)[^.?]{0,40}\b(require|need)\b[^.?]{0,80}sponsor/.test(label))
          ? "requires_sponsorship"
          : AUTHORIZED_PLAIN.test(label) && !SPONSORSHIP.test(label) && !VISA.test(label)
            ? "authorized_to_work"
            : null;
      if (key) {
        // The saved answers are about the US: used only when the question names the US, or names no place and the job is in the US.
        const where = placeNamed(field.label);
        if (where === "other" || (where === "none" && job.inUS !== true)) return { action: "leave", reason: ELSEWHERE };
        return { action: "fill", answerKey: key, sensitive: true };
      }
    }
    return { action: "leave", reason: "a work-authorization question worded in a way Tukole will not guess at; yours to answer" };
  }
  if (/\bveteran\b/.test(label)) return { action: "fill", answerKey: "veteran", sensitive: true };
  // Asked before race, because forms often word it "Are you Hispanic/Latino?" next to a separate race question.
  if (/\bhispanic\b|\blatin[oax]\b/.test(label) && !/\brace\b/.test(label)) return { action: "fill", answerKey: "hispanic_latino", sensitive: true };
  if (/\brace\b|\bethnic/.test(label)) return { action: "fill", answerKey: "race", sensitive: true };
  // "Will you need an accommodation for a disability?" asks about the interview, not the user's status: left as a personal question.
  if (/\bdisab/.test(label) && !/accommodat/.test(label)) return { action: "fill", answerKey: "disability", sensitive: true };
  // Pronouns before gender: "What are your preferred gender pronouns?" asks for pronouns.
  if (/\bpronouns?\b/.test(label)) return { action: "fill", answerKey: "pronouns", sensitive: true };
  if (/\bgender\b/.test(label) && !/transgender/.test(label)) return { action: "fill", answerKey: "gender", sensitive: true };
  if (PERSONAL.test(label)) return { action: "leave", reason: "a personal question; yours to answer" };
/** Address/location fields that ATS forms (Workable) pre-populate via geo-IP: replaced on first fill cleanly. */
const GEO_PREFILL_KEYS: ReadonlySet<string> = new Set(["location", "home_address"]);

function ruleKeyFor(field: FormField, label: string): string | null {
  for (const [key, pattern] of RULES) {
    if (!pattern.test(label)) continue;
    // "Name Pronunciation" asks how to say the name, not for the name.
    if (/name/.test(key) && PRONOUNCE.test(label)) continue;
    // "Have you worked here before?" takes the standing Yes or No only from a list of choices. A box asking
    // a former employee to give their employee ID, or to say when or where, is not that question.
    // Referral and relationship questions ("Were you referred by a current employee?") never take employed_before.
    if (key === "employed_before" && (!CHOICE_KINDS.has(field.kind) || NOT_EMPLOYED_BEFORE.test(label) || /\b(provide|enter|list|give|share|specify|which|when|where)\b|\b(e?id|number)\b/.test(label))) continue;
    // Alternate, secondary or other email/phone boxes never copy the user's primary email or phone.
    if ((key === "email" || key === "phone") && SECONDARY_CONTACT.test(label)) continue;
    // A link goes into a box that asks for one: a short label ("GitHub", "LinkedIn Profile") or one that asks
    // for the address. A long question that names GitHub ("share your open-source work with links") is not one.
    if (LINK_KEYS.has(key) && label.length > 40 && !/\burl\b|\blink to\b|\blink (for|of)\b|\bprofile link\b|\b(web )?address of\b/.test(label)) continue;
    // "Location" inside a long question ("...work from a remote location, do you...") is not a request for the city.
    // "Location preference" asks where the person would work, not where they live.
    // A question about someone else (who referred you, your manager, a reference, an emergency contact) asks for
    // their name, phone or email, never the user's own.
    if (/\b(referr\w+|referred|references?|recruiter|manager|supervisor|emergency contact|their (full )?name|who (told|referred))\b/.test(label) && /name|email|phone|linkedin/.test(key)) continue;
    // "Have you contributed to a mobile app...?" (seen on an Ashby form) is not a request for a phone number: the phone
    // goes only into a short label or one that asks for a number.
    if (key === "phone" && (NON_PHONE.test(label) || (label.length > 40 && !/\b(phone|mobile|cell)( phone)? (number|no\b)|\bphone\b/.test(label)))) continue;
    if (key === "location" && /\bpreferences?\b|\bpreferred\b|\brelocat|\bopen to\b|\bwilling\b/.test(label)) continue;
    if (
      key === "location" &&
      label.length > 48 &&
      !/^(current )?(location|city)\b|where do you plan (on|to) work|(?:what|which) city\b[^?]{0,30}\b(?:reside|live|based|located)\b/.test(label)
    ) continue;
    return key;
  }
  return null;
}

  if (field.kind === "prefilled") {
    const key = ruleKeyFor(field, label);
    return key && GEO_PREFILL_KEYS.has(key)
      ? { action: "fill", answerKey: key }
      : { action: "leave", reason: "already has something typed in; left as it is" };
  }
  if (field.kind === "checkbox") return { action: "leave", reason: "a tick box; yours to decide" };
  // The month and year a school entry began or ended (Greenhouse's education block) come from the first school on the
  // user's resume, so only the first entry of a list the page marks as education takes them. Anywhere else the same
  // words ask about something else, and are left as before: never a remembered "start date".
  const schoolDate = EDUCATION_DATE.exec(label);
  if (schoolDate && field.section === "education" && field.entry === 0) {
    const when = /^(start|from)$/.test(schoolDate[1]!) ? "start" : "end";
    return { action: "fill", answerKey: `education_${when}_${schoolDate[2]}` };
  }
  // A phone number's own country-code list (Rippling's, already showing "+1 US") is part of the phone question: the
  // number never goes in it, and it is left as it is.
  // "Phone number (with country code)" is the phone box itself.
  if (PHONE_CODE.test(label) && !/\bnumber\b|\binclud\w*|\bwith\b/.test(label)) return { action: "leave", reason: "the phone number's country code; left as it is" };
  // "Name (Last, First)" wants the parts the other way round from the saved full name.
  if (/\bname\b/.test(label) && /\blast\b[^?]{0,15}\bfirst\b/.test(label)) return { action: "leave", reason: "asks for the name last part first; yours to write" };
  const key = ruleKeyFor(field, label);
  if (key) return { action: "fill", answerKey: key };
  if (SECONDARY_CONTACT.test(label) && (/\be-?mail\b/.test(label) || (/\b(phone|mobile|cell)\b/.test(label) && !NON_PHONE.test(label)))) {
    return { action: "leave", reason: SECONDARY_CONTACT_LEFT, ask: true };
  }
  if (REFERRAL_ASK.test(label)) return { action: "leave", reason: REFERRAL_LEFT };
  if (field.kind === "combobox") return { action: "leave", reason: "a search-and-pick box; choose it yourself", ask: true };
  // A question about this one company is drafted fresh each time. Only the user's own finished
  // answer to this exact question is ever typed in again.
  if (isOpenQuestion(field)) return { action: "leave", reason: "an open question; ask for a draft, then make it yours", own: true };
  return { action: "leave", reason: "answer it once and Tukole will remember", ask: true };
}

const OPEN_QUESTION = /\bwhy\b|what (interests|excites|draws|motivates)|describe (a|an|your)\b|tell us about|proud of|a project you|what have you (built|shipped|made)|something you (built|shipped|made)|what are you (most )?(proud|excited)|share (a|an|your)\b|walk us through/;

/**
 * Whether a field the filler left is an open question that an answer can
 * honestly be drafted for from the user's facts: motivation and experience.
 * Dates, addresses and anything about eligibility or pay are not.
 */
export function isOpenQuestion(field: { label: string; kind: string }): boolean {
  if (field.kind !== "textarea" && field.kind !== "text") return false;
  if (isPrivateQuestion(field.label)) return false;
  return OPEN_QUESTION.test(field.label.toLowerCase());
}

const norm = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Picks the choice that says the same as one of the user's own eligibility or
 * personal answers. Choices are worded many ways ("Yes, I am authorized",
 * "I am not a protected veteran"), so each kind of answer has its own rule,
 * and a choice is taken only when exactly one fits.
 */
/** Words a longer Yes or No choice may add besides the question's own: "Yes, I am ...", "No, I do not ...". */
const YES_FILLER: ReadonlySet<string> = new Set(["i", "m", "am", "will", "would", "do", "can", "be", "to", "the", "a", "an", "in", "so", "it", "this"]);
/** "U.S.", "US" and "USA" are the United States when a question or a choice says them. */
const usWords = (text: string): string => text.replace(/\b(?:u s(?: a)?|usa|us)\b/g, "united states");
const NO_FILLER: ReadonlySet<string> = new Set([...YES_FILLER, "not", "don", "t", "won"]);

export function chooseOwnOption(answerKey: string, options: readonly string[], answer: string, question = ""): string | null {
  const wanted = norm(answer);
  if (wanted === "") return null;
  const only = (fits: (option: string) => boolean): string | null => {
    const matching = options.filter((option) => fits(norm(option)));
    return matching.length === 1 ? matching[0]! : null;
  };
  const exact = only((option) => option === wanted);
  if (exact) return exact;
  if (answerKey === "authorized_countries") {
    // "United States" also reads "I am legally authorized to work in the US." Only the one choice that names
    // that country alone is taken: never one that adds another country or says "not".
    if (/^(united states|usa|us|u s|united states of america)$/.test(wanted)) return only((o) => /\b(us|u s|usa|united states)\b/.test(o) && !/\bnot\b|\bboth\b|canada|mexico|\bneither\b|\beither\b/.test(o));
    return null;
  }
  if (answerKey === "work_status") {
    // Some forms list kinds of work status instead of Yes and No. Only the one choice that names the same
    // status as the sentence the user chose is taken: the same sentence, or the only one naming that status.
    const kinds: [string, RegExp][] = [["stem opt", /\bstem opt\b/], ["cpt", /\bcpt\b|curricular practical training/], ["opt", /(?<!stem )\bopt\b/], ["green card", /green card|permanent resident/], ["citizen", /\bu s citizen\b|\bus citizen\b/], ["h 1b", /\bh 1b\b/]];
    const kind = kinds.find(([, test]) => test.test(wanted));
    return kind ? only((o) => kind[1].test(o)) : null;
  }
  if (answerKey === "veteran") {
    const isNo = /^(no|not a veteran|i am not a veteran|not a protected veteran)$/.test(wanted);
    // "I am a veteran, but not a protected veteran" says the user is a veteran: never taken for No.
    return isNo ? only((o) => (/\bnot a (protected )?veteran\b/.test(o) && !/\b(i am|i m|identify as) an? (protected )?veteran\b/.test(o)) || o === "no") : only((o) => o.startsWith(`${wanted} `));
  }
  if (answerKey === "gender") {
    const same: Record<string, RegExp> = { male: /^(male|man)$/, female: /^(female|woman)$/ };
    return same[wanted] ? only((o) => same[wanted]!.test(o)) : null;
  }
  if (answerKey === "hispanic_latino") {
    // "No" also reads "Not Hispanic or Latino" or "I am not Hispanic or Latino".
    if (wanted === "no" || wanted.startsWith("not ")) return only((o) => o === "no" || /\bnot (of )?hispanic\b|\bnot hispanic or latino\b/.test(o));
    if (wanted === "yes") return only((o) => o === "yes" || /^(i am )?hispanic( or latino)?$/.test(o));
    return null;
  }
  if (answerKey === "race") {
    // The first word that names the group has to be in exactly one choice: "black" fits "Black or African American".
    const key = wanted.split(" ")[0]!;
    return key.length >= 4 ? only((o) => new RegExp(`\\b${key}\\b`).test(o) && !/two or more|decline|prefer not/.test(o)) : null;
  }
  if (answerKey === "disability") {
    // "No answer" declines; it is not No.
    if (wanted === "no") return only((o) => /^no\b/.test(o) && !/prefer|wish|decline|\banswer\b|\bsay\b|disclose|\bresponse\b/.test(o));
    if (wanted === "yes") return only((o) => /^yes\b/.test(o));
    if (/prefer not|decline|do not wish|don t wish/.test(wanted)) return only((o) => /prefer not|decline|do not wish|don t wish|do not want/.test(o));
    return null;
  }
  if (answerKey === "pronouns") {
    const first = wanted.split(" ")[0]!;
    return only((o) => o.split(" ")[0] === first);
  }
  if (answerKey === "employed_before") {
    // "No" also reads "I have not previously been employed at ...".
    if (wanted === "no") return only((o) => o === "no" || /^no\b/.test(o) || /\b(have|has|am|was) (not|never)\b|\bnever\b/.test(o));
    if (wanted === "yes") return only((o) => o === "yes" || /^yes\b/.test(o));
    return null;
  }
  // Yes or no: "Yes" also fits "Yes, I am authorized to work", but never a choice whose further words claim a status the
  // user's Yes or No did not say ("Yes, I am a U.S. citizen or permanent resident", "No, I hold a green card").
  if (wanted === "yes" || wanted === "no") {
    // Every choice that starts with the word counts, a blocked one too, so a second Yes is never hidden. A longer one
    // is taken only when it is the only one and adds nothing but the question's own words.
    const starting = options.filter((o) => norm(o).startsWith(`${wanted} `));
    if (starting.length !== 1) return null;
    const asked = new Set(usWords(norm(question)).split(" "));
    const filler = wanted === "no" ? NO_FILLER : YES_FILLER;
    const rest = usWords(norm(starting[0]!).slice(wanted.length).trim()).split(" ");
    // A status word the question itself says ("sponsorship" when it asks about sponsorship) only repeats it; one the
    // question does not say is a claim the user's Yes or No never made.
    const added = rest.filter((word) => !asked.has(word));
    return rest.every((word) => asked.has(word) || filler.has(word)) && !CLAIMS_STATUS.test(` ${added.join(" ")}`) ? starting[0]! : null;
  }
  return null;
}

/** Words that make a longer Yes or No choice claim a citizenship, residence or visa status. */
const CLAIMS_STATUS = /citizen|residen|visa|green card|sponsor|immigra|naturali|asylum|refugee|work permit|\bh 1b\b|\bopt\b|\bcpt\b|\bead\b/;

/**
 * The wordings to look for in a search-and-pick box for one of the user's own
 * answers. Such a box shows no list until it is typed into, so the usual
 * wordings are tried one at a time; each must match a choice exactly.
 */
export function ownSearchTexts(answerKey: string, answer: string): string[] {
  const wanted = norm(answer);
  if (answerKey === "veteran" && /^(no|not a veteran|i am not a veteran|not a protected veteran)$/.test(wanted)) {
    return ["I am not a protected veteran", "I am not a veteran", "No"];
  }
  if (answerKey === "pronouns" && wanted.startsWith("he")) return ["He/him", "He/Him", "He/him/his", "He/Him/His", "he"];
  if (answerKey === "gender" && wanted === "male") return ["Male", "Man"];
  if (answerKey === "gender" && wanted === "female") return ["Female", "Woman"];
  if (answerKey === "hispanic_latino" && (wanted === "no" || wanted.startsWith("not "))) return ["No", "Not Hispanic or Latino", "I am not Hispanic or Latino"];
  if (answerKey === "hispanic_latino" && wanted === "yes") return ["Yes", "Hispanic or Latino"];
  if (answerKey === "race" && wanted.startsWith("black")) return ["Black or African American", "Black / African American", "Black", answer];
  if (answerKey === "disability" && wanted === "no") return ["No, I do not have a disability and have not had one in the past", "No, I don't have a disability", "No"];
  return [answer];
}

/** The id or name each job system gives its resume upload. */
const RESUME_INPUT = /^(_systemfield_resume|resume|resume-upload-input|resume_file|cv)$/i;
/** The test or data name a job system gives its resume upload (Rippling "input-resume", Workable "resume"). */
const RESUME_HINT = /(^|\s)(input-resume|resume)(\s|$)/i;

/** Text with its accents taken off, so "Résumé" reads as "Resume". */

/**
 * Which of a form's file fields takes the resume. A field the job system
 * names as its resume upload wins; otherwise a single field labelled resume
 * or CV. An "autofill from resume" helper or a cover-letter field never is.
 */
export function resumeField(fields: readonly FormField[]): FormField | null {
  const files = fields.filter((f) => f.kind === "file");
  const named = files.filter((f) => RESUME_INPUT.test(f.name ?? "") || RESUME_HINT.test(f.hint ?? ""));
  if (named.length === 1) return named[0]!;
  const labelled = files.filter((f) => /\b(resume|cv|curriculum)\b/i.test(withoutAccents(f.label)) && !/cover|autofill/i.test(f.label) && !/cover/i.test(f.name ?? ""));
  return labelled.length === 1 ? labelled[0]! : null;
}

/** The same question worded the same way gets the same key, whatever its case or punctuation. */
export function questionKey(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 200);
}

/**
 * Picks the option that matches a saved answer, for a select or radio group.
 * The match must be exact apart from case and punctuation; close is not enough.
 */
export function chooseOption(options: readonly string[], answer: string): string | null {
  const norm = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const wanted = norm(answer);
  if (wanted === "") return null;
  const exact = options.find((option) => norm(option) === wanted);
  if (exact) return exact;
  // "Other" also fits "Other (please specify)": the same words with a note in brackets after them. Anything
  // looser is not taken here ("Yes" is not "Yes, I am authorized"): a longer choice may say more than was meant.
  const bracketed = options.filter((option) => norm(option.replace(/\s*\([^)]*\)\s*$/, "")) === wanted && /\(/.test(option));
  return bracketed.length === 1 ? bracketed[0]! : null;
}

/**
 * Picks the one degree choice matching the user's saved degree on a select or radio list
 * ("Bachelor's" <-> "Bachelor's Degree", "Master's" <-> "Master's Degree", "Ph.D." <-> "Doctorate").
 * Never guesses when two choices match (e.g. BA vs BS) and never conflates distinct degrees.
 */
export function degreeChoice(options: readonly string[], answer: string): string | null {
  const exact = chooseOption(options, answer);
  if (exact) return exact;
  const base = (text: string): string =>
    norm(text.replace(/\s*\([^)]*\)\s*$/, ""))
      .replace(/\b(bachelor|master|associate)(?: s|s)\b/g, "$1")
      .replace(/\b(ph d|phd|doctoral)\b/g, "doctorate")
      .replace(/\b(degree|diploma)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const wanted = base(answer);
  if (wanted === "") return null;
  const hits = options.filter((option) => base(option) === wanted);
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * Whether a set of fields is a job application, and not some other form that happens to be
 * on the page: a newsletter box, a search bar, a cookie notice. An application asks who you
 * are in at least two ways (name, email, phone, a resume, LinkedIn), or asks for a resume.
 */
export function looksLikeApplication(fields: readonly FormField[]): boolean {
  const labels = fields.map((f) => withoutAccents(f.label).toLowerCase());
  const asks = [
    labels.some((l) => /\b(first|last|full|legal|preferred)?\s*name\b/.test(l) && !/company|business|user ?name/.test(l)),
    labels.some((l) => /\be-?mail\b/.test(l)),
    labels.some((l) => /\b(phone|mobile)\b/.test(l)),
    labels.some((l) => /\blinkedin\b/.test(l)),
    fields.some((f) => f.kind === "file") || labels.some((l) => /\b(resume|résumé|cv|curriculum)\b/.test(l)),
  ].filter(Boolean).length;
  return asks >= 2 || resumeField(fields) !== null;
}

/**
 * How strongly the words on a link or button say "this leads to the application form".
 * 0 means it does not. Words that send an application are never followed: those are only
 * ever pressed on the user's word.
 */
export function applyWords(text: string): number {
  const t = text.replace(/\s+/g, " ").trim().toLowerCase();
  if (t === "" || t.length > 45) return 0;
  // Another site's button, or one that does not open this form.
  if (/indeed|linkedin|whatsapp|xing|\bseek\b|\bgoogle\b|easy apply|apply (later|filters?|coupon|code)|\bapplied\b/.test(t)) return 0;
  // These open the form on boards that are not in English. "Send søknad" is that button, not the send of a filled form.
  if (/^send (?:en )?s[øo]knad!?$/.test(t)) return 4;
  if (/^(?:solliciteren|solliciteer|postuler|postulez)$/.test(t)) return 4;
  if (/^(?:bewerben|jetzt bewerben|auf diese stelle bewerben)$/.test(t)) return 4;
  if (/\b(submit|send)\b/.test(t)) return 0;
  if (/^apply (for|to) (this|the) (role|job|position|opening)\b/.test(t)) return 5;
  if (/^(apply now|apply here|apply today|apply for this|apply online|start (your |my )?application|begin application|apply manually|apply on company (web)?site)\b/.test(t)) return 4;
  if (/^apply\b/.test(t) && t.split(" ").length <= 4) return 3;
  if (/^(i'?m interested|continue to application|continue application|go to application)\b/.test(t)) return 2;
  // The tab that shows the form on pages that draw the posting and the form as two tabs (Kula, Recruitee).
  if (/^(application|application form|the application)$/.test(t)) return 2;
  return 0;
}

export const STATES: Record<string, string> = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "District of Columbia" };

/**
 * What to type into a search-and-pick box for a saved detail, most exact first. A city is
 * searched by its name, since such boxes list "Syracuse, New York, United States".
 */
export function searchTextsFor(answerKey: string, answer: string): string[] {
  const value = answer.trim();
  if (answerKey === "location") {
    const place = placeQuery(value);
    return [...new Set([place, place.split(",")[0]!.trim()])].filter(Boolean);
  }
  if (answerKey === "country") {
    const names = countryNames(value);
    const texts = names.map((n) => n.length <= 3 ? n.toUpperCase() : n.replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bOf\b/, "of"));
    if (names.includes("us")) texts.push("U.S.");
    return [...new Set([value, ...texts])].filter(Boolean);
  }
  if (answerKey === "degree") return [...new Set([value, value.replace(/'s degree$/i, "").trim(), value.replace(/ degree$/i, "").trim()])].filter(Boolean);
  // School lists word a campus their own way ("University of Texas - Austin"): the name before the campus brings them up.
  if (answerKey === "school") return [...new Set([value, value.split(/\s+(?:at|-|–|@)\s+|\s*,\s*|\s+@/)[0]!.trim()])].filter(Boolean);
  return [value];
}

/** A school's name with the ways of joining a campus to it (" at ", " - ", ", ", "@") and a leading "The" made alike. */
const schoolName = (text: string): string =>
  withoutAccents(text).toLowerCase().replace(/^the\s+/, "").replace(/\s*(?:\bat\b|@|–|-|,)\s*/g, " ").replace(/[^a-z0-9& ]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Which listed school is the user's: the one whose name says the same once " at ", " - ", ", " and a
 * leading "The" are treated alike ("University of Texas - Austin" for "University of Texas at Austin").
 * -1 unless exactly one does.
 */
export function schoolChoice(shown: readonly string[], answer: string): number {
  const wanted = schoolName(answer);
  if (wanted === "") return -1;
  const hits = shown.flatMap((text, i) => (schoolName(text) === wanted ? [i] : []));
  return hits.length === 1 ? hits[0]! : -1;
}

/** The dialling code for a country, for the countries a phone box is most often set to. Null when not known. */
export function diallingCode(country: string): string | null {
  const c = country.trim().toLowerCase().replace(/\./g, "");
  const codes: Record<string, string> = {
    "united states": "+1", "united states of america": "+1", usa: "+1", us: "+1", canada: "+1",
    "united kingdom": "+44", uk: "+44", "great britain": "+44", ireland: "+353", netherlands: "+31", germany: "+49", france: "+33", spain: "+34", portugal: "+351", italy: "+39",
    india: "+91", nigeria: "+234", kenya: "+254", uganda: "+256", ghana: "+233", "south africa": "+27", egypt: "+20", rwanda: "+250", tanzania: "+255",
    mexico: "+52", brazil: "+55", australia: "+61", singapore: "+65", israel: "+972", "united arab emirates": "+971",
  };
  return codes[c] ?? null;
}

/**
 * The dialling code for the user's own phone: from their saved country, or, when none is saved, from a
 * saved place that names a US state ("Austin, TX", "Austin, Texas, United States"). Null when neither says.
 */
export function ownDiallingCode(country: string, location = ""): string | null {
  const byCountry = country.trim() ? diallingCode(country) : null;
  if (byCountry || country.trim()) return byCountry;
  const parts = location.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1]!;
  if (diallingCode(last)) return diallingCode(last);
  const names = new Set(Object.values(STATES).map((s) => s.toLowerCase()));
  return STATES[last.toUpperCase()] || names.has(last.toLowerCase()) ? "+1" : null;
}

const PROVINCES: Record<string, string> = {
  AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick", NL: "Newfoundland and Labrador",
  NS: "Nova Scotia", NT: "Northwest Territories", NU: "Nunavut", ON: "Ontario", PE: "Prince Edward Island",
  QC: "Quebec", SK: "Saskatchewan", YT: "Yukon",
};

function regionName(text: string): string | undefined {
  const key = text.trim().toUpperCase();
  return STATES[key] ?? PROVINCES[key] ?? Object.values(STATES).find((name) => name.toUpperCase().replaceAll(" ", "") === key.replaceAll(" ", ""));
}

function placeQuery(text: string): string {
  return /^nyc$/i.test(text) ? "New York City" : regionName(text) ?? text;
}

/** A city must match as a whole, along with every region or country the user named. */
export function placeChoice(shown: readonly string[], answer: string): number {
  const parts = (text: string) => withoutAccents(text).toLowerCase().split(",").map((p) => p.trim().replace(/\s+/g, " ")).filter(Boolean);
  const [first, ...rest] = parts(placeQuery(answer.trim()));
  if (!first) return -1;
  const names = (part: string) => countryNames(regionName(part) ?? part);
  const wanted = rest.map(names);
  const choices = shown.map(parts);
  const hits = choices.flatMap(([name, ...regions], i) => {
    if (!name) return [];
    const city = name === first || (first === "new york" && name === "new york city" && rest.length > 0);
    const alias = !regions.length && regionName(name)?.toLowerCase() === first;
    if (!city && !alias) return [];
    const matches = wanted.every((variants) => regions.some((r) => names(r).some((n) => variants.includes(n))));
    return matches ? [i] : [];
  });
  if (hits.length !== 0) return hits.length === 1 ? hits[0]! : -1;
  // A state-only list can take the region in "Austin, TX". Never guess another city.
  const state = rest[0] && regionName(rest[0]);
  if (!state || !Object.values(STATES).includes(state) || rest.slice(1).some((p) => !countryNames(p).includes("us"))) return -1;
  const regions = choices.flatMap(([name, country, extra], i) =>
    name && regionName(name) === state && !extra && (!country || countryNames(country).includes("us")) ? [i] : []);
  return regions.length === 1 ? regions[0]! : -1;
}

const COUNTRY_NAMES = [
  ["united states", "us", "usa", "united states of america"],
  ["united kingdom", "uk", "great britain"],
  ["united arab emirates", "uae"],
  ["netherlands", "the netherlands"],
];

const countryName = (text: string): string => text.trim().toLowerCase().replace(/\./g, "").replace(/\s+/g, " ");

/** The ways a country is written on forms. Only the user's own country needs telling apart. */
export function countryNames(country: string): string[] {
  const c = countryName(country);
  return COUNTRY_NAMES.find((names) => names.includes(c)) ?? [c];
}

/** Require one whole country name, optionally with a dialling code. A prefix may name another territory. */
export function countryChoice(shown: readonly string[], answer: string): number {
  const names = countryNames(answer);
  if (names.includes("") || names.includes("other")) return -1;
  const hits = shown.flatMap((text, i) => {
    const name = countryName(text.replace(/\s*\(?\+\d[\d\s-]*\)?$/, ""));
    return names.includes(name) ? [i] : [];
  });
  return hits.length === 1 ? hits[0]! : -1;
}

/** One question whose choices are tick boxes: any number of them may be ticked. */
export interface TickList {
  question: string;
  required: boolean;
  boxes: { index: number; option: string }[];
}

/**
 * Finds the tick-box questions on a form. A box read as "Question: choice" belongs to that question; a long
 * run of boxes with short labels and no question of their own is one unnamed list.
 */
export function tickLists(fields: readonly FormField[]): TickList[] {
  const named = new Map<string, TickList>();
  const loose: FormField[] = [];
  for (const field of fields) {
    // A check that a person is there ("I'm not a robot") is never part of a list that may be ticked, nor is a box to leave empty.
    if (field.kind !== "checkbox" || field.label === "" || isPersonCheck(field) || keptEmpty(field)) continue;
    const cut = field.label.lastIndexOf(": ");
    if (cut >= 10) {
      const question = field.label.slice(0, cut);
      const list = named.get(question) ?? { question, required: false, boxes: [] };
      list.boxes.push({ index: field.index, option: field.label.slice(cut + 2) });
      list.required = list.required || field.required;
      named.set(question, list);
    } else if (field.label.length <= 22) {
      loose.push(field);
    }
  }
  const lists = [...named.values()].filter((list) => list.boxes.length >= 2);
  if (loose.length >= 8) lists.push({ question: `a list of ${loose.length} tick boxes`, required: loose.some((f) => f.required), boxes: loose.map((f) => ({ index: f.index, option: f.label })) });
  return lists;
}

/** Which boxes of a tick-box question an answer names: "NYC, open to relo to SF" names two. */
export function tickedBy(list: TickList, answer: string): number[] {
  const wanted = answer.split(/[,;\n]| and /i).map((part) => norm(part)).filter(Boolean);
  const hits: number[] = [];
  for (const want of wanted) {
    const exact = list.boxes.filter((b) => norm(b.option) === want);
    const close = exact.length > 0 ? exact : list.boxes.filter((b) => norm(b.option).includes(want) || want.includes(norm(b.option)));
    if (close.length === 1) hits.push(close[0]!.index);
  }
  return [...new Set(hits)];
}

/** Choices that only a work-authorization or personal question offers: a race, a gender, a veteran, disability or citizenship status. */
const PRIVATE_CHOICE =
  /\b(white|caucasian|asian|black|african american|native hawaiian|pacific islander|american indian|alaskan? native|indigenous|two or more races|multiracial|middle eastern|hispanic|latin[oaxe]|male|female|non-?binary|transgender|genderqueer|veteran|disabilit\w*|disabled|citizen\w*|green card|permanent resident)\b/i;

/**
 * Whether a question, or the choices it offers, is the user's own private matter: work authorization,
 * citizenship, a visa, or a personal question. A question worded so it names nothing ("Which of these describe
 * you") is known by its choices: one choice isPrivateQuestion names, or two that only such a question offers
 * ("White", "Asian").
 */
export function isPrivateAsk(question: string, choices: readonly string[] = []): boolean {
  return isPrivateQuestion(question) || choices.some((c) => isPrivateQuestion(c)) || choices.filter((c) => PRIVATE_CHOICE.test(c)).length >= 2;
}

/**
 * Whether one choice is itself a private answer ("Female", "Caucasian", "I am a protected veteran"), whatever
 * question it answers. A remembered answer that is one is never put into a form: a list whose question names
 * nothing, or a search box that shows no choices until it is typed into, cannot be told apart by its question.
 */
export function isPrivateChoice(choice: string): boolean {
  return isPrivateQuestion(choice) || PRIVATE_CHOICE.test(choice);
}

const plainText = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Which field of a form a question in the user's words means: the one whose label is the same, or failing that
 * the only one that contains it. -1 when none or more than one fits.
 */
export function fieldFor(labels: readonly string[], question: string): number {
  const wanted = plainText(question);
  if (wanted === "") return -1;
  const all = labels.map(plainText);
  const only = (test: (label: string) => boolean): number => {
    const hits = all.flatMap((label, i) => (label !== "" && test(label) ? [i] : []));
    return hits.length === 1 ? hits[0]! : -1;
  };
  const same = only((label) => label === wanted);
  return same >= 0 ? same : only((label) => label.includes(wanted));
}
