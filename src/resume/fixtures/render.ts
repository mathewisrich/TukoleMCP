/**
 * Prints the resume layouts in import/ to PDF, for the import tests (store/facts-import.test.ts). Run it after
 * changing a layout or Tukole's resume template, and commit the PDFs it writes:
 *
 *   node src/resume/fixtures/render.ts                    every layout
 *   node src/resume/fixtures/render.ts nursing-uk modern  only these, so the others' PDFs stay as they are
 *
 * classic.html is Tukole's own template filled from classic.md; the other layouts are written by hand. Every
 * person, company and school in them is made up.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseFacts } from "../../store/facts.ts";
import { pdfSession } from "../pdf.ts";
import { renderResume } from "../template.ts";

const dir = path.join(import.meta.dirname, "import");
const only = process.argv.slice(2).map((name) => name.replace(/\.(?:html|pdf)$/, ""));
const wanted = (name: string): boolean => only.length === 0 || only.includes(name);
if (wanted("classic")) {
  await writeFile(path.join(dir, "classic.html"), renderResume(parseFacts(await readFile(path.join(dir, "classic.md"), "utf8")).master));
}
const layouts = (await readdir(dir)).filter((name) => name.endsWith(".html") && wanted(name.replace(/\.html$/, ""))).sort();
await pdfSession(async (render) => {
  for (const name of layouts) {
    const { pdf, pages } = await render(await readFile(path.join(dir, name), "utf8"));
    await writeFile(path.join(dir, name.replace(/\.html$/, ".pdf")), pdf);
    // Standard error, like everything under src: CI keeps standard output for the MCP protocol.
    console.error(`${name.replace(/\.html$/, ".pdf")}: ${pages} page${pages === 1 ? "" : "s"}`);
  }
});
