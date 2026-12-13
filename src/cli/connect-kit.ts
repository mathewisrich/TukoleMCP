import { START_PROMPT } from "../server/prompts.ts";
import { AGENT_SETUP_LINE, FIRST_MESSAGE, REPOSITORY, STARTER_PROMPT } from "./starter.ts";

/**
 * Every way to connect Tukole to an AI app, built from one place: the links a website's "Connect Tukole" menu
 * uses (website/connect.json and the example page website/connect.html), and the Claude Code plugin's files
 * (plugin/.claude-plugin/plugin.json, plugin/README.md and .claude-plugin/marketplace.json). scripts/connect-kit.ts writes them, and a test checks the files in the repository still match,
 * so a new version or a reworded prompt reaches all of them at once.
 *
 * Nothing here signs anyone up or asks for a key: every link either downloads Tukole, opens an app's own "add
 * this server" screen, or opens an app with a message typed in and not yet sent.
 *
 * In steps and notes, a command or a name to type exactly is written in backticks, as in Markdown. A page shows it as
 * code that never breaks across lines, so a phone cannot split "-y" from the rest of a command.
 */

const PACKAGE = "tukole-mcp";
const SERVER = "tukole";
const REPO_URL = `https://github.com/${REPOSITORY}`;
const DOCS_URL = `${REPO_URL}#readme`;

export const SHORT_DESCRIPTION = "Find jobs, tailor your resume and fill in applications with your AI app, on your own computer. No account, no sign-up.";

export const LONG_DESCRIPTION =
  "Tukole is a free job search helper that works inside Claude and other AI apps. Tell it what job you want and where, " +
  "and it reads open jobs straight from companies' own job pages. It can tailor your resume using only facts you gave it, " +
  "and fill in application forms for you to check. Nothing is sent until you say so. Everything stays in a folder on your " +
  "computer, and there is no account to make.";

/**
 * The longest link each app is known to take whole. A link over its limit may be cut short and lose the end of the
 * prompt, so the test holds every link under the limit for its kind.
 */
export const LINK_LIMITS = {
  /** claude-cli://open?q= : the prompt may be up to 5,000 characters (code.claude.com/docs/en/deep-links). */
  claudeCode: 5_000,
  /** claude://claude.ai/new?q= : the Claude app cuts a prompt at about 14,000 characters (support.claude.com, "Open Claude Desktop with a link"). */
  claudeApp: 14_000,
  /** Cursor's links may be up to 10,000 characters in all (Cursor's deeplinks reference). */
  cursor: 10_000,
  /** Links with no documented limit: under 2,000 characters, which browsers and Windows pass on whole. */
  other: 2_000,
} as const;

/** How Tukole starts: the package at this exact version, so people know which code runs on their computer. */
export const npxConfig = (version: string): { command: string; args: string[] } => ({ command: "npx", args: ["-y", `${PACKAGE}@${version}`] });

/** The Claude app extension (built by scripts/bundle-mcpb.ts) on the GitHub release for this version. */
export const extensionUrl = (version: string): string => `${REPO_URL}/releases/download/v${version}/Tukole-${version}.mcpb`;

/** Text made safe for any part of a link, with the apostrophe and brackets encoded too (RFC 3986). */
const encode = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The hosts Tukole reaches, for the plugin's "network" field, in the form Claude Code's sandbox.network.allowedDomains
 * takes. The field only informs: it allows and blocks nothing. A job link the user brings or an application form
 * can be on any company's own site too, which no list can name.
 */
export const NETWORK_HOSTS: readonly string[] = [
  // npx downloads Tukole from npm; Tukole's browser comes from Playwright's download servers.
  "registry.npmjs.org", "cdn.playwright.dev", "playwright.download.prss.microsoft.com",
  // Job listing feeds, and web search when the user has set an Exa or Tavily key.
  "remotive.com", "remoteok.com", "himalayas.app", "www.arbeitnow.com", "api.exa.ai", "api.tavily.com",
  // The job systems' public boards, job pages and forms.
  "*.greenhouse.io", "*.lever.co", "*.ashbyhq.com", "apply.workable.com", "*.bamboohr.com", "*.breezy.hr", "*.pinpointhq.com", "*.gem.com",
  "*.myworkdayjobs.com", "*.smartrecruiters.com", "*.recruitee.com", "*.jobs.personio.de", "*.jobs.personio.com", "*.teamtailor.com",
  "*.rippling.com", "careers.kula.ai", "app.jazz.co", "*.applytojob.com", "jobs.jobvite.com", "*.icims.com", "*.oraclecloud.com",
  "*.successfactors.com", "*.successfactors.eu", "*.sapsf.com", "*.sapsf.eu", "*.ultipro.com", "*.ukg.net", "*.eightfold.ai",
  "recruiting.paylocity.com", "workforcenow.adp.com", "*.phenompeople.com", "*.avature.net",
];

/** Every link, for one version of Tukole. */
export function links(version: string) {
  const prompt = encode(STARTER_PROMPT);
  const first = encode(FIRST_MESSAGE);
  const config = npxConfig(version);
  // Cursor and LM Studio take the server's config as base64 JSON; VS Code takes it as JSON.
  const base64 = encodeURIComponent(Buffer.from(JSON.stringify(config)).toString("base64"));
  const vscodeConfig = { type: "stdio", ...config };
  return {
    /** The Claude app, a new chat with the starter prompt typed in. */
    claudeApp: `claude://claude.ai/new?q=${prompt}`,
    /** The same once Tukole is added, with the first message typed in. */
    claudeAppStart: `claude://claude.ai/new?q=${first}`,
    /** Claude in a browser, the same. Tukole cannot run there, so the prompt's SETUP.md link explains what to get. */
    claudeWeb: `https://claude.ai/new?q=${prompt}`,
    claudeExtension: extensionUrl(version),
    /** Claude Code in a terminal, with the starter prompt typed in. */
    claudeCode: `claude-cli://open?q=${prompt}`,
    /** Claude Code in VS Code: its own "install plugin" screen, then a new chat with the starter prompt. */
    claudeVscodePlugin: `vscode://anthropic.claude-code/install-plugin?plugin=${SERVER}&marketplace=${encodeURIComponent(REPOSITORY)}`,
    /** Claude in VS Code once the plugin is added, with the first message typed in. */
    claudeVscodeStart: `vscode://anthropic.claude-code/open?prompt=${first}`,
    cursorInstall: `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER}&config=${base64}`,
    /** Cursor once Tukole is added, with the first message typed in. */
    cursorStart: `https://cursor.com/link/prompt?text=${first}`,
    vscodeInstall: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: SERVER, ...vscodeConfig }))}`,
    lmstudioInstall: `lmstudio://add_mcp?name=${SERVER}&config=${base64}`,
    /** Goose's and Kiro's own install pages, which open the app (the same links as the README's buttons). */
    gooseInstall: `https://goose-docs.ai/extension?cmd=${config.command}&${config.args.map((a) => `arg=${encodeURIComponent(a)}`).join("&")}&id=${SERVER}&name=Tukole&description=Tukole`,
    kiroInstall: `https://kiro.dev/launch/mcp/add?name=${SERVER}&config=${encodeURIComponent(JSON.stringify(config))}`,
    chatgpt: `https://chatgpt.com/?q=${prompt}`,
  };
}

export type Action = "download" | "deeplink" | "copy-prompt" | "instructions";

/** One thing a person can do: a link to open or download, text to copy, or steps to follow. */
export interface Choice {
  action: Action;
  /** For download and deeplink: the link, and the words on its button. */
  link?: string;
  button?: string;
  /** For copy-prompt: the words to paste. */
  text?: string;
  /** For instructions: the steps, one plain sentence each. */
  steps?: string[];
  /** One or two plain sentences shown beside it. */
  note: string;
}

export interface Client extends Choice {
  id: string;
  label: string;
  /** An icon name for the site to map to its own picture. */
  icon: string;
  /** What to do when the main choice does nothing, as when the app is not installed. */
  fallback: Choice;
  /** Once Tukole is added: open the app with the first message, "Start Tukole", typed in. */
  start?: { label: string; link: string };
}

export interface ConnectKit {
  name: string;
  version: string;
  short_description: string;
  long_description: string;
  starter_prompt: string;
  /** The line any AI agent can follow to set Tukole up. */
  setup_for_agents: { label: string; text: string; note: string };
  /** The website's "Back to Claude" button: the Claude app with the starter prompt, or Claude in a browser. */
  back_to_claude: { label: string; link: string; fallback: string; note: string };
  clients: Client[];
}

const copyStarter = (app: string): Choice => ({
  action: "copy-prompt",
  text: STARTER_PROMPT,
  note: `Nothing opened? If you have ${app}, copy this message and paste it into its chat. It will help you add Tukole and ask before each step.`,
});

/** Everything the website's Connect menu needs, as written to website/connect.json. */
export function connectKit(version: string): ConnectKit {
  const link = links(version);
  const { command, args } = npxConfig(version);
  const init = (client: string): string => `Open a terminal and run: \`npx -y ${PACKAGE} init --client ${client}\``;
  const begin = `start a new chat and type "${FIRST_MESSAGE}"`;
  return {
    name: "Tukole",
    version,
    short_description: SHORT_DESCRIPTION,
    long_description: LONG_DESCRIPTION,
    starter_prompt: STARTER_PROMPT,
    setup_for_agents: {
      label: "Setup for agents",
      text: AGENT_SETUP_LINE,
      note: "Paste this into any AI agent that can run commands on your computer, and it will set Tukole up for you.",
    },
    back_to_claude: {
      label: "Back to Claude",
      link: link.claudeApp,
      fallback: link.claudeWeb,
      note: "Opens a new chat with a first message typed in for you. Read it, then press Enter.",
    },
    clients: [
      {
        id: "claude",
        label: "Claude app",
        icon: "claude",
        action: "download",
        link: link.claudeExtension,
        button: "Download Tukole for Claude",
        note: `For the Claude app on Mac or Windows, with nothing else to install. Open the downloaded file and click Install, then ${begin}.`,
        fallback: {
          action: "instructions",
          steps: [
            "Get the Claude app for Mac or Windows at https://claude.ai/download and sign in as usual.",
            "In Claude, open Settings, then Extensions.",
            "Drag the downloaded Tukole file into that window, or click Advanced settings, then Install Extension, and choose the file.",
            `Click Install, then ${begin}.`,
          ],
          note: "Use these steps if opening the file did nothing.",
        },
        start: { label: "Back to Claude", link: link.claudeAppStart },
      },
      {
        id: "claude-code",
        label: "Claude Code",
        icon: "claude-code",
        action: "deeplink",
        link: link.claudeCode,
        button: "Open Claude Code",
        note: "Opens Claude Code with a first message typed in. Press Enter, and it adds Tukole for you, asking before each step.",
        fallback: copyStarter("Claude Code"),
      },
      {
        id: "claude-vscode",
        label: "Claude in VS Code",
        icon: "claude-code",
        action: "deeplink",
        link: link.claudeVscodePlugin,
        button: "Add to VS Code",
        note: "Opens Claude in VS Code and asks you to add the Tukole plugin. Click Install.",
        fallback: copyStarter("Claude in VS Code"),
        start: { label: "Open Claude in VS Code", link: link.claudeVscodeStart },
      },
      {
        id: "cursor",
        label: "Cursor",
        icon: "cursor",
        action: "deeplink",
        link: link.cursorInstall,
        button: "Add to Cursor",
        note: "Opens Cursor and asks you to add Tukole. Click Install.",
        fallback: copyStarter("Cursor"),
        start: { label: "Open Cursor", link: link.cursorStart },
      },
      {
        id: "vscode",
        label: "VS Code with Copilot",
        icon: "vscode",
        action: "deeplink",
        link: link.vscodeInstall,
        button: "Add to VS Code",
        note: "Opens VS Code and asks you to add Tukole. Click Install.",
        fallback: copyStarter("VS Code"),
      },
      {
        id: "chatgpt",
        label: "ChatGPT app",
        icon: "chatgpt",
        action: "instructions",
        steps: [
          "Tukole needs a free program called Node.js. Get the LTS version at https://nodejs.org and install it like any app.",
          "In the ChatGPT app for Mac or Windows, open Settings, then MCP servers, then Add server.",
          `Type the name \`${SERVER}\`, choose STDIO, set the command to \`${command}\` and the arguments to \`${args.join(" ")}\`.`,
          "Click Save, then Restart.",
        ],
        note: "ChatGPT in a web browser cannot run Tukole, because Tukole runs on your own computer. In the app, Tukole's tools may show up only in Codex for now.",
        fallback: {
          action: "deeplink",
          link: link.chatgpt,
          button: "Ask ChatGPT for help",
          note: "Not sure? This opens ChatGPT with a message that asks it to walk you through these steps.",
        },
      },
      {
        id: "codex",
        label: "Codex",
        icon: "codex",
        action: "copy-prompt",
        text: STARTER_PROMPT,
        note: "Copy this message and paste it into Codex. It will add Tukole for you and ask before each step.",
        fallback: { action: "instructions", steps: [init("codex"), "Then start a new Codex session."], note: "Or add it yourself." },
      },
      {
        id: "windsurf",
        label: "Windsurf or Devin",
        icon: "windsurf",
        action: "copy-prompt",
        text: STARTER_PROMPT,
        note: "Copy this message and paste it into the chat. It will add Tukole for you and ask before each step.",
        fallback: {
          action: "instructions",
          steps: [init("windsurf"), "For Devin Desktop, use `--client devin` instead.", "Then quit the app completely and open it again."],
          note: "Or add it yourself.",
        },
      },
      {
        id: "lmstudio",
        label: "LM Studio",
        icon: "lmstudio",
        action: "deeplink",
        link: link.lmstudioInstall,
        button: "Add to LM Studio",
        note: "Opens LM Studio and asks you to add Tukole. Click Install. Tukole works best with a model that is good at using tools.",
        fallback: { action: "instructions", steps: [init("lmstudio"), "Then quit LM Studio completely and open it again."], note: "Nothing opened? Add it this way." },
      },
      {
        id: "goose",
        label: "Goose",
        icon: "goose",
        action: "deeplink",
        link: link.gooseInstall,
        button: "Add to Goose",
        note: "Opens Goose and asks you to add Tukole. Say yes.",
        fallback: {
          action: "instructions",
          steps: [
            "Tukole needs a free program called Node.js. Get the LTS version at https://nodejs.org and install it like any app.",
            `Open Goose's settings file (\`~/.config/goose/config.yaml\` on Mac and Linux, \`%APPDATA%\\Block\\goose\\config\\config.yaml\` on Windows) and, under \`extensions:\`, add \`${SERVER}: { name: ${SERVER}, type: stdio, cmd: ${command}, args: ${JSON.stringify(args)}, enabled: true, timeout: 300 }\``,
            "Then quit Goose completely and open it again.",
          ],
          note: "Nothing opened? Add it this way.",
        },
      },
      {
        id: "kiro",
        label: "Kiro",
        icon: "kiro",
        action: "deeplink",
        link: link.kiroInstall,
        button: "Add to Kiro",
        note: "Opens Kiro and asks you to add Tukole. Click Install.",
        fallback: {
          action: "instructions",
          steps: [
            "Tukole needs a free program called Node.js. Get the LTS version at https://nodejs.org and install it like any app.",
            `Open \`~/.kiro/settings/mcp.json\` and, inside \`mcpServers\`, add \`${JSON.stringify(SERVER)}: ${JSON.stringify({ command, args })}\``,
            "Then quit Kiro completely and open it again.",
          ],
          note: "Nothing opened? Add it this way.",
        },
      },
    ],
  };
}

/** The Claude Code plugin's manifest: Tukole's server, its /tukole:start command, and the skill in skills/. */
export function pluginManifest(version: string) {
  return {
    name: SERVER,
    displayName: "Tukole",
    version,
    description: SHORT_DESCRIPTION,
    author: { name: "mathewisrich", url: "https://github.com/mathewisrich" },
    homepage: DOCS_URL,
    repository: REPO_URL,
    license: "MIT",
    keywords: ["jobs", "job-search", "resume", "applications", "mcp"],
    icon: "./assets/icon-512.png",
    documentationUrl: DOCS_URL,
    supportUrl: `${REPO_URL}/issues`,
    privacyPolicyUrl: `${REPO_URL}/blob/main/PRIVACY.md`,
    // The same walk-through as the server's start prompt, so plugin users get it as /tukole:start too.
    commands: { [START_PROMPT.name]: { description: START_PROMPT.description, content: START_PROMPT.text } },
    mcpServers: { [SERVER]: npxConfig(version) },
    network: { hosts: NETWORK_HOSTS },
  };
}

/** The README inside the self-contained plugin/ folder submitted to Claude's plugin directory. */
export function pluginReadme(version: string): string {
  return `# Tukole

${LONG_DESCRIPTION}

## Install

In Claude Code, install from the marketplace:

\`\`\`text
/plugin install tukole --marketplace ${REPOSITORY}
\`\`\`

Then run \`/tukole:start\` to verify \`${PACKAGE}@${version}\`, check Tukole's browser setup, and find your first five jobs. Requires Node.js \`>=22.13.0\` (runs \`npx -y ${PACKAGE}@${version}\` locally over stdio).

## Privacy Policy

Everything Tukole keeps stays in one folder on your computer (\`~/Documents/Tukole\`, or \`TUKOLE_HOME\`) only as long as you keep it, until you delete the folder. Tukole runs no server, requires no account, and sends no telemetry or crash reports.

See the full [Privacy Policy](${REPO_URL}/blob/main/PRIVACY.md) and the [README privacy details](${REPO_URL}#privacy-policy).

## License

[MIT](LICENSE)
`;
}

/** The marketplace that lists the plugin, from this same repository: /plugin install tukole --marketplace mathewisrich/TukoleMCP. */
export function marketplace() {
  return {
    name: SERVER,
    description: "Tukole, a job search that runs on your own computer.",
    owner: { name: "mathewisrich", url: "https://github.com/mathewisrich" },
    plugins: [{ name: SERVER, source: "./plugin", description: SHORT_DESCRIPTION, category: "productivity" }],
  };
}

const escape = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Words for the page: escaped, with each `command` in backticks shown as code. */
const words = (text: string): string => escape(text).replace(/`([^`]+)`/g, "<code>$1</code>");

/** One choice as HTML: a link, a box to copy from, or steps. */
function choiceHtml(choice: Choice, indent: string): string {
  const note = `${indent}<p class="note">${words(choice.note)}</p>`;
  switch (choice.action) {
    case "download":
      return `${indent}<a class="button" href="${escape(choice.link!)}">${escape(choice.button!)}</a>\n${note}`;
    case "deeplink":
      return `${indent}<a class="button" href="${escape(choice.link!)}" data-app-link>${escape(choice.button!)}</a>\n${note}`;
    case "copy-prompt":
      return `${note}\n${indent}<textarea readonly rows="5" aria-label="Message to copy">${escape(choice.text!)}</textarea>\n${indent}<button type="button" class="copy" hidden>Copy</button>`;
    case "instructions":
      return `${note}\n${indent}<ol>\n${choice.steps!.map((step) => `${indent}  <li>${words(step)}</li>`).join("\n")}\n${indent}</ol>`;
  }
}

/**
 * The example Connect menu, website/connect.html: plain HTML and CSS that works with scripts turned off. A short
 * script in the page adds Copy buttons and opens an app's fallback by itself when its link did nothing. It loads
 * nothing from anywhere else and tracks nothing.
 */
export function connectPage(kit: ConnectKit): string {
  const items = kit.clients
    .map((client) => {
      const i = "          ";
      return [
        `        <li class="client" data-client="${client.id}">`,
        `          <h3><span class="icon icon-${client.icon}" aria-hidden="true"></span>${escape(client.label)}</h3>`,
        choiceHtml(client, i),
        `          <details class="fallback">`,
        `            <summary>${client.fallback.action === "deeplink" ? "Need help?" : "Didn't work?"}</summary>`,
        choiceHtml(client.fallback, `${i}  `),
        `          </details>`,
        ...(client.start ? [`          <p class="then">Added? <a href="${escape(client.start.link)}">${escape(client.start.label)}</a>, then send &quot;${escape(FIRST_MESSAGE)}&quot;, which is typed in for you.</p>`] : []),
        `        </li>`,
      ].join("\n");
    })
    .join("\n");
  return `<!doctype html>
<!-- Written by scripts/connect-kit.ts from src/cli/connect-kit.ts. Change those, then run: npm run kit -->
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Connect Tukole</title>
    <meta name="description" content="${escape(kit.short_description)}">
    <link rel="stylesheet" href="connect.css">
  </head>
  <body>
    <main>
      <h1>Tukole</h1>
      <p>${escape(kit.long_description)}</p>

      <details class="connect">
        <summary>Connect Tukole</summary>
        <p class="lead">Pick the app you use. Every way is free and needs no account.</p>
        <ul class="clients">
${items}
        </ul>
        <div class="agents">
          <h3>${escape(kit.setup_for_agents.label)}</h3>
          <p class="note">${escape(kit.setup_for_agents.note)}</p>
          <textarea readonly rows="2" aria-label="Line to copy">${escape(kit.setup_for_agents.text)}</textarea>
          <button type="button" class="copy" hidden>Copy</button>
        </div>
      </details>

      <section class="back">
        <a class="button primary" href="${escape(kit.back_to_claude.link)}" data-app-link>${escape(kit.back_to_claude.label)}</a>
        <p class="note">${escape(kit.back_to_claude.note)}</p>
        <p class="fallback-note" hidden>Did nothing open? <a href="${escape(kit.back_to_claude.fallback)}">Open Claude in your browser</a> instead.</p>
      </section>
    </main>
    <script>
      // Copy buttons, for browsers with scripts on. Without them, the text can still be selected and copied.
      for (const button of document.querySelectorAll("button.copy")) {
        const box = button.previousElementSibling;
        if (!navigator.clipboard) continue;
        button.hidden = false;
        button.addEventListener("click", async () => {
          await navigator.clipboard.writeText(box.value);
          button.textContent = "Copied";
          setTimeout(() => (button.textContent = "Copy"), 2000);
        });
      }
      // An app link does nothing when the app is not installed. When the page is still in front two seconds after
      // a click, show the other way in.
      for (const link of document.querySelectorAll("a[data-app-link]")) {
        link.addEventListener("click", () => {
          let left = false;
          const away = () => (left = true);
          window.addEventListener("blur", away, { once: true });
          document.addEventListener("visibilitychange", away, { once: true });
          setTimeout(() => {
            window.removeEventListener("blur", away);
            document.removeEventListener("visibilitychange", away);
            if (left) return;
            const fallback = link.closest(".client")?.querySelector("details.fallback");
            if (fallback) fallback.open = true;
            const note = link.parentElement.querySelector(".fallback-note");
            if (note) note.hidden = false;
          }, 2000);
        });
      }
    </script>
  </body>
</html>
`;
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Every file the kit writes, by its path from the repository's root. */
export function kitFiles(version: string): Record<string, string> {
  const kit = connectKit(version);
  return {
    "website/connect.json": json(kit),
    "website/connect.html": connectPage(kit),
    "plugin/.claude-plugin/plugin.json": json(pluginManifest(version)),
    "plugin/README.md": pluginReadme(version),
    ".claude-plugin/marketplace.json": json(marketplace()),
  };
}
