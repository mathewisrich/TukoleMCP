import assert from "node:assert/strict";
import { test } from "node:test";
import { SCORE_MAX, scoreJob, scoreProfile } from "./score.ts";

const now = new Date("2026-12-11T12:00:00Z");
const daysAgo = (days: number): Date => new Date(now.getTime() - days * 86_400_000);
const part = (s: ReturnType<typeof scoreJob>, name: string) => s.parts.find((p) => p.name === name)!;

test("the parts add up to at most 100", () => {
  assert.equal(SCORE_MAX.role + SCORE_MAX.location + SCORE_MAX.freshness, 100);
  const best = scoreJob({ title: "Data Engineer", location: "Lisbon, Portugal", remote: false, postedAt: daysAgo(1) }, scoreProfile(["data engineer"], ["lisbon"]), now);
  assert.equal(best.score, 100);
});

test("a title that names the asked-for words ranks above one that does not", () => {
  const profile = scoreProfile(["machine learning", "ml"], []);
  const named = scoreJob({ title: "ML Engineer", location: "", remote: false, postedAt: null }, profile, now);
  const other = scoreJob({ title: "Backend Engineer", location: "", remote: false, postedAt: null }, profile, now);
  assert.ok(named.score > other.score);
  assert.equal(part(named, "role").reason, "the title names what you asked for");
  // "ml" inside another word is not a match.
  assert.equal(part(scoreJob({ title: "HTML Developer", location: "", remote: false, postedAt: null }, profile, now), "role").points, 15);
});

test("no place and no role asked for: no place or kind of job is preferred", () => {
  const profile = scoreProfile([], []);
  const a = scoreJob({ title: "Designer", location: "Austin, TX", remote: false, postedAt: daysAgo(2) }, profile, now);
  const b = scoreJob({ title: "Engineer", location: "Nairobi, Kenya", remote: true, postedAt: daysAgo(2) }, profile, now);
  assert.equal(a.score, b.score);
});

test("the asked-for place counts most, then remote work, then anywhere else", () => {
  const profile = scoreProfile([], ["berlin"]);
  const at = (location: string, remote: boolean): number => part(scoreJob({ title: "x", location, remote, postedAt: null }, profile, now), "location").points;
  assert.ok(at("Berlin, Germany", false) > at("Remote - EU", true));
  assert.ok(at("Remote - EU", true) > at("Paris, France", false));
});

test("newer postings score higher; an unknown date sits between new and old", () => {
  const profile = scoreProfile([], []);
  const fresh = (postedAt: Date | null): number => part(scoreJob({ title: "x", location: "", remote: false, postedAt }, profile, now), "freshness").points;
  assert.ok(fresh(daysAgo(0)) > fresh(daysAgo(10)));
  assert.ok(fresh(daysAgo(10)) > fresh(null));
  assert.ok(fresh(null) > fresh(daysAgo(90)));
  assert.equal(part(scoreJob({ title: "x", location: "", remote: false, postedAt: daysAgo(1) }, profile, now), "freshness").reason, "posted 1 day ago");
});
