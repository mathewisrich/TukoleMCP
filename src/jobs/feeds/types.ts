/** One job as every feed reader returns it. */
export interface FeedJob {
  externalId: string;
  title: string;
  url: string;
  location: string;
  remote: boolean;
  department: string | null;
  postedAt: Date | null;
  /** Plain text. Null when the feed needs a second request for it (Greenhouse). */
  description: string | null;
  hadHiddenText: boolean;
  pay: { min: number; max: number; currency: string } | null;
}

export interface Board {
  /** The company name as the feed states it, when it does. */
  companyName: string | null;
  jobs: FeedJob[];
}

/** The text of one job, for the systems that list jobs without it. */
export interface JobText {
  description: string;
  hadHiddenText: boolean;
  department: string | null;
  postedAt?: Date | null;
}
