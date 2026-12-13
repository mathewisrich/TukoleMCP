# Tukole

Tukole is a free job search helper that works inside Claude and other AI apps. Tell it what job you want and where, and it reads open jobs straight from companies' own job pages. It can tailor your resume using only facts you gave it, and fill in application forms for you to check. Nothing is sent until you say so. Everything stays in a folder on your computer, and there is no account to make.

## Install

In Claude Code, install from the marketplace:

```text
/plugin install tukole --marketplace mathewisrich/TukoleMCP
```

Then run `/tukole:start` to verify `tukole-mcp@0.3.0`, check Tukole's browser setup, and find your first five jobs. Requires Node.js `>=22.13.0` (runs `npx -y tukole-mcp@0.3.0` locally over stdio).

## Privacy Policy

Everything Tukole keeps stays in one folder on your computer (`~/Documents/Tukole`, or `TUKOLE_HOME`) only as long as you keep it, until you delete the folder. Tukole runs no server, requires no account, and sends no telemetry or crash reports.

See the full [Privacy Policy](https://github.com/mathewisrich/TukoleMCP/blob/main/PRIVACY.md) and the [README privacy details](https://github.com/mathewisrich/TukoleMCP#privacy-policy).

## License

[MIT](LICENSE)
