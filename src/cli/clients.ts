import path from "node:path";

/**
 * The AI apps `tukole-mcp init` can set up, where each keeps its list of MCP servers on macOS, Windows and Linux,
 * and how to tell it is installed. Every path is one the app's own documentation gives:
 *
 * - Claude Desktop: claude_desktop_config.json in the app's settings folder. On Windows the Microsoft Store
 *   (MSIX) build reads its own copy under %LOCALAPPDATA%\Packages, so that one wins when it is there.
 * - Claude Code: ~/.claude.json (in CLAUDE_CONFIG_DIR when that is set). When the `claude` command is installed,
 *   init uses `claude mcp add-json` instead of editing the file, since a running Claude Code also writes it.
 * - Cursor: ~/.cursor/mcp.json.
 * - VS Code: the Copilot user file ~/.copilot/mcp-config.json (COPILOT_HOME), which VS Code's docs name for new
 *   setups. GitHub Copilot CLI reads the same file.
 * - Codex, which the ChatGPT desktop app shares: ~/.codex/config.toml (CODEX_HOME).
 * - Windsurf: ~/.codeium/windsurf/mcp_config.json. Devin Desktop, its successor: ~/.config/devin/mcp_config.json,
 *   or %APPDATA%\devin on Windows.
 * - LM Studio: mcp.json in its home folder, which ~/.lmstudio-home-pointer names when the app has moved it.
 * - Gemini CLI: ~/.gemini/settings.json.
 * - Antigravity: ~/.gemini/config/mcp_config.json (shared by Antigravity App, IDE and CLI).
 */

export const CLIENT_IDS = ["claude-desktop", "claude-code", "cursor", "vscode", "codex", "windsurf", "devin", "lmstudio", "gemini-cli", "antigravity"] as const;
export type ClientId = (typeof CLIENT_IDS)[number];

/** Other names people use for an app, accepted by --client. */
export const CLIENT_ALIASES: Readonly<Record<string, ClientId>> = { chatgpt: "codex", copilot: "vscode", "vs-code": "vscode", gemini: "gemini-cli", agy: "antigravity" };

/** Where the apps' files are looked for: the real computer, or a made-up one in tests. */
export interface Place {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  exists: (file: string) => boolean;
  /** A file's text, or null when it is not there. */
  read: (file: string) => string | null;
}

export interface Client {
  id: ClientId;
  label: string;
  /** Folders or files that are there when the app is installed. */
  signs: string[];
  /** The file that lists the app's MCP servers. */
  file: string;
  format: "json" | "toml";
  /** Fields this app wants on a server beside command and args. */
  extra: Readonly<Record<string, unknown>>;
  /** For Claude Code: its own command, which edits its settings file safely while it runs. */
  program?: "claude";
  /** How to make the app load Tukole, as a sentence's end: "Quit X completely and open it again". */
  reload: string;
}

/** Each app's files on this computer, in the order init lists them. */
export function clientsFor(place: Place): Client[] {
  const { platform, home, env } = place;
  // Paths are built the way the computer they are for writes them, so a Windows path is right even in a test on a Mac.
  const p = platform === "win32" ? path.win32 : path.posix;
  const join = (...parts: string[]): string => p.join(...parts);
  const roaming =
    platform === "win32"
      ? (env["APPDATA"] ?? join(home, "AppData", "Roaming"))
      : platform === "darwin"
        ? join(home, "Library", "Application Support")
        : (env["XDG_CONFIG_HOME"] ?? join(home, ".config"));
  const local = env["LOCALAPPDATA"] ?? join(home, "AppData", "Local");
  /** The first folder that is there, or the first one named. */
  const first = (candidates: string[]): string => candidates.find((c) => place.exists(c)) ?? candidates[0]!;
  const quit = (label: string): string => `Quit ${label} completely and open it again`;

  const claudeStore = join(local, "Packages", "Claude_pzs8sxrjxfjjc", "LocalCache", "Roaming", "Claude");
  const claudeDesktop = platform === "win32" && place.exists(claudeStore) ? claudeStore : join(roaming, "Claude");
  const claudeCode = env["CLAUDE_CONFIG_DIR"] ?? home;
  const copilot = env["COPILOT_HOME"] ?? join(home, ".copilot");
  const codex = env["CODEX_HOME"] ?? join(home, ".codex");
  const windsurf = join(home, ".codeium", "windsurf");
  const devin = platform === "win32" ? join(roaming, "devin") : join(platform === "linux" ? roaming : join(home, ".config"), "devin");
  const pointer = join(home, ".lmstudio-home-pointer");
  const lmstudio = place.read(pointer)?.trim() || first([join(home, ".lmstudio"), join(home, ".cache", "lm-studio")]);

  return [
    { id: "claude-desktop", label: "Claude Desktop", signs: [claudeDesktop], file: join(claudeDesktop, "claude_desktop_config.json"), format: "json", extra: {}, reload: quit("Claude") },
    {
      id: "claude-code",
      label: "Claude Code",
      signs: env["CLAUDE_CONFIG_DIR"] ? [claudeCode] : [join(home, ".claude"), join(home, ".claude.json")],
      file: join(claudeCode, ".claude.json"),
      format: "json",
      extra: { type: "stdio" },
      program: "claude",
      reload: "Start a new Claude Code session",
    },
    { id: "cursor", label: "Cursor", signs: [join(home, ".cursor")], file: join(home, ".cursor", "mcp.json"), format: "json", extra: {}, reload: quit("Cursor") },
    {
      id: "vscode",
      label: "VS Code",
      signs: [join(roaming, "Code"), join(roaming, "Code - Insiders"), join(home, ".vscode"), copilot],
      file: join(copilot, "mcp-config.json"),
      format: "json",
      extra: { type: "stdio", tools: ["*"] },
      reload: quit("VS Code"),
    },
    { id: "codex", label: "Codex and the ChatGPT app", signs: [codex], file: join(codex, "config.toml"), format: "toml", extra: {}, reload: "Start a new Codex session, or quit the ChatGPT app completely and open it again" },
    { id: "windsurf", label: "Windsurf", signs: [windsurf], file: join(windsurf, "mcp_config.json"), format: "json", extra: {}, reload: quit("Windsurf") },
    { id: "devin", label: "Devin Desktop", signs: [devin], file: join(devin, "mcp_config.json"), format: "json", extra: {}, reload: quit("Devin Desktop") },
    { id: "lmstudio", label: "LM Studio", signs: [lmstudio, pointer], file: join(lmstudio, "mcp.json"), format: "json", extra: {}, reload: quit("LM Studio") },
    {
      id: "gemini-cli",
      label: "Gemini CLI",
      signs: [join(home, ".gemini", "settings.json"), join(home, ".gemini", "oauth_creds.json"), join(home, ".gemini", "google_accounts.json")],
      file: join(home, ".gemini", "settings.json"),
      format: "json",
      extra: {},
      reload: "Start a new Gemini CLI session",
    },
    {
      id: "antigravity",
      label: "Antigravity",
      signs: [join(home, ".gemini", "config"), join(home, ".gemini", "antigravity-cli"), join(home, ".gemini", "antigravity")],
      file: join(home, ".gemini", "config", "mcp_config.json"),
      format: "json",
      extra: {},
      reload: "Start a new Antigravity session, or quit Antigravity completely and open it again",
    },
  ];
}

/** Whether the app looks installed on this computer. */
export const installed = (client: Client, place: Place): boolean => client.signs.some((sign) => place.exists(sign));

/** The command an app runs to start Tukole. On Windows npx is a script, which apps start through cmd. */
export function launchCommand(platform: NodeJS.Platform, packageSpec: string): { command: string; args: string[] } {
  return platform === "win32" ? { command: "cmd", args: ["/c", "npx", "-y", packageSpec] } : { command: "npx", args: ["-y", packageSpec] };
}

/** Tukole's entry in an app's JSON server list. */
export function jsonEntry(client: Client, platform: NodeJS.Platform, packageSpec: string): Record<string, unknown> {
  const { type, ...rest } = client.extra;
  // "type" reads best first, as the apps' own docs write it.
  return { ...(type === undefined ? {} : { type }), ...launchCommand(platform, packageSpec), ...rest };
}

/**
 * Codex's time limits, longer than its defaults: the first start downloads the package, and filling a form can take
 * a couple of minutes. Set only where the user has not set their own.
 */
export const CODEX_LIMITS: Readonly<Record<string, number>> = { startup_timeout_sec: 60, tool_timeout_sec: 180 };
