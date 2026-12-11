#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, optionsFromEnv } from "./server/server.ts";

/**
 * Tukole's MCP server over standard input and output, for Claude Desktop, Claude Code, Cursor or any other MCP
 * client. Standard output carries the protocol only; anything else goes to standard error.
 *
 * Nothing runs in the background: the app starts this process when it needs it and the process ends with the app.
 * The user's data stays in ~/Documents/Tukole (or TUKOLE_HOME).
 */
const { server, close } = await createServer(await optionsFromEnv(process.env));
const transport = new StdioServerTransport();
// When the app closes the connection, Tukole's browser closes with it.
transport.onclose = () => void close();
const quit = (): void => void close().finally(() => process.exit(0));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, quit);
// The app closing its end of the pipe means it is done: Tukole's browser must not outlive it.
process.stdin.once("end", quit);
await server.connect(transport);
