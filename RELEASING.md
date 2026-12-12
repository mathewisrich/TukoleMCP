# Releasing

How a new version of Tukole reaches npm, GitHub Releases and the official MCP Registry. Pushing a version tag starts `.github/workflows/release.yml`, which does the rest after you approve it.

## Version numbers

Tukole follows [Semantic Versioning](https://semver.org):

- **Patch** (0.1.0 to 0.1.1): a fix.
- **Minor** (0.1.0 to 0.2.0): a new tool, parameter or option.
- **Major** (0.x to 1.0, 1.x to 2.0): a tool removed or renamed, a breaking change to a tool's parameters, or a higher minimum Node.js version.

## One-time setup

Do these once, before the first release.

### On npmjs.com

1. Sign in (or create an account) and turn on two-factor authentication.
2. Create a **granular access token**: **Access Tokens > Generate New Token > Granular Access Token**.
   - Packages and scopes: **Read and write**, for all packages (`tukole-mcp` does not exist on npm until the first release).
   - Tick **Bypass two-factor authentication**, so CI can publish with it.
   - Pick a short expiry. You can replace the token with trusted publishing after the first release (see below).
3. Copy the token. You need it in the next step and npm shows it only once.

### On GitHub (repository Settings)

1. **Environments > New environment**, named `release`.
   - **Required reviewers**: add yourself. Every publish then waits for your approval.
   - **Deployment branches and tags**: choose **Selected branches and tags** and add the tag rule `v*`.
   - **Environment secrets > Add secret**: name `NPM_TOKEN`, value the npm token. Keep it on the environment, not as a repository secret, so only the approved publish job can read it.
2. **Rules > Rulesets**:
   - A branch ruleset for `main`: require a pull request and the status check **CI passed**, and block force pushes.
   - A tag ruleset for `v*`, so only you can create or move release tags.
3. **Code security**: turn on **Private vulnerability reporting** and **Dependabot alerts**. Alerts only send an email about a known security hole; they open no pull requests. Leave **Dependabot security updates** off, and leave CodeQL's default setup off, because `.github/workflows/codeql.yml` runs it.
4. **General > Features**: turn on **Discussions**. The issue forms link to it for questions.
5. **General > Social preview**: upload `assets/social-preview.png` (1280 by 640). It is the card people see when a link to the repository is shared.
6. On the repository's front page, under **About**, add the website, a short description and topics: `mcp`, `mcp-server`, `model-context-protocol`, `job-search`, `resume`, `claude`, `cursor`, `chatgpt`, `typescript`.

## Each release

1. Start from an up-to-date `main` on a new branch.
2. In `CHANGELOG.md`, add a section `## [X.Y.Z] - YYYY-MM-DD` at the top with what changed, and a link line for it at the bottom.
3. Raise the version and update everything that names it:

   ```sh
   npm version patch --no-git-tag-version   # or minor, or major
   npm run version:sync                     # server.json and the README's install snippets
   npm run docs                             # the README's tool list, if tools changed
   npm run typecheck && npm test && npm run verify:pack
   ```

4. Open a pull request titled `Release vX.Y.Z` and merge it when CI passes.
5. Tag the merge commit and push the tag:

   ```sh
   git switch main && git pull
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

6. The release workflow runs:
   - **Build, test and pack** checks that the tag matches `package.json`, runs the checks and every test, packs the tarball and installs it in an empty folder to make sure it runs.
   - **Publish to npm** waits for your approval in the `release` environment (Actions tab, the run, **Review deployments**). It then publishes that same tarball with npm provenance.
   - **GitHub release** creates the release with the notes from `CHANGELOG.md` and attaches the tarball.
   - **Publish to the MCP Registry** waits until npm serves the new version, then publishes `server.json`.
7. Check the result:

   ```sh
   npm view tukole-mcp version
   curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.mathewisrich/tukole-mcp"
   ```

   The npm page should show a **Provenance** section that links to the workflow run.

If a job fails after npm has published, fix the cause and use **Re-run failed jobs**. A version can be published to npm only once, so never re-run a successful **Publish to npm** job, and never reuse a version number.

## The MCP Registry

The registry lists the server under the name `io.github.mathewisrich/tukole-mcp`. The release workflow publishes it with GitHub's OIDC token, which proves the workflow runs in this repository, so no secret is needed. The registry checks two things:

- `mcpName` in `package.json` equals `name` in `server.json`. `npm run version:check` checks this too.
- The npm version named in `server.json` already exists. That is why the workflow waits for npm first.

To publish by hand instead, install `mcp-publisher` from the [registry's releases](https://github.com/modelcontextprotocol/registry/releases) and run, from the repository root:

```sh
mcp-publisher login github     # opens github.com/login/device
mcp-publisher publish
```

The registry is in preview, so its data may be reset. Publishing again restores the entry.

## Moving to trusted publishing

Trusted publishing lets GitHub Actions publish to npm with a short-lived OIDC token instead of `NPM_TOKEN`. It works only for a package that already exists, so set it up after the first release:

1. On npmjs.com, open `tukole-mcp` > **Settings** > **Trusted publishing** and choose GitHub Actions.
2. Fill in the owner `mathewisrich`, the repository `TukoleMCP`, the workflow file `release.yml` and the environment `release`. The values are case-sensitive.
3. Publish the next release. It should succeed and show provenance.
4. Delete the `NPM_TOKEN` secret from the `release` environment and revoke the token on npmjs.com.
5. Under the package's **Settings > Publishing access**, choose **Require two-factor authentication and disallow tokens**.

The workflow needs no change: npm 11.5.1 and newer, which Node 24 includes, uses trusted publishing when it is set up.

## Dependency updates

Updates are done by hand, before each release. Run `npm outdated`, take minor and patch updates with `npm update`, and take a major update only after reading its changelog. Wait seven days after a library's release before taking it, so a compromised release does not reach Tukole the day it ships. Keep `@types/node` on 22, the oldest Node Tukole supports. Update the pinned GitHub Actions the same way.

When `playwright-core` changes, run `npm run version:sync` on the pull request (the README's Linux command names its version) and check that the browser tests still pass. A new `playwright-core` usually means a new Chromium build, which users download again the next time they install the browser.
