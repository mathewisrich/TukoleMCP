/**
 * Whether Tukole was started as its Claude Desktop extension (the .mcpb bundle) rather than from an app's MCP
 * config. It matters for one thing: where the user sets the optional search keys. The extension's keys are its
 * settings in Claude (Settings > Extensions > Tukole); a config's keys are its env block.
 *
 * Either sign is enough:
 * - A key the user left empty in the extension's settings arrives as the extension's manifest wrote it,
 *   ${user_config.exa_api_key}, because Claude has nothing to put in its place.
 * - The program runs from Claude's own folder of extensions, "Claude Extensions", on a Mac under
 *   ~/Library/Application Support/Claude and on Windows under %APPDATA%\Claude.
 */

/** The settings of the extension's manifest that hold the optional keys (mcpb/manifest.json, server.mcp_config.env). */
const EXTENSION_SETTINGS = ["EXA_API_KEY", "TAVILY_API_KEY"];

/** Claude's folder of installed extensions, as a part of a path. */
const EXTENSIONS_FOLDER = /(^|[\\/])Claude Extensions[\\/]/i;

/** Whether this server was started as the Claude Desktop extension. `entry` is the program it runs (process.argv[1]). */
export function startedAsExtension(env: NodeJS.ProcessEnv, entry: string = process.argv[1] ?? ""): boolean {
  return EXTENSION_SETTINGS.some((key) => env[key]?.includes("${user_config.") === true) || EXTENSIONS_FOLDER.test(entry);
}
