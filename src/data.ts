import path from "node:path";
import { fileURLToPath } from "node:url";

/** The package's own folder: one level above this file, whether it runs from src/ or from the built dist/. */
const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Data Tukole ships and reads, never writes. Each is plain JSON so it can change without a code change. */
export const DATA = {
  /** Company job boards Tukole knows, one board per line with its last known state. */
  boardsDir: path.join(ROOT, "data", "boards"),
  /** Companies with their own web address, tags and boards. */
  companiesFile: path.join(ROOT, "data", "companies.json"),
  /** The words read as skills, each with the ways it is written. */
  skillsFile: path.join(ROOT, "data", "skills.json"),
  /** How resume lines and first messages are written and checked. */
  writingFile: path.join(ROOT, "data", "writing.json"),
};
