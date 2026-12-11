import { readFile } from "node:fs/promises";
import { escapeRegExp } from "../strings.ts";

/**
 * The skills vocabulary: the words Tukole recognises as skills, each with
 * the ways it is written. It is data (data/skills.json), not code, so it
 * can grow without touching the code.
 */

interface SkillPattern {
  name: string;
  area: string;
  pattern: RegExp;
}

export interface SkillHit {
  name: string;
  area: string;
}

function wholeWords(words: string[]): RegExp {
  const parts = words
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  // Not inside a longer word, and not followed by more of a word ("go" must not match "google").
  return new RegExp(`(?<![a-z0-9+#])(?:${parts.join("|")})(?![a-z0-9+#])`, "i");
}

export class Vocabulary {
  private skills: SkillPattern[];
  /** Everyday words that name a skill in the user's own facts but mean nothing in a job posting ("pay", "product", "lead"). */
  private readonly loose: RegExp | null;

  constructor(data: Record<string, Record<string, string[]>>, looseInPostings: readonly string[] = []) {
    this.loose = looseInPostings.length > 0 ? new RegExp(`(?<![\\w-])(${looseInPostings.map(escapeRegExp).join("|")})(?![\\w-])`, "gi") : null;
    this.skills = Object.entries(data).flatMap(([area, entries]) =>
      Object.entries(entries).map(([name, aliases]) => ({ name, area, pattern: wholeWords([name, ...aliases]) })),
    );
  }

  static async load(file: string): Promise<Vocabulary> {
    const seed = JSON.parse(await readFile(file, "utf8")) as { skills: Record<string, Record<string, string[]>>; looseInPostings?: string[] };
    return new Vocabulary(seed.skills, seed.looseInPostings ?? []);
  }

  /** Adds skills picked up from the user's own files. A name already known is left as it is. */
  add(names: readonly string[], area = "From your files"): void {
    const known = new Set(this.skills.map((s) => s.name.toLowerCase()));
    for (const name of names) {
      if (known.has(name.toLowerCase())) continue;
      known.add(name.toLowerCase());
      this.skills.push({ name, area, pattern: wholeWords([name]) });
    }
  }

  /** Whether a word is already a skill, by its name or one of the ways it is written. */
  knows(name: string): boolean {
    return this.skills.some((s) => s.name.toLowerCase() === name.toLowerCase() || s.pattern.test(name));
  }

  /** Takes a skill out again, when the user says it is not one. */
  remove(name: string): void {
    this.skills = this.skills.filter((s) => s.name.toLowerCase() !== name.toLowerCase() || s.area !== "From your files");
  }

  get size(): number {
    return this.skills.length;
  }

  /** The skills named in a text, in vocabulary order. */
  extract(text: string): SkillHit[] {
    return this.skills.filter((skill) => skill.pattern.test(text)).map(({ name, area }) => ({ name, area }));
  }

  /**
   * The skills a job posting asks for. The everyday words are taken out first, so "pay range" is not
   * counted as payments work and "our product" is not counted as product sense.
   */
  extractFromPosting(text: string): SkillHit[] {
    return this.extract(this.loose ? text.replace(this.loose, " ") : text);
  }

  names(text: string): string[] {
    return this.extract(text).map((hit) => hit.name);
  }
}
