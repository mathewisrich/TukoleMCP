import type { McpServer } from "@modelcontextprotocol/server";

/**
 * Tukole's prompts: ready-made first messages a person picks from their app's menu. Claude Code lists the start
 * prompt as /tukole:start, Claude Desktop under the + button, and other apps in their own prompt lists.
 *
 * The start prompt walks a newcomer from nothing to five real jobs, one step at a time, and only looks: nothing is
 * filled in, sent or submitted until the person asks for more. It asks for no password, key or private answer, and
 * it sets no lasting preference.
 */

export const START_PROMPT = {
  name: "start",
  title: "Start Tukole",
  description: "Check that Tukole is ready, then find your first five jobs, one step at a time.",
  text: `Help me get started with Tukole, one step at a time. I may be new to this, so use plain words, keep each message short, and wait for my answer before each step.

1. Call setup. Tell me in a sentence or two what is ready and what is missing.
2. If Tukole's browser is not downloaded yet, ask me once whether to download it now: it is about 380 MB, one time, and Tukole needs it for resume PDFs and application forms, not for finding jobs. If I say yes, call setup with install_browser: true. If I say no, go on.
3. Ask me what kind of job I want and where: a city, or remote.
4. If setup said my facts are empty, ask for my resume. I can paste it here, attach the file in this chat, or tell you where the file is. Call import_profile with it: for an attached file, give its text word for word. Then show me a short summary of what it found, and ask me about anything it says to check. Call approve_profile_import only if I say the summary is right, and pass it my message word for word. If I don't have my resume handy, skip this step.
5. Call find_jobs with the job and place I gave and limit: 5. Show me the five jobs as a short list: title, company, place, pay if the posting states it, and the link.

Then ask what I would like to do next. Until I ask for more, only look and show: don't fill in, send or submit anything. Don't ask me for passwords or keys, or for my work-authorization or other private answers.`,
} as const;

/** Registers Tukole's prompts on a server. */
export function registerPrompts(server: McpServer): void {
  const { name, title, description, text } = START_PROMPT;
  server.registerPrompt(name, { title, description }, () => ({
    description,
    messages: [{ role: "user", content: { type: "text", text } }],
  }));
}
