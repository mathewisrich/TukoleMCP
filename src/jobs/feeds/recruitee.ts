import { htmlToText } from "../text.ts";
import { date, getJson, list, mentionsRemote, obj, place, str, yearlyPay, type Json } from "./http.ts";
import type { Board, FeedJob } from "./types.ts";

/**
 * Recruitee's public careers API: {slug}.recruitee.com/api/offers/ lists every
 * published job with its text and, when the company shows it, its pay.
 */

export function recruiteeJob(offer: Json, token: string): FeedJob {
  const location = str(offer["location"]) || place(str(offer["city"]), str(offer["state_name"]), str(offer["country"]));
  const title = str(offer["title"]);
  const { text, hadHiddenText } = htmlToText(`${str(offer["description"])}\n${str(offer["requirements"])}`);
  const salary = obj(offer["salary"]);
  return {
    externalId: str(offer["id"]),
    title,
    url: str(offer["careers_url"]) || `https://${token}.recruitee.com/o/${str(offer["slug"])}`,
    location,
    remote: offer["remote"] === true || mentionsRemote(location, title),
    department: str(offer["department"]) || null,
    postedAt: date(offer["published_at"]) ?? date(offer["created_at"]),
    description: text,
    hadHiddenText,
    pay: yearlyPay(salary["min"], salary["max"], salary["currency"], salary["period"]),
  };
}

export async function readRecruitee(token: string, signal: AbortSignal): Promise<Board | null> {
  // The token is the board's subdomain; nothing else may reach the address.
  if (!/^[a-z0-9-]+$/i.test(token)) return null;
  const { status, body } = await getJson(`https://${token}.recruitee.com/api/offers/`, signal);
  const offers = obj(body)["offers"];
  if (status !== 200 || !Array.isArray(offers)) return null;
  const published = list(offers).filter((o) => !o["status"] || o["status"] === "published");
  return {
    companyName: str(published[0]?.["company_name"]) || null,
    jobs: published.map((o) => recruiteeJob(o, token)).filter((j) => j.externalId !== ""),
  };
}
