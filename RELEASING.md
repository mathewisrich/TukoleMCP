# Releasing

How a new version of Tukole reaches npm, GitHub Releases and the official MCP Registry, both as the npm package and as the Claude Desktop extension (`Tukole-X.Y.Z.mcpb`). Pushing a version tag starts `.github/workflows/release.yml`, which does the rest after you approve it. You can also publish to npm by hand from your own computer ([below](#publishing-to-npm-by-hand)); the workflow then skips its own npm step and does the rest.

## Version numbers

Tukole follows [Semantic Versioning](https://semver.org):

- **Patch** (0.1.0 to 0.1.1): a fix.
- **Minor** (0.1.0 to 0.2.0): a new tool, parameter or option.
- **Major** (0.x to 1.0, 1.x to 2.0): a tool removed or renamed, a breaking change to a tool's parameters, or a higher minimum Node.js version.

## One-time setup

Do these once, before the first release.

### On npmjs.com

1. Sign in and turn on two-factor authentication.
2. Open `tukole-mcp` > **Settings** > **Trusted publishing** and choose GitHub Actions. Fill in the owner `mathewisrich`, the repository `TukoleMCP`, the workflow file `release.yml` and the environment `release`. The values are case-sensitive. The release workflow then publishes with GitHub's short-lived OIDC token, and no npm token is stored anywhere.
3. npm asks for one publish through it to validate a new trusted publisher, within a few days. If that window passes, delete the entry and add it again for a fresh one.
4. After the first release published this way, under **Settings > Publishing access** choose **Require two-factor authentication and disallow tokens**.

### On GitHub (repository Settings)

1. **Environments > New environment**, named `release`.
   - **Required reviewers**: add yourself. Every publish then waits for your approval.
   - **Deployment branches and tags**: choose **Selected branches and tags** and add the tag rule `v*`.
   - No secret: npm checks the job's OIDC token against the trusted publisher.
2. **Rules > Rulesets**:
   - A branch ruleset for `main`: require a pull request and the status check **CI passed**, and block force pushes.
   - A tag ruleset for `v*`, so only you can create or move release tags.
3. **Code security**: turn on **Private vulnerability reporting** and **Dependabot alerts**. Alerts only send an email about a known security hole; they open no pull requests. Leave **Dependabot security updates** off, and leave CodeQL's default setup off, because `.github/workflows/codeql.yml` runs it.
4. **General > Features**: turn on **Discussions**. The issue forms link to it for questions.
5. **General > Social preview**: upload `assets/social-preview.png` (1280 by 640, drawn by `npm run icon`). It is the card people see when a link to the repository is shared.
6. On the repository's front page, under **About**, add the website, a short description and topics: `mcp`, `mcp-server`, `model-context-protocol`, `job-search`, `resume`, `claude`, `cursor`, `chatgpt`, `typescript`.

## Each release

1. Start from an up-to-date `main` on a new branch.
2. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD`, with the release date, and add a link line for it at the bottom: `[X.Y.Z]: https://github.com/mathewisrich/TukoleMCP/releases/tag/vX.Y.Z`.
3. Raise the version and update everything that names it:

   ```sh
   npm version minor --no-git-tag-version   # or patch, or major
   npm run version:sync                     # everything that names the version (see below)
   npm run docs                             # the README's tool list, if tools changed
   npm run version:check -- --release       # also checks that CHANGELOG.md is dated for this version
   npm run typecheck && npm test && npm run verify:pack
   npm run bundle && npm run verify:mcpb    # the Claude Desktop extension
   ```

   `npm run version:sync` sets the version in `server.json`, in the README's install snippets and one-click links, in the example of the bug report form, and in the connect kit (`website/`) and the Claude Code plugin (`plugin/` and `.claude-plugin/`), which it writes again as `npm run kit` does. The installer and the Claude Desktop extension read the version from `package.json` themselves. CI runs `npm run version:check`, which fails when any of these is out of step. Until the release is dated, notes under `## [Unreleased]` are enough for it; the release workflow runs it with `--release`.

4. Open a pull request titled `Release vX.Y.Z` and merge it when CI passes.
5. Tag the merge commit and push the tag:

   ```sh
   git switch main && git pull
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

6. The release workflow runs:
   - **Build, test and pack** first checks that the `release` environment has a required reviewer and a tag rule, and stops if not, so a tag can never publish without your approval. It checks that the tag matches `package.json`, runs the checks and every test, packs the tarball and installs it in an empty folder to make sure it runs. It then builds the Claude Desktop extension and runs it the way Claude Desktop does (see below). Last, it asks npm whether the version is there already, as it is when you published it by hand.
   - **Publish to npm** is skipped when the version is on npm already. Otherwise it waits for your approval in the `release` environment (Actions tab, the run, **Review deployments**), asks npm once more, and publishes that same tarball with npm provenance. If the version appeared on npm while it waited, it stops: use **Re-run all jobs**, so the build job compares that package with the tag.
   - **GitHub release** runs when the npm job published or was skipped, so the extension does not depend on the npm job: a version you published by hand gets its release too. It creates the release with the notes from `CHANGELOG.md`, adds a short "double-click to install" note with the extension's SHA-256, and attaches the tarball, `Tukole-X.Y.Z.mcpb` and `Tukole-X.Y.Z.mcpb.sha256`. It does not run when the npm job failed or you rejected it.
   - **Publish to the MCP Registry** waits until npm serves the new version, adds the extension to `server.json`, then publishes it.
7. Check the result:

   ```sh
   npm view tukole-mcp version
   curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.mathewisrich/tukole-mcp"
   ```

   When the workflow published to npm, the npm page shows a **Provenance** section that links to the workflow run. The registry entry should list two packages, `npm` and `mcpb`. On a Mac or Windows computer with Claude Desktop, download the `.mcpb` from the release page and double-click it to see that it installs.

If the npm job fails after npm has published, fix the cause and use **Re-run all jobs**. The build job then finds the version on npm, compares it with the tag and skips the npm job, so nothing is published twice. If a later job fails (the GitHub release or the MCP Registry), use **Re-run failed jobs** instead: re-running all jobs would try to create the GitHub release a second time, and that step fails when the release exists. A version can be published to npm only once, so never reuse a version number.

## Publishing to npm by hand

npm's staged publishing can ask you to approve each publish in your browser, which a workflow cannot do. When it does, publish from your own computer and let the workflow do the rest.

1. Push the tag (step 5 above). When **Publish to npm** asks for approval, leave it waiting.
2. Publish from a clean clone of the tagged commit, not from your working folder, so the package holds only what the tag holds:

   ```sh
   git clone --depth 1 --branch vX.Y.Z https://github.com/mathewisrich/TukoleMCP.git tukole-vX.Y.Z
   cd tukole-vX.Y.Z
   npm ci
   npm publish --access public   # builds dist/ first; npm opens your browser to approve the publish
   ```

3. Check that it is there with `npm view tukole-mcp@X.Y.Z version`, then approve the waiting **Publish to npm** job. It sees the version on npm and stops on purpose, since the package you published was never compared with the tag. Use **Re-run all jobs**: the build job compares the package on npm with the tag, skips the npm job when they match, and the GitHub release and the MCP Registry follow.

If the npm job already failed, publish by hand the same way and use **Re-run all jobs**. If you publish before you push the tag, the workflow sees the version on npm and skips the npm job without asking you.

The build job compares the package on npm with the one it built from the tag, file by file. Another npm version can pack the same files into a slightly different tarball, and that passes. A file that differs stops the release: the package on npm holds other code than the tagged commit. Fix it with a new patch version (npm never takes the same version twice), tag that, and push the tag. A package published by hand has no provenance statement on npm.

## The Claude Desktop extension

`Tukole-X.Y.Z.mcpb` is Tukole packed as a Claude Desktop extension. A person downloads it and double-clicks it, Claude Desktop asks them to confirm, and Tukole is ready. Claude Desktop brings its own Node.js on macOS and Windows, so they install nothing else. The files that make it are in [`mcpb/`](mcpb/README.md).

`npm run bundle` builds it:

1. Builds `dist/`, then copies `dist/`, `data/`, `package.json`, `LICENSE` and the icons into an empty folder outside the repository, and installs the production dependencies there from `package-lock.json`. It leaves out optional dependencies: the only one is a drawing library that pdf.js uses to draw pages, which Tukole never does.
2. Writes the extension's `manifest.json` from `mcpb/manifest.json`, with the version from `package.json` and the tools and prompts the built server lists, so the manifest always matches the code.
3. Packs and validates it with `@anthropic-ai/mcpb` (pinned in `devDependencies`), leaving out the files `mcpb/.mcpbignore` lists, then unpacks it and validates it again.
4. Writes `mcpb/build/Tukole-X.Y.Z.mcpb` and `Tukole-X.Y.Z.mcpb.sha256`, and prints the size and SHA-256.

`npm run verify:mcpb` then unpacks it into a temporary folder and starts it as Claude Desktop does: the command and settings come from its manifest, read with `@anthropic-ai/mcpb`'s own code, for someone who filled in no settings; it runs from another folder, with a temporary home folder. It does this once with plain Node and once as Claude Desktop's built-in Node, lists the tools, calls `setup`, imports a made-up resume, and downloads the browser from a stand-in server on `127.0.0.1`. Nothing reaches the internet.

Claude Desktop's built-in Node is Electron, and the Claude app cannot be started as plain Node (its `RunAsNode` fuse is off), so `ELECTRON_RUN_AS_NODE` does not help. That is why, under Electron, Tukole downloads its Chromium itself, in the server's own process, instead of starting Playwright's installer (`src/browser/launch.ts`).

The icon is `assets/icon.svg`. After changing it, run `npm run browser` once, then `npm run icon` to draw the 512, 256 and 128 pixel PNG files again.

Claude's connector directory no longer takes `.mcpb` files. The extension is shared from the GitHub release and listed in the MCP Registry.

## The MCP Registry

The registry lists the server under the name `io.github.mathewisrich/tukole-mcp`, with two packages: the npm package, and the Claude Desktop extension. The release workflow publishes it with GitHub's OIDC token, which proves the workflow runs in this repository, so no secret is needed. The registry checks these things:

- `mcpName` in `package.json` equals `name` in `server.json`. `npm run version:check` checks this too.
- The npm version named in `server.json` already exists. That is why the workflow waits for npm first.
- The extension's address is a download from a GitHub release, the file is there, the address contains "mcp", and the entry has a `fileSha256`. That is why the workflow waits for the GitHub release first. The registry does not check the hash itself; apps that install the extension do.

The extension's entry is not kept in `server.json` in the repository, because its address and SHA-256 are known only once the release is built. The workflow adds it just before publishing:

```json
{
  "registryType": "mcpb",
  "identifier": "https://github.com/mathewisrich/TukoleMCP/releases/download/vX.Y.Z/Tukole-X.Y.Z.mcpb",
  "version": "X.Y.Z",
  "fileSha256": "<the first word of Tukole-X.Y.Z.mcpb.sha256>",
  "transport": { "type": "stdio" }
}
```

To publish by hand instead, install `mcp-publisher` from the [registry's releases](https://github.com/modelcontextprotocol/registry/releases). Add the entry above to `packages` in `server.json` (do not commit it), and run, from the repository root:

```sh
mcp-publisher login github     # opens github.com/login/device
mcp-publisher publish
```

The registry is in preview, so its data may be reset. Publishing again restores the entry.

## Trusted publishing

The publish job uses npm trusted publishing (set up above): npm 11.5.1 or newer exchanges the job's GitHub OIDC token for a one-time publish, and the job fails early with a plain message on an older npm. The package gets provenance. If an `NPM_TOKEN` secret is still on the `release` environment from earlier releases, delete it and revoke the token on npmjs.com: the workflow no longer reads it.

## Dependency updates

Updates are done by hand, before each release. Run `npm outdated`, take minor and patch updates with `npm update`, and take a major update only after reading its changelog. Wait seven days after a library's release before taking it, so a compromised release does not reach Tukole the day it ships. Keep `@types/node` on 22, the oldest Node Tukole supports. Update the pinned GitHub Actions the same way.

When `playwright-core` changes, run `npm run version:sync` on the pull request (the README's Linux command names its version) and check that the browser tests still pass. A new `playwright-core` usually means a new Chromium build, which users download again the next time they install the browser. Tukole's own Chromium download under Claude Desktop reads where that build comes from out of `playwright-core`, so also run `npm run bundle && npm run verify:mcpb`.

`@anthropic-ai/mcpb` is pinned to an exact version as well. After changing it, run `npm run bundle && npm run verify:mcpb`.
