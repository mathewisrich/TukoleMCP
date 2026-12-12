import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { launchChromium } from "../src/browser/launch.ts";

/**
 * Draws Tukole's pictures from assets/icon.svg, using Tukole's own Chromium (run `npm run browser` once first):
 * - icon-512.png, icon-256.png and icon-128.png, the square icon the Claude Desktop extension and the plugin show;
 * - social-preview.png, 1280 by 640, the card GitHub shows when someone shares a link to the repository;
 * - banner.png, 2560 by 720, the black band at the top of the README: the logo and the one-line pitch.
 *
 *   npm run icon
 */

const assets = new URL("../assets/", import.meta.url);
const SIZES = [512, 256, 128];

const svg = await readFile(new URL("icon.svg", assets), "utf8");
const browser = await launchChromium();

async function draw(name: string, width: number, height: number, html: string): Promise<void> {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(`<style>html, body { margin: 0; background: transparent; }</style>${html}`);
  const file = fileURLToPath(new URL(name, assets));
  await writeFile(file, await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width, height } }));
  await page.close();
  console.log(`wrote ${file}`);
}

try {
  for (const size of SIZES) {
    await draw(`icon-${size}.png`, size, size, `<style>svg { display: block; width: ${size}px; height: ${size}px; }</style>${svg}`);
  }
  await draw(
    "social-preview.png",
    1280,
    640,
    `<style>
      .card { box-sizing: border-box; width: 1280px; height: 640px; padding: 0 96px; display: flex; align-items: center; gap: 64px;
        background: #0A0A0A; color: #F5F5F5; font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; }
      .card svg { width: 256px; height: 256px; flex: none; }
      h1 { margin: 0 0 20px; font-size: 96px; font-weight: 700; letter-spacing: -2px; }
      p { margin: 0; font-size: 40px; line-height: 1.3; }
      .small { margin-top: 28px; font-size: 28px; color: #FF6600; }
    </style>
    <div class="card">${svg}<div><h1>Tukole MCP</h1><p>Exa for jobs, built into<br>your AI assistant.</p>
    <p class="small">Open source. Runs on your computer.</p></div></div>`,
  );
  await draw(
    "banner.png",
    2560,
    720,
    `<style>
      .band { box-sizing: border-box; width: 2560px; height: 720px; display: flex; flex-direction: column; align-items: center;
        justify-content: center; gap: 44px; background: #0A0A0A; font-family: "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace; }
      .band svg { width: 232px; height: 232px; }
      .band p { margin: 0; color: #F5F5F5; font-size: 72px; letter-spacing: -1px; }
      .band .small { margin-top: -20px; color: #FF6600; font-size: 44px; letter-spacing: 0; }
    </style>
    <div class="band">${svg}<p>Exa for jobs, built into your AI assistant.</p><p class="small">Open source. Runs on your computer.</p></div>`,
  );
} finally {
  await browser.close();
}
