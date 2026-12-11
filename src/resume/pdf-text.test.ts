import assert from "node:assert/strict";
import { test } from "node:test";
import { fontStyle, pageText, smallMarks, type DrawingOps, type Mark, type TextRun } from "./pdf-text.ts";

/** A piece of text as pdf.js gives it: about half a font size wide per character, unless told. */
const run = (text: string, x: number, y: number, more: Partial<TextRun> = {}): TextRun => ({ text, x, y, width: text.length * 5, size: 10, style: "", ...more });
/** A list bullet's dot as a browser draws it: 3 points across, a little left of the words, about their middle. */
const dot = (x: number, y: number): Mark => ({ left: x - 10.5, right: x - 7.5, bottom: y + 2, top: y + 5 });

test("a wide gap within a line is a tab; a space, even one with a width that means nothing, is a space", () => {
  const lines = pageText([run("Senior Engineer", 46, 700, { style: "bold" }), run(" ", 121, 700, { width: 500 }), run("Jan 2023 - Present", 480, 700), run("Acme", 46, 688), run(" ", 66, 688), run("Pay", 69, 688)]);
  assert.deepEqual(lines, ["Senior Engineer\tJan 2023 - Present", "Acme Pay"]);
});

test("a change of type style at a space ends a piece of a heading, but not of a bullet", () => {
  const heading = [run("Teaching Assistant", 46, 700, { style: "bold" }), run(" ", 136, 700), run("State University", 139, 700, { style: "italic" })];
  assert.deepEqual(pageText(heading), ["Teaching Assistant\tState University"]);
  // "Languages:" in bold, then its list: no space between the two, so no tab.
  assert.deepEqual(pageText([run("Languages", 46, 700, { style: "bold" }), run(": Go, Python", 91, 700)]), ["Languages: Go, Python"]);
  const bullet = [run("Led", 62, 680, { style: "bold" }), run(" ", 77, 680), run("the move of 40 services.", 80, 680)];
  assert.deepEqual(pageText(bullet, [dot(62, 680)]), ["• Led the move of 40 services."]);
});

test("a dot drawn before a line makes it a bullet, and a bullet's wrapped line joins it", () => {
  const lines = pageText(
    [
      run("Built a retry service in Go that cut failed card payments by 25%, with a dashboard the support", 62, 662),
      run("team checks before every release.", 62, 651),
      run("Led the move of 40 services to Kubernetes.", 62, 639),
      run("Engineer", 46, 625),
    ],
    [dot(62, 662), dot(62, 639)],
  );
  assert.deepEqual(lines, [
    "• Built a retry service in Go that cut failed card payments by 25%, with a dashboard the support team checks before every release.",
    "• Led the move of 40 services to Kubernetes.",
    "Engineer",
  ]);
});

test("a shape as big as an icon, or far from the words, is no bullet", () => {
  const icon: Mark = { left: 40, right: 46.4, bottom: 700, top: 704.8 };
  assert.deepEqual(pageText([run("test@example.com", 50, 700)], [icon]), ["test@example.com"]);
  assert.deepEqual(pageText([run("Remote", 62, 700)], [dot(20, 700)]), ["Remote"]);
});

test("a bullet written as a character reads as one, whatever the character, and its wrapped line joins it", () => {
  const lines = pageText([
    run("•", 50, 700),
    run("Built a fraud model in Python that caught 3x more bad", 62, 700),
    run("charges in a quarter.", 62, 688),
    run("\uf0b7 Wrote the on-call guide.", 50, 676),
    run("– Moved reporting jobs to Airflow.", 50, 664),
  ]);
  assert.deepEqual(lines, ["• Built a fraud model in Python that caught 3x more bad charges in a quarter.", "• Wrote the on-call guide.", "• Moved reporting jobs to Airflow."]);
});

test("a paragraph's line that ran out of room joins the next; a short line does not", () => {
  // The dates on the right of a heading line show where the column ends.
  const lines = pageText([
    run("Data Scientist", 46, 720),
    run("Feb 2022 - Present", 456, 720),
    run("Machine learning engineer with a background in payments. I build models that people can check and", 46, 700),
    run("tools that keep them honest.", 46, 688),
    run("GPA: 3.8/4.0", 46, 660),
    run("Relevant coursework: Databases", 46, 648),
  ]);
  assert.deepEqual(lines, [
    "Data Scientist\tFeb 2022 - Present",
    "Machine learning engineer with a background in payments. I build models that people can check and tools that keep them honest.",
    "GPA: 3.8/4.0",
    "Relevant coursework: Databases",
  ]);
});

test("a word printed with wide letter spacing is one word again", () => {
  assert.deepEqual(pageText([run("S U M M A R Y", 46, 700)]), ["SUMMARY"]);
  assert.deepEqual(pageText([run("E D U C AT I O N", 46, 700)]), ["EDUCATION"]);
  assert.deepEqual(pageText([run("Go, C, R and Python", 46, 700)]), ["Go, C, R and Python"]);
});

test("a second column, printed after the first, is not mixed into it", () => {
  const lines = pageText([run("Skills", 36, 700), run("Go, Python", 36, 688), run("Experience", 200, 700), run("Staff Engineer", 200, 688)]);
  assert.deepEqual(lines, ["Skills", "Go, Python", "Experience", "Staff Engineer"]);
});

test("a font's name gives its style", () => {
  assert.equal(fontStyle("AAAAAA+TimesNewRomanPS-BoldMT"), "bold");
  assert.equal(fontStyle("FAAAAA+TimesNewRomanPS-ItalicMT"), "italic");
  assert.equal(fontStyle("Inter-SemiBoldItalic"), "bold italic");
  assert.equal(fontStyle("CMBX10"), "bold");
  assert.equal(fontStyle("Helvetica"), "");
});

test("the small shapes a page paints are found where the page puts them, through its transforms", () => {
  const ops: DrawingOps = { save: 1, restore: 2, transform: 3, paintFormXObjectBegin: 4, paintFormXObjectEnd: 5, constructPath: 6, fill: 7, eoFill: 8, fillStroke: 9, eoFillStroke: 10, stroke: 11, closeStroke: 12 };
  // As Chromium prints: the page flipped and scaled, then a scale; a disc 4 units across, and a ruled line.
  const fn = [ops.transform, ops.save, ops.transform, ops.constructPath, ops.constructPath, ops.restore, ops.constructPath];
  const args = [[0.24, 0, 0, -0.24, 0, 792], null, [3.125, 0, 0, 3.125, 150, 125], [ops.fill, [], [21, 128, 25, 132]], [ops.fill, [], [0, 85, 720, 86]], null, [ops.fill, [], [21, 128, 25, 132]]];
  const marks = smallMarks(fn, args, ops);
  assert.equal(marks.length, 1, "the ruled line is no mark, and the last disc is drawn at a scale too small to count");
  const [mark] = marks;
  assert.ok(Math.abs(mark!.left - 51.75) < 0.01 && Math.abs(mark!.right - 54.75) < 0.01, JSON.stringify(mark));
  assert.ok(Math.abs(mark!.bottom - 663) < 0.01 && Math.abs(mark!.top - 666) < 0.01, JSON.stringify(mark));
});
