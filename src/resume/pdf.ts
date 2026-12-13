import type { Browser, Page } from "playwright-core";
import { BrowserMissing, launchChromium } from "../browser/launch.ts";
import { fontStyle, pageText, smallMarks, type TextRun } from "./pdf-text.ts";

export interface RenderedPdf {
  pdf: Buffer;
  /** A picture of the first page, for showing the resume on screen. */
  png: Buffer;
  pages: number;
  /** The text read back out of the PDF, in reading order. This is what resume-reading software sees. */
  text: string;
}

/**
 * Reads a PDF's page count and its text, the way a parser would: one printed line to a line, in reading order. Where
 * the layout shows it, a list bullet reads as "• " and a wide gap within a line as a tab (pdf-text.ts).
 */
export async function readPdf(data: Uint8Array): Promise<{ pages: number; text: string }> {
  const { getDocument, GlobalWorkerOptions, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // Under Claude Desktop's built-in Node, an Electron process, pdf.js thinks it runs in a web page and must be told
  // where its worker is. On plain Node it finds it by itself.
  GlobalWorkerOptions.workerSrc ||= import.meta.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
  // pdf.js takes ownership of the bytes it is given, so hand it a copy. Its fonts keep their names, which say bold.
  const doc = await getDocument({ data: new Uint8Array(data), useSystemFonts: true, fontExtraProperties: true, verbosity: 0 }).promise;
  try {
    const lines: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      // The drawing steps hold the dots a browser draws for a list's bullets, and reading them loads the fonts.
      const drawing = await page.getOperatorList();
      const content = await page.getTextContent();
      const runs: TextRun[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const [, , c = 0, d = 0, x = 0, y = 0] = item.transform as number[];
        const font: unknown = page.commonObjs.has(item.fontName) ? page.commonObjs.get(item.fontName) : null;
        const name = font && typeof font === "object" && "name" in font && typeof font.name === "string" ? font.name : "";
        runs.push({ text: item.str, x, y, width: item.width, size: Math.hypot(c, d) || item.height, style: fontStyle(name) });
      }
      lines.push(...pageText(runs, smallMarks(drawing.fnArray, drawing.argsArray, OPS)));
    }
    return { pages: doc.numPages, text: lines.join("\n") };
  } finally {
    await doc.loadingTask.destroy();
  }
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

/** Measure the uncut resume at its print width. A wrapped bullet can use several lines. */
export async function pageRoom(html: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const browser = await launchChromium(false, env);
  try {
    const width = LETTER.width - 2 * MARGIN.x;
    const page = await browser.newPage({ viewport: { width, height: LETTER.height } });
    page.setDefaultTimeout(STEP_TIMEOUT_MS);
    await page.emulateMedia({ media: "print" });
    await page.setContent(html);
    const { height, line } = await page.evaluate(async () => {
      await document.fonts.ready;
      const bullet = getComputedStyle(document.querySelector("li") ?? document.body);
      return { height: document.body.getBoundingClientRect().height, line: parseFloat(bullet.lineHeight) + parseFloat(bullet.marginBottom) };
    });
    if (!(line > 0 && Number.isFinite(line))) return "Page space could not be measured. Keep all bullets for the first PDF and check the fit.";
    const room = LETTER.height - 2 * MARGIN.y - height;
    if (room < 0) return `With all original bullets the resume runs about ${Math.ceil(-room / line)} lines over one page. Tighten wording first, then cut only what is necessary.`;
    return `The original resume fits on one page with about ${Math.floor(room / line)} single lines left. Keep all bullets on the first pass and omit leave_out.`;
  } finally {
    await browser.close();
  }
}
