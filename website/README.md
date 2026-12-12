# Connect kit

These files give a website a "Connect Tukole" button. A visitor adds Tukole to the AI app they already use with a click, a download or a sentence they paste, and none of the ways needs a sign-up or a key.

| File | What it is |
|---|---|
| `connect.json` | Every app, with its label, an icon name, what the button does, its link or text, and what to offer when the link does nothing. Also the starter prompt, the "Setup for agents" line, the "Back to Claude" link and the short and long descriptions. |
| `connect.html` | A plain HTML example of the menu, built from `connect.json`. It works with scripts turned off. |
| `connect.css` | The example's styles. |

The files are written by `npm run kit` from `src/cli/connect-kit.ts` and are up to date with the version in `package.json`. Change the links or words there, not here; `npm test` fails when these files are out of date.

## What each button does

Each app in `connect.json` has an `action`:

- `download`: a file to download. For the Claude app it is Tukole's extension from the GitHub release; the visitor opens it and clicks Install.
- `deeplink`: a link that opens the app's own "add this server" screen, or opens the app with the starter prompt typed in. Nothing is sent until the visitor presses Enter.
- `copy-prompt`: words to copy and paste into the app's chat. The app's assistant then adds Tukole, asking before each step.
- `instructions`: a few plain steps.

Every app also has a `fallback`, for when the main way does nothing, as when the app is not installed. Some have `start`: a link that opens the app once Tukole is added, with "Start Tukole" typed in. That is the first message everywhere: the README, SETUP.md and the Claude app extension all tell people to start a new chat and type "Start Tukole".

In `steps` and `note`, a command or a name to type exactly is written in backticks, as in Markdown: `` `npx -y tukole-mcp init --client codex` ``. Show it as code that stays on one line. On a phone, a long command should scroll sideways in its own box, so no word is split; `connect.css` shows how.

`back_to_claude` is the link for a "Back to Claude" button: it opens a new chat in the Claude app with the starter prompt typed in, and `fallback` opens Claude in a browser instead.

## When an app link does nothing

A link such as `cursor://...` does nothing when the app is not installed, and the browser gives no sign. The example page waits two seconds after a click: if the page is still in front, it opens that app's fallback by itself. Without scripts, the fallback is one click away under "Didn't work?".

## The starter prompt

It asks the assistant to use Tukole if it can, and otherwise to follow [SETUP.md](../SETUP.md) to add it. It is kept short and safe: it sets no lasting preference, asks for no password or key, and its first task only finds and shows a few jobs.

## Privacy

The example loads nothing from other sites, sets no cookies and counts nothing. Keep it that way if you change it.
