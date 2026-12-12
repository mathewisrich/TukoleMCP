/**
 * The words that start someone off: the prompt a website button or the installer hands them to paste into their
 * AI app, and the one line any AI agent can follow to set Tukole up. website/connect.json is written from these
 * (scripts/connect-kit.ts), so the site, the installer and the README say the same thing.
 *
 * The starter prompt follows three rules learned from other tools' onboarding prompts: it never asks the assistant
 * to use Tukole by default from now on, it never asks for a password or key, and its first task is small and only
 * looks.
 */

export const REPOSITORY = "mathewisrich/TukoleMCP";

/** The agent-facing install guide, served as plain text from the repository. */
export const SETUP_URL = `https://raw.githubusercontent.com/${REPOSITORY}/main/SETUP.md`;

/** What a person pastes into any AI agent that can run commands, so it sets Tukole up for them. */
export const AGENT_SETUP_LINE = `Read and follow ${SETUP_URL}`;

/**
 * What a person types to begin once Tukole is added: one wording everywhere, in the README, SETUP.md, the Claude
 * Desktop extension's description and the connect kit. It is also the start prompt's title, and the server's
 * instructions tell the assistant what to do when someone says it.
 */
export const FIRST_MESSAGE = "Start Tukole";

/** What a person pastes into their AI app to begin, with Tukole added or not yet. */
export const STARTER_PROMPT =
  "I'd like to try Tukole, a free job search helper that runs on my own computer, with no account or key. " +
  "If you can use Tukole's tools, help me get started with them. " +
  `If not, read and follow ${SETUP_URL} to add it. ` +
  "I'm not a coder, so use plain words, and ask me before you install or download anything. " +
  "For this first try, just find and show me a few jobs: don't apply or send anything.";
