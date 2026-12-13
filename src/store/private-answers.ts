import { randomUUID } from "node:crypto";
import { lstat, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { PROTECTED_ANSWER_KEYS } from "../safety/privacy.ts";
import { formAnswerKey, formAnswersLines, parseFacts } from "./facts.ts";

/** Only local picks go here. Never replace an existing answer or treat form text as Markdown. */
export async function savePrivateAnswers(file: string, picks: ReadonlyMap<string, string>) {
  if (!(await lstat(file)).isFile() || !picks.size) throw new Error("No private answers saved");
  const original = await readFile(file, "utf8");
  const before = parseFacts(original);
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const lines = original.split(/(?<=\n)/);
  const pending = new Map(picks);
  for (const [key, value] of picks) {
    if (!PROTECTED_ANSWER_KEYS.has(key) || before.answers.has(key) || !value.trim() || value.length > 500 ||
        /[<>\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)) throw new Error("Cannot add this private answer");
  }
  // Use blank lines in the starter file, including labels the user has edited.
  for (const { line, heading } of formAnswersLines(original)) {
    const blank = lines[line - 1]!;
    const label = /^[-*•] +([^:]+):\s*$/.exec(blank)?.[1];
    if (heading || !label) continue;
    const key = formAnswerKey(label);
    if (!key || !pending.has(key)) continue;
    lines[line - 1] = blank.replace(/:(?=\s*$)/, () => ": " + pending.get(key));
    pending.delete(key);
  }
  if (pending.size) {
    const extra = Array.from(pending, ([key, value]) => `- ${key}: ${value}`);
    lines.push(["", "", "## Private: form answers", ...extra, ""].join(newline));
  }
  const next = lines.join("");
  const saved = parseFacts(next);
  for (const [key, value] of picks) {
    if (!saved.privateAnswers.has(key) || saved.answers.get(key)?.value !== value) throw new Error("Cannot read back this private answer");
  }
  const temp = file + "." + randomUUID();
  await writeFile(temp, next, { flag: "wx", mode: 0o600 });
  try {
    if ((await readFile(file, "utf8")) !== original) throw new Error("The facts file changed");
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
  return saved;
}
