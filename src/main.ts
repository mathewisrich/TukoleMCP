#!/usr/bin/env node
import "./stdout-guard.ts";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer, optionsFromEnv } from "./server/server.ts";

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
const tukole = await createServer(await optionsFromEnv(process.env));
const connection = serveStdio(() => tukole.mcpServer());
// The app closing its end of the pipe, or stopping the process, means it is done: Tukole's browser must not outlive it.
const quit = (): void => void connection.close().finally(() => tukole.close()).finally(() => process.exit(0));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, quit);
process.stdin.once("end", quit);
