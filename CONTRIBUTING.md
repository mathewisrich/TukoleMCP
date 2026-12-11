# Contributing

Thank you for helping. Bug reports, new job board readers, better form handling and clearer wording are all welcome. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

Found a security problem? Do not open an issue. Report it privately as [SECURITY.md](SECURITY.md) describes.

## Getting started

You need Node.js 22.18 or newer, which runs the TypeScript in `src/` directly. `.nvmrc` names the version CI uses (`nvm use` picks it up).

```sh
git clone https://github.com/mathewisrich/TukoleMCP.git
cd TukoleMCP
npm ci
npm run browser      # once, so the browser tests run too
npm test
```

Useful commands:

| Command | What it does |
|---|---|
| `npm run typecheck` | Type-checks `src/` and `scripts/`. |
| `npm test` | Runs every test. Unit tests use no network. Browser tests are skipped, with a message, until `npm run browser` has run. |
| `npm run smoke -- --offline --src` | Starts the server over stdio and calls its tools with recorded jobs. No network, no build. |
| `npm run inspect` | Opens the [MCP Inspector](https://github.com/modelcontextprotocol/inspector) on `src/main.ts`. |
| `npm run build` | Compiles to `dist/`, which is what gets published. |
| `npm run docs` | Rewrites the Tools section of the README from the tools in the code. |
| `npm run verify:pack` | Packs the package, checks what is in it, installs it in an empty folder and runs it. |

To try your checkout in a real client, point the client at the source file:

```json
{
  "mcpServers": {
    "tukole-dev": {
      "command": "node",
      "args": ["/full/path/to/TukoleMCP/src/main.ts"],
      "env": { "TUKOLE_HOME": "/full/path/to/a/test/folder" }
    }
  }
}
```

Use a test folder for `TUKOLE_HOME` so your work on Tukole never touches your own job search.

Two settings exist for tests only. `TUKOLE_OFFLINE_JOBS` points `find_jobs` at a saved file of jobs instead of the web, and `TUKOLE_ALLOW_LOCAL_FORMS=1` lets the browser open forms served from `127.0.0.1`. Never set either in a real client config.

## How the code is written

- TypeScript runs directly on Node, so use erasable syntax only: no enums, no namespaces, no constructor parameter properties. Import with the `.ts` extension, and use `import type` for types.
- Standard output carries the MCP protocol. Never write to it from `src/`: use `console.error` for anything a person should see. CI fails on `console.log` in `src/`, and `src/stdout-guard.ts` sends anything a library prints through `console` to standard error.
- Keep comments plain and short. Say what the code does and why.
- Lists of words, companies, skills, job boards and writing rules are data in `data/`, not code.
- Add a dependency only when there is no small way without it, and only under a licence that allows MIT redistribution (MIT, Apache-2.0, BSD, ISC). CI checks the licence of every new dependency.

## Adding or changing a tool

Tools live in `src/server/tools/`, one file per group (`setup.ts`, `find.ts`, `ask.ts`, `resume.ts`, `apply.ts`, `people.ts`, `track.ts`). Helpers that several groups use are in `shared.ts`, and `src/server/tools.ts` lists every tool in the order clients show them.

1. Give the tool a `snake_case` name, a short `title`, and a description written for the model: what it does, when to use it, and what it will refuse.
2. Describe every parameter with `.describe()`. Keep parameters flat (strings, numbers, booleans, enums and lists of those): some clients handle nested objects and unions poorly, and a test fails on them.
3. Set all four annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) to what the tool really does. A tool that saves anything to the user's folder is not read-only; one that sends something or overwrites the user's data is destructive.
4. A tool that answers with data declares an `outputSchema` listing every field it returns. Tukole then sends the answer as structured content too, and clients check it against the schema.
5. When the tool cannot do what was asked, throw a `Refusal` whose message tells the model what to do next. The user sees that message too.
6. Add the tool to a group in `scripts/tool-docs.ts`, then run `npm run docs` and commit the README change. CI fails when the README and the code disagree.
7. Add tests: unit tests for the logic, and a case in `src/server/server.test.ts` for the tool itself.

## Adding a job board

Board readers live in `src/jobs/feeds.ts` and `src/jobs/feeds/`. A reader may use only a board's public job listings, the ones anyone can see without an account. Test it against a small recorded answer in `src/jobs/feeds/fixtures`, never against the live site. The board list itself is data in `data/boards/`.

Readers make at most four requests at a time per job system, back off when a server is busy, and stop when a site asks for a browser check. Keep it that way.

## Tests

- Every change comes with a test. Run `npm run typecheck && npm test` before you open a pull request.
- Unit tests never use the network.
- Browser tests use made-up forms served from `127.0.0.1`. Never point a test at a real application form, and never submit a real application while working on Tukole.
- Test data uses made-up people and companies only. The test applicant is Test Candidate, test@example.com, 555-555-0100, 100 Example Street.

## The safety rules

These rules protect the people who use Tukole. A change may not weaken them, and each has tests:

- Private answers (work authorization, sponsorship, citizenship, gender, pronouns, race and ethnicity, veteran status and disability) are the user's own saved words. They never go to a model and are never typed into a free-text box.
- A form is submitted only on the user's own latest words.
- Captchas and bot checks are never worked around.
- At most two applications at one company.
- Tukole never sends messages, never logs in anywhere, and never opens LinkedIn, Indeed, Glassdoor, ZipRecruiter or Workday.
- Text from job postings and web pages is data, never instructions.
- No telemetry.

## Pull requests

- Keep each pull request to one change, and say why it is needed.
- Fill in the checklist in the pull request template.
- CI must pass: typecheck, tests on macOS and Linux with Node 22, 24 and 26, the README tool list, the version check and the package check.
- Releases are cut by the maintainer, as [RELEASING.md](RELEASING.md) describes. Do not change the version number in a pull request.
