import type { Browser, Page } from "playwright-core";
import { BrowserMissing, launchChromium } from "../browser/launch.ts";

export interface RenderedPdf {
  pdf: Buffer;
  /** A picture of the first page, for showing the resume on screen. */
  png: Buffer;
  pages: number;
  /** The text read back out of the PDF, in reading order. This is what resume-reading software sees. */
  text: string;
}

/** Reads a PDF's page count and its text, the way a parser would. */
export async function readPdf(data: Uint8Array): Promise<{ pages: number; text: string }> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // pdf.js takes ownership of the bytes it is given, so hand it a copy.
  const doc = await getDocument({ data: new Uint8Array(data), useSystemFonts: true, verbosity: 0 }).promise;
  const lines: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    let line = "";
    for (const item of content.items) {
      if (!("str" in item)) continue;
      line += item.str;
      if (item.hasEOL) {
        lines.push(line);
        line = "";
      }
    }
    if (line) lines.push(line);
  }
  const pages = doc.numPages;
  await doc.loadingTask.destroy();
  return { pages, text: lines.join("\n") };
}

/** US Letter at 96 pixels per inch, and the page margins the resume template prints with. */
const LETTER = { width: 816, height: 1056 };
const MARGIN = { x: 48, y: 40 };

/** No single browser step should take longer than this. */
const STEP_TIMEOUT_MS = 20_000;

/**
 * Takes a picture of the HTML laid out as it prints: Letter size, with the
 * print margins. It uses a page of its own: a page that has already printed a
 * PDF can hang when asked for a picture afterwards.
 */
async function screenshot(browser: Browser, html: string): Promise<Buffer> {
  const page: Page = await browser.newPage({ deviceScaleFactor: 2, viewport: LETTER });
  page.setDefaultTimeout(STEP_TIMEOUT_MS);
  try {
    await page.setContent(html, { waitUntil: "load" });
    await page.emulateMedia({ media: "print" });
    await page.addStyleTag({ content: `html { background: #fff; } body { padding: ${MARGIN.y}px ${MARGIN.x}px; }` });
    return await page.screenshot({ clip: { x: 0, y: 0, ...LETTER }, type: "png" });
  } finally {
    await page.close();
  }
}

/**
 * Prints HTML to PDF with Tukole's own Chromium (launch.ts; the user's own browser is never used), then reads the
 * PDF back. One browser is opened per session and closed at its end.
 */
export async function pdfSession<T>(work: (render: (html: string) => Promise<RenderedPdf>) => Promise<T>, env: NodeJS.ProcessEnv = process.env): Promise<T> {
  let browser: Browser;
  try {
    browser = await launchChromium(false, env);
  } catch (err) {
    if (err instanceof BrowserMissing) throw err;
    const why = err instanceof Error ? (err.message.split("\n")[0] ?? "") : String(err);
    throw new BrowserMissing(`Tukole's browser could not start: ${why}`);
  }
  try {
    return await work(async (html) => {
      // The picture is a convenience. It is tried twice; if it still will not come, the resume is made without one
      // rather than failing after the writing has already been paid for.
      const png = await screenshot(browser, html)
        .catch(() => screenshot(browser, html))
        .catch(() => Buffer.alloc(0));
      const page = await browser.newPage();
      page.setDefaultTimeout(STEP_TIMEOUT_MS);
      try {
        await page.setContent(html, { waitUntil: "load" });
        const pdf = await page.pdf({ format: "Letter", printBackground: true, preferCSSPageSize: true });
        return { pdf, png, ...(await readPdf(pdf)) };
      } finally {
        await page.close();
      }
    });
  } finally {
    await browser.close();
  }
}
