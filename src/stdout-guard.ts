import { Console } from "node:console";

/**
 * Standard output carries the MCP protocol and nothing else: one stray line there breaks the client's reading of
 * it. So everything the console would print to standard output (log, info, debug, dir, table and the rest) goes to
 * standard error instead, whether Tukole's own code or a library it loads prints it.
 *
 * main.ts imports this module before anything else, so it is in place before any other module runs.
 */
const toStderr = new Console({ stdout: process.stderr, stderr: process.stderr });
for (const [name, method] of Object.entries(toStderr)) {
  if (typeof method === "function") Object.assign(console, { [name]: method });
}
