import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { resolveHome } from "../store/home.ts";
import { folderProblem } from "./folder-problem.ts";
import { createServer, optionsFromEnv, withoutPlaceholders } from "./server.ts";
import { unavailable } from "./unavailable.ts";

/**
 * Tukole's MCP server over standard input and output, for Claude Desktop, Claude Code, Cursor or any other MCP
 * client. Standard output carries the protocol only; anything else goes to standard error.
 *
 * serveStdio serves a client that opens with the 2025 handshake (any revision up to 2025-11-25) and a client on the
 * 2026-07-28 revision alike. For each connection it makes one MCP server from the same Tukole: one
 * folder, one database and one browser.
 *
 * Nothing runs in the background: the app starts this process when it needs it and the process ends with the app.
 * The user's data stays in ~/Documents/Tukole (or TUKOLE_HOME).
 */
export async function runStdioServer(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const hint = terminalHint(process.stdin.isTTY === true);
  if (hint) process.stderr.write(`${hint}\n`);
  const tukole = await createServer(await optionsFromEnv(env)).catch((err: unknown) => {
    // A folder Tukole may not write to is something the user can fix: say so in the chat, not only in a log.
    const problem = folderProblem(err, resolveHome(withoutPlaceholders(env)));
    if (problem === null) throw err;
    process.stderr.write(`${problem}\n`);
    return unavailable(problem);
  });
  const connection = serveStdio(() => tukole.mcpServer());
  // The app closing its end of the pipe, or stopping the process, means it is done: Tukole's browser must not outlive it.
  const quit = (): void => void connection.close().finally(() => tukole.close()).finally(() => process.exit(0));
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, quit);
  process.stdin.once("end", quit);
}

/**
 * What to tell a person who started the server by hand in a terminal, where it would otherwise sit silent waiting
 * for an app. Apps start it through a pipe, never a terminal, so they never see this.
 */
export function terminalHint(stdinIsTerminal: boolean): string | null {
  if (!stdinIsTerminal) return null;
  return [
    "Tukole's server is running and waiting for an AI app such as Claude to talk to it. You do not need to keep this window open.",
    "To add Tukole to your apps, press Ctrl+C and run: npx -y tukole-mcp init",
  ].join("\n");
}
