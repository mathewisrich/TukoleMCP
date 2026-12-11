import { readFile } from "node:fs/promises";
import { z } from "zod";
import { escapeRegExp } from "../strings.ts";

const schema = z.object({
  rules: z.array(z.string().min(1)),
  phrases: z.array(z.string().min(1)),
  patterns: z.array(z.object({ name: z.string().min(1), pattern: z.string().min(1) })),
  // How a careful resume editor thinks: the method the chat model follows when it rewords resume lines.
  editor: z.array(z.string().min(1)).default([]),
  // How a first message to a stranger about a job is written.
  outreach: z.array(z.string().min(1)).default([]),
});


/**
 * How Tukole helps write for the user. The style is data (data/writing.json):
 * rules the model is given, and phrases and patterns that code looks for in
 * what the model wrote. A model told not to do something still does it now
 * and then, so the check after the fact is what makes the rule hold.
 */
export class WritingStyle {
  private readonly rules: readonly string[];
  private readonly phrases: readonly { phrase: string; test: RegExp }[];
  private readonly patterns: readonly { name: string; test: RegExp }[];
  private readonly editor: readonly string[];
  private readonly outreach: readonly string[];

  private constructor(data: z.infer<typeof schema>) {
    this.rules = data.rules;
    this.editor = data.editor;
    this.outreach = data.outreach;
    this.phrases = data.phrases.map((phrase) => ({ phrase, test: new RegExp(`(?<![a-z])${escapeRegExp(phrase.toLowerCase())}(?![a-z])`, "i") }));
    this.patterns = data.patterns.map((p) => ({ name: p.name, test: new RegExp(p.pattern, "imu") }));
  }

  static async load(file: string): Promise<WritingStyle> {
    return new WritingStyle(schema.parse(JSON.parse(await readFile(file, "utf8"))));
  }

  static from(data: z.input<typeof schema>): WritingStyle {
    return new WritingStyle(schema.parse(data));
  }

  get size(): number {
    return this.rules.length + this.phrases.length + this.patterns.length;
  }

  /** The resume editor's method, as a block to add to a model's instructions. Empty when none is set. */
  editorGuide(): string {
    if (this.editor.length === 0) return "";
    return ["HOW A CAREFUL RESUME EDITOR THINKS. Follow this method whenever you make, judge or change a resume:", ...this.editor.map((rule, i) => `${i + 1}. ${rule}`)].join("\n");
  }

  /** The outreach method, one rule per line. Empty when none is set. */
  outreachGuide(): string[] {
    return [...this.outreach];
  }

  /** The style, as a block to add to a model's instructions. */
  guide(): string {
    return [
      "HOW TO WRITE. The text must read as written by the person, not by an AI. These are hard rules, and code checks the result:",
      ...this.rules.map((rule) => `- ${rule}`),
      `- Never use these words or phrases: ${this.phrases.map((p) => p.phrase).join(", ")}.`,
    ].join("\n");
  }

  /**
   * What in a piece of writing gives it away as machine-written. Something
   * already in `allowed` (the person's own words, such as their original
   * resume bullet) is not held against the text.
   */
  tells(text: string, allowed = ""): string[] {
    const found: string[] = [];
    for (const { phrase, test } of this.phrases) if (test.test(text) && !test.test(allowed)) found.push(`the phrase "${phrase}"`);
    for (const { name, test } of this.patterns) if (test.test(text) && !test.test(allowed)) found.push(name);
    return found;
  }
}
