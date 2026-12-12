#!/usr/bin/env node
import "./stdout-guard.ts";
import { readFileSync } from "node:fs";
import { nodeTooOld } from "./cli/node-version.ts";

/**
 * The tukole-mcp command. With no arguments, as every AI app starts it, it is Tukole's MCP server over standard
 * input and output (server/serve-stdio.ts). With a command, such as `init`, it is the installer a person runs
 * (cli/cli.ts).
 *
 * It checks the Node.js version before loading anything else, so an old Node gets one plain sentence instead of a
 * stack trace about a missing built-in module.
 */
const { engines } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { engines: { node: string } };
const tooOld = nodeTooOld(process.versions.node, engines.node);
if (tooOld) {
  process.stderr.write(`${tooOld}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length > 0) {
  const { runCli } = await import("./cli/cli.ts");
  process.exit(await runCli(args));
}
const { runStdioServer } = await import("./server/serve-stdio.ts");
await runStdioServer();
