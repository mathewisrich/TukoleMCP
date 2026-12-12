import { McpServer } from "@modelcontextprotocol/server";
import { registerPrompts } from "./prompts.ts";
import { INSTRUCTIONS, VERSION, type Tukole } from "./server.ts";
import { TOOLS } from "./tools.ts";

/**
 * Tukole when it cannot start for a reason the user can fix, such as a folder it may not write to. It lists the same
 * tools and prompts, and every tool answers with the reason and what to do. Without it the app would only show that
 * the server stopped, and the reason would sit in a log file a newcomer never opens.
 */
export function unavailable(reason: string): Pick<Tukole, "mcpServer" | "close"> {
  const mcpServer = (): McpServer => {
    const server = new McpServer({ name: "tukole", title: "Tukole", version: VERSION }, { instructions: INSTRUCTIONS });
    for (const { name, title, description, inputSchema, annotations } of TOOLS) {
      server.registerTool(name, { title, description, inputSchema, annotations }, async () => ({ isError: true, content: [{ type: "text", text: reason }] }));
    }
    registerPrompts(server);
    return server;
  };
  return { mcpServer, close: async () => undefined };
}
