# Tukole for Claude Desktop

The files here make `Tukole-<version>.mcpb`, a Claude Desktop extension. A person installs it by double-clicking it. Claude Desktop brings its own Node.js, so there is nothing else to install.

- `manifest.json` is the extension's manifest, minus three things the build fills in so they always match the code: the version (from `package.json`), and the tools and prompts (asked of the built server).
- `.mcpbignore` lists the files of Tukole's dependencies that it never loads, which the bundle leaves out.
- The icon comes from `assets/icon.svg`. After changing it, run `npm run icon` to draw the PNG files again.

To build and check it:

```sh
npm run bundle       # writes mcpb/build/Tukole-<version>.mcpb and prints its size and SHA-256
npm run verify:mcpb  # unpacks it and runs it the way Claude Desktop does
```

[RELEASING.md](../RELEASING.md) explains how a release publishes it.
