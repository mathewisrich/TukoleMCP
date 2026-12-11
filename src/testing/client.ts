import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { Tukole } from "../server/server.ts";

/** The protocol revision of the current MCP spec, which the in-memory client speaks. */
export const MODERN_REVISION = "2026-07-28";

/**
 * A client connected in memory to Tukole's MCP server, served the way main.ts serves it over stdio and speaking the
 * 2026-07-28 revision. Closing the client ends the connection; the Tukole stays open until its own close.
 *
 * It lists the tools first, as an app does, so it checks every structured result against its tool's output schema
 * and throws on one that does not match.
 */
export async function connectClient(tukole: Pick<Tukole, "mcpServer">, name = "test"): Promise<Client> {
  // Both ends of the pair come from one package: each package's in-memory transport keeps its own state.
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  serveStdio(() => tukole.mcpServer(), { transport: serverSide });
  const client = new Client({ name, version: "1" }, { versionNegotiation: { mode: { pin: MODERN_REVISION } } });
  await client.connect(clientSide);
  await client.listTools();
  return client;
}
