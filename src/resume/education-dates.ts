/**
 * The month and year a school entry began and ended, for the education block some application forms ask for
 * (Greenhouse's start and end month and year).
 */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "Aug 2018", "August, 2018", "09/2018" or a bare "2018". */
const DATE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+((?:19|20)\d{2})\b|\b(0?[1-9]|1[0-2])\s*[/.-]\s*((?:19|20)\d{2})\b|\b((?:19|20)\d{2})\b/gi;

export interface SchoolDates {
  startMonth?: string;
  startYear?: string;
  endMonth?: string;
  endYear?: string;
}

/**
 * Reads a school entry's dates as the resume writes them ("Aug 2018 – May 2022", "09/2018 - 05/2022",
 * "2018 – 2022", "Aug 2023 – Present", "Expected May 2027"). A single date is when the degree was given or is
 * expected, unless the words say it began then. Whatever the dates do not state is left out: a year alone gives
 * no month.
 */
export function educationDates(dates: string): SchoolDates {
  const found = [...dates.matchAll(DATE)].map((m) => {
    const named = m[1] ? MONTHS.findIndex((name) => name.toLowerCase().startsWith(m[1]!.toLowerCase())) : -1;
    const month = named >= 0 ? MONTHS[named] : m[3] ? MONTHS[Number(m[3]) - 1] : undefined;
    return { month, year: m[2] ?? m[4] ?? m[5]! };
  });
  const part = (date: { month: string | undefined; year: string } | undefined, start: boolean): SchoolDates => {
    if (!date) return {};
    const out: SchoolDates = start ? { startYear: date.year } : { endYear: date.year };
    if (date.month) out[start ? "startMonth" : "endMonth"] = date.month;
    return out;
  };
  if (found.length >= 2) return { ...part(found[0], true), ...part(found[1], false) };
  // "2018–22" is a range written short: which year ends it cannot be read safely, so neither is taken.
  if (/\d/.test(dates.replace(DATE, " "))) return {};
  const began = /\b(present|current|now|today|ongoing|since|from|started|starting)\b/i.test(dates);
  return part(found[0], began);
}
