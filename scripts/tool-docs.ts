import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Tool } from "@modelcontextprotocol/client";
import { createServer, optionsFromEnv } from "../src/server/server.ts";
import { connectClient } from "../src/testing/client.ts";

/**
 * Writes the Tools section of README.md from the server itself, so the README lists exactly the tools a client
 * gets. It starts the server in memory with an empty temporary folder, lists its tools the way a client does, and
 * replaces the text between the two tools markers in the README. Nothing goes over the network.
 *
 * With --check it writes nothing and fails when the README is out of date. CI runs it that way.
 *
 *   npm run docs            rewrite the Tools section
 *   npm run docs:check      fail if it is out of date
 */

/** The README's tool groups, in order. Every tool the server has must be in exactly one group. */
const GROUPS: readonly (readonly [string, readonly string[]])[] = [
  ["Setup and your facts", ["setup", "import_profile", "approve_profile_import", "get_profile_facts"]],
  ["Jobs", ["find_jobs", "get_job", "ask_about_job", "save_job"]],
  ["Resume", ["tailor_resume", "check_resume", "render_resume_pdf", "approve_resume"]],
  ["Applications", ["fill_application", "change_form_answer", "submit_application"]],
  ["People", ["find_people", "draft_outreach"]],
  ["Tracking", ["list_applications", "record_application", "mark_not_sent"]],
];

const START = "<!-- tools:start -->";
const END = "<!-- tools:end -->";
const README = fileURLToPath(new URL("../README.md", import.meta.url));

/** A tool's input schema. Inputs are flat: each parameter is a string, number, boolean, enum or list of those. */
interface Schema {
  type?: string;
  enum?: unknown[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  description?: string;
}

/** The tools as a client sees them, from a server started in memory on an empty temporary folder. */
async function listTools(): Promise<Tool[]> {
  const dir = await mkdtemp(path.join(tmpdir(), "tukole-docs-"));
  const tukole = await createServer(await optionsFromEnv({ TUKOLE_HOME: path.join(dir, "Tukole"), TUKOLE_NO_BROWSER_DOWNLOAD: "1" }));
  try {
    const client = await connectClient(tukole, "tukole-docs");
    try {
      return (await client.listTools()).tools;
    } finally {
      await client.close();
    }
  } finally {
    await tukole.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** A parameter's type in plain words: "string", "list of strings", "one of `email`, `linkedin note`". */
function typeName(schema: Schema): string {
  if (schema.enum) return `one of ${schema.enum.map((v) => `\`${String(v)}\``).join(", ")}`;
  if (schema.type === "array") return schema.items?.type ? `list of ${schema.items.type}s` : "list";
  return schema.type ?? "any";
}

/** One bullet per parameter. */
function parameterLines(schema: Schema): string[] {
  return Object.entries(schema.properties ?? {}).map(([name, field]) => {
    const required = schema.required?.includes(name) ? "required" : "optional";
    return `- \`${name}\` (${typeName(field)}, ${required})${field.description ? `: ${field.description}` : ""}`;
  });
}

const yesNo = (value: boolean | undefined): string => (value ? "yes" : "no");

function readOnly(tool: Tool): string {
  if (tool.annotations?.readOnlyHint) return "yes";
  return tool.annotations?.destructiveHint ? "no, destructive" : "no";
}

function renderTools(tools: Tool[]): string {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const grouped = GROUPS.flatMap(([, names]) => names);
  const missing = tools.map((t) => t.name).filter((name) => !grouped.includes(name));
  const unknown = grouped.filter((name) => !byName.has(name));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      [missing.length > 0 ? `Add these tools to GROUPS in scripts/tool-docs.ts: ${missing.join(", ")}.` : "", unknown.length > 0 ? `GROUPS names tools the server does not have: ${unknown.join(", ")}.` : ""]
        .filter(Boolean)
        .join(" "),
    );
  }

  const out: string[] = [
    START,
    "<!-- Written by `npm run docs` from the server's own tool list. Edit the tools in src/server/tools/, not here. -->",
    "",
    `Tukole has ${tools.length} tools. Read-only tools change nothing in your folder, except that a posting read for the first time is kept with its job so it is not fetched again. ` +
      "The other tools change your folder only as their description says: `find_jobs` and `get_job` add the jobs they find, so each keeps its id, and change nothing else. " +
      `Destructive tools send or overwrite something, and most clients ask you before they run them. "Uses the web" means the tool reads job boards, web pages or forms, or downloads Tukole's browser the first time it is needed. ` +
      `The tools that answer with data (${tools.filter((t) => t.outputSchema).map((t) => `\`${t.name}\``).join(", ")}) also send that answer as fields a client can read, not only as text.`,
  ];
  for (const [group, names] of GROUPS) {
    out.push("", `### ${group}`, "", "| Tool | What it does | Read-only | Uses the web |", "|---|---|---|---|");
    for (const name of names) {
      const tool = byName.get(name)!;
      out.push(`| \`${name}\` | ${tool.title ?? tool.annotations?.title ?? ""} | ${readOnly(tool)} | ${yesNo(tool.annotations?.openWorldHint)} |`);
    }
    for (const name of names) {
      const tool = byName.get(name)!;
      const parameters = parameterLines(tool.inputSchema as Schema);
      out.push(
        "",
        "<details>",
        `<summary><code>${name}</code></summary>`,
        "",
        tool.description ?? "",
        "",
        ...(parameters.length > 0 ? ["Parameters:", "", ...parameters] : ["No parameters."]),
        "",
        "</details>",
      );
    }
  }
  out.push("", END);
  return out.join("\n");
}

const readme = await readFile(README, "utf8");
const start = readme.indexOf(START);
const end = readme.indexOf(END);
if (start === -1 || end === -1 || end < start) {
  console.error(`README.md needs the markers ${START} and ${END} around the Tools section.`);
  process.exit(1);
}
const updated = readme.slice(0, start) + renderTools(await listTools()) + readme.slice(end + END.length);

if (process.argv.includes("--check")) {
  if (updated !== readme) {
    console.error("The Tools section of README.md is out of date. Run `npm run docs` and commit the result.");
    process.exit(1);
  }
  console.log("README.md lists the server's tools as they are.");
} else if (updated !== readme) {
  await writeFile(README, updated);
  console.log("README.md: Tools section rewritten.");
} else {
  console.log("README.md: Tools section already up to date.");
}
