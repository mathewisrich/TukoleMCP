import { escapeRegExp } from "../strings.ts";

/**
 * The job score: plain arithmetic out of 100, measured against what the user asked for. Every point is explained
 * by a part with a reason, so the user can see why a job ranks where it does. It is a first sort, not a judgement
 * of fit, and it holds no taste of its own: only the words and the place the user asked for count, and how
 * recently the job was posted.
 */

/** The most points each part of the score can give. */
export const SCORE_MAX = { role: 50, location: 30, freshness: 20 } as const;

export interface ScorePart {
  name: keyof typeof SCORE_MAX;
  points: number;
  max: number;
  reason: string;
}

export interface Scorable {
  title: string;
  location: string;
  remote: boolean;
  postedAt: Date | null;
}

/** What the user asked for, as patterns ready to score many jobs. */
export interface ScoreProfile {
  /** Any of the asked-for words in a title. Null when none were asked for. */
  role: RegExp | null;
  /** Any of the asked-for place's names in a location. Null when no place was asked for. */
  place: RegExp | null;
}

/** [posted within this many days, points]. Smallest first. */
const FRESHNESS: readonly (readonly [days: number, points: number])[] = [
  [3, 20],
  [7, 16],
  [14, 12],
  [30, 8],
];
const FRESHNESS_OLD = 4;
const FRESHNESS_UNKNOWN = 6;

/** Matches any of the words or phrases as whole words, ignoring case. Null for an empty list. */
function anyOf(words: readonly string[]): RegExp | null {
  const parts = [...new Set(words.map((w) => w.trim().toLowerCase()).filter(Boolean))].map((w) => escapeRegExp(w));
  return parts.length === 0 ? null : new RegExp(`(?<![a-z0-9])(?:${parts.join("|")})(?![a-z0-9])`, "i");
}

export function scoreProfile(titles: readonly string[], places: readonly string[]): ScoreProfile {
  return { role: anyOf(titles), place: anyOf(places) };
}

type Hit = [points: number, reason: string];

export function scoreJob(job: Scorable, profile: ScoreProfile, now = new Date()): { score: number; parts: ScorePart[] } {
  const role: Hit =
    profile.role === null ? [25, "no role asked for"]
    : profile.role.test(job.title) ? [50, "the title names what you asked for"]
    : [15, "the title does not name what you asked for"];

  let location: Hit;
  if (profile.place === null) location = [15, "no place asked for"];
  else if (profile.place.test(job.location)) location = [30, job.remote ? "remote, in a place you asked for" : "in a place you asked for"];
  else if (job.remote) location = [20, "remote"];
  else location = [5, job.location ? "outside the place you asked for" : "location not stated"];

  let freshness: Hit = [FRESHNESS_UNKNOWN, "posting date unknown"];
  if (job.postedAt) {
    const days = Math.max(0, Math.floor((now.getTime() - job.postedAt.getTime()) / 86_400_000));
    const points = FRESHNESS.find(([limit]) => days <= limit)?.[1] ?? FRESHNESS_OLD;
    freshness = [points, days === 0 ? "posted today" : `posted ${days} day${days === 1 ? "" : "s"} ago`];
  }

  const part = (name: keyof typeof SCORE_MAX, hit: Hit): ScorePart => ({
    name,
    points: Math.max(0, Math.min(hit[0], SCORE_MAX[name])),
    max: SCORE_MAX[name],
    reason: hit[1],
  });
  const parts = [part("role", role), part("location", location), part("freshness", freshness)];
  return { score: parts.reduce((sum, p) => sum + p.points, 0), parts };
}
