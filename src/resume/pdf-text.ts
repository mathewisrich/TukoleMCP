/**
 * A PDF's text as it is laid out on the page, read from where each piece sits. A PDF has no lines, bullets or
 * columns of its own: only pieces of text placed at points, and shapes drawn around them. This puts the pieces back
 * into printed lines and writes down what the layout shows:
 *
 * - a wide gap between two pieces of one line (a job title on the left, its dates on the right) is a tab;
 * - so is a change of type style at a space ("Senior Engineer" in bold, then "Acme Pay"), on a line that is no bullet;
 * - a list bullet is "• " at the start of its line, whether the PDF holds it as a character or draws it as a dot,
 *   which is how a browser prints a CSS list;
 * - a bullet that wraps onto a second line is one line again, when the second line starts where its words did, and
 *   so is a paragraph's line that ends only because the next word did not fit;
 * - a word printed with wide letter spacing ("S U M M A R Y") is one word again.
 *
 * Nothing else is added and no word changes: every line is the PDF's own text.
 */

/** A piece of text where the PDF puts it, in points from the page's bottom left. */
export interface TextRun {
  text: string;
  /** Where the text starts, and its baseline. */
  x: number;
  y: number;
  width: number;
  /** The font size. */
  size: number;
  /** "bold", "italic", "bold italic" or "", as the font's name says. */
  style: string;
}

/** The box of a small shape the page draws, such as a list bullet's dot. */
export interface Mark {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

interface Line {
  /** Its pieces, spaces left out, in the order they are printed. */
  runs: TextRun[];
  text: string;
  y: number;
  end: number;
  size: number;
  bullet: boolean;
  /** Where the words start: after the bullet, on a bullet's line. */
  textX: number;
}

/** A gap at least this many font sizes wide between two pieces of one line separates them, as a tab would. */
const WIDE_GAP = 1;
/** A bullet written as a character: dots, squares, arrows and ticks, the Symbol and Wingdings dots, and dashes. */
const BULLET_CHARACTER = /^(?:[•●▪■◦‣⁃∙○□➢➤►▸▹✓✔\uf0a7\uf0b7\uf076\uf0d8\uf0fc]\s*|[-–—*·]\s+)/u;

/** The style a font's name gives: "TimesNewRomanPS-BoldMT" is bold, and so is LaTeX's CMBX. */
export function fontStyle(fontName: string): string {
  const bold = /bold|black|heavy|semibold|demi|cmbx/i.test(fontName);
  const italic = /italic|oblique|cmti/i.test(fontName);
  return [bold ? "bold" : "", italic ? "italic" : ""].filter(Boolean).join(" ");
}

/**
 * One page's text, one printed line to a line. Pieces are taken in the PDF's own order, which is the order the page
 * was written in: a second column comes after the first, not mixed into it line by line.
 */
export function pageText(runs: readonly TextRun[], marks: readonly Mark[] = []): string[] {
  const lines: Line[] = [];
  let line: Line | null = null;
  let spaced = false;
  for (const run of runs) {
    if (run.text.trim() === "") {
      // A space can come as a piece of its own, with a width that means nothing.
      if (run.text !== "") spaced = true;
      continue;
    }
    const text = unspaced(run.text);
    if (line === null || Math.abs(run.y - line.y) > 0.35 * Math.max(run.size, line.size) || run.x < line.end - 0.5 * run.size) {
      line = { runs: [run], text, y: run.y, end: run.x + run.width, size: run.size, bullet: false, textX: run.x };
      lines.push(line);
      spaced = false;
      continue;
    }
    const before = line.runs.at(-1)!;
    const gap = run.x - line.end;
    const space = spaced || /\s$/.test(line.text) || /^\s/.test(text) || gap > 0.2 * run.size;
    const separator = gap >= WIDE_GAP * Math.min(run.size, line.size) || (space && run.style !== before.style) ? "\t" : space ? " " : "";
    line.text = separator === "" ? line.text + text : `${line.text.trimEnd()}${separator}${text.trimStart()}`;
    line.runs.push(run);
    line.end = run.x + run.width;
    line.size = Math.max(line.size, run.size);
    spaced = false;
  }
  for (const l of lines) markBullet(l, marks);
  // On a bullet's line a gap or a change of style is only emphasis, so it reads as a space.
  return joinWrapped(lines).map((l) => (l.bullet ? `• ${l.text.replace(/\s*\t\s*/g, " ")}` : l.text));
}

/** Marks a line as a bullet when it starts with a bullet's character, or when a small dot is drawn just before it. */
function markBullet(line: Line, marks: readonly Mark[]): void {
  const first = line.runs[0]!;
  const own = BULLET_CHARACTER.exec(line.text);
  if (own) {
    const words = line.text.slice(own[0].length).trimStart();
    if (words === "") return;
    // The words start at the next piece when the bullet is a piece of its own, or about where the characters say.
    const second = line.runs[1];
    line.textX = first.text.trim().length <= own[0].trim().length && second ? second.x : first.x + (first.width * own[0].length) / first.text.length;
    line.text = words;
    line.bullet = true;
    return;
  }
  // A browser prints a CSS list's bullet as a drawn dot or square, a little before the words and about as high as
  // their middle.
  line.bullet = marks.some((m) => {
    const middle = (m.top + m.bottom) / 2;
    return (
      m.top - m.bottom <= 0.45 * line.size &&
      m.right <= first.x + 0.5 &&
      first.x - m.right <= 3 * line.size &&
      middle >= first.y - 0.2 * line.size &&
      middle <= first.y + 0.8 * line.size
    );
  });
}

/**
 * pdf.js writes a word printed with wide letter spacing with a space between its letters ("S U M M A R Y"; a kerned
 * pair can stay together, "E D U C AT I O N"). Such a piece is one word again.
 */
function unspaced(text: string): string {
  const parts = text.trim().split(" ");
  const letters = parts.filter((p) => p.length === 1).length;
  return parts.length >= 4 && parts.every((p) => p.length > 0 && p.length <= 2) && letters >= 0.75 * parts.length ? text.replace(/(?<=\S) (?=\S)/g, "") : text;
}

/** One line follows another as the next printed line: lower on the page by about one line, in about the same size. */
const nextLine = (last: Line, line: Line, sizes: number): boolean =>
  Math.abs(line.size - last.size) <= sizes && last.y - line.y > 0 && last.y - line.y <= 1.6 * line.size;

/**
 * Lines that are one line of text printed over two, joined again. A bullet's wrapped line starts where the bullet's
 * words do. A paragraph's line ended only because the next word did not fit: in a column at least twenty letters
 * wide, it runs so close to the column's right edge that the next line's first word would have passed it.
 */
function joinWrapped(lines: readonly Line[]): Line[] {
  const startX = (line: Line): number => line.runs[0]!.x;
  const rightEdge = (x: number): number => Math.max(...lines.filter((l) => Math.abs(startX(l) - x) <= 1.5).map((l) => l.end));
  const firstWordWidth = (line: Line): number => {
    const run = line.runs[0]!;
    const word = run.text.trimStart().split(/\s/)[0] ?? "";
    return (run.width * word.length) / Math.max(run.text.length, 1);
  };
  const out: Line[] = [];
  let last: Line | null = null;
  for (const line of lines) {
    const x = startX(line);
    const wrapsBullet = last !== null && last.bullet && !line.bullet && Math.abs(x - last.textX) <= Math.max(1.5, 0.2 * line.size) && nextLine(last, line, 0.6);
    const wrapsParagraph =
      last !== null &&
      !last.bullet &&
      !line.bullet &&
      !last.text.includes("\t") &&
      !line.text.includes("\t") &&
      Math.abs(x - startX(last)) <= 1.5 &&
      last.runs.at(-1)!.style === line.runs[0]!.style &&
      nextLine(last, line, 0.3) &&
      rightEdge(x) - x >= 20 * line.size &&
      last.end + 0.3 * line.size + firstWordWidth(line) > rightEdge(x);
    if (last !== null && (wrapsBullet || wrapsParagraph)) {
      // A line broken after a hyphen ("double-", then "entry") joins without a space.
      last.text += /\p{L}-$/u.test(last.text) ? line.text.trim() : ` ${line.text.trim()}`;
      last.runs.push(...line.runs);
      last.y = line.y;
      last.end = line.end;
      continue;
    }
    out.push(line);
    last = line;
  }
  return out;
}

/** The pdf.js drawing step codes that smallMarks reads (pdf.js's OPS). */
export interface DrawingOps {
  save: number;
  restore: number;
  transform: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  constructPath: number;
  fill: number;
  eoFill: number;
  fillStroke: number;
  eoFillStroke: number;
  stroke: number;
  closeStroke: number;
}

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** m after n: the matrix that applies n first, then m. */
const multiply = (m: Matrix, n: readonly number[]): Matrix => {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = n;
  return [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
};

/**
 * The small, roughly square shapes a page paints, in page points: the dots and squares a browser prints for a list's
 * bullets. Read from the page's drawing steps (pdf.js's operator list); nothing is drawn.
 */
export function smallMarks(fnArray: readonly number[], argsArray: readonly unknown[], ops: DrawingOps): Mark[] {
  const painted = new Set([ops.fill, ops.eoFill, ops.fillStroke, ops.eoFillStroke, ops.stroke, ops.closeStroke]);
  const marks: Mark[] = [];
  const saved: Matrix[] = [];
  let ctm: Matrix = IDENTITY;
  fnArray.forEach((fn, i) => {
    const args = argsArray[i] as unknown[] | null;
    if (fn === ops.save) saved.push(ctm);
    else if (fn === ops.restore || fn === ops.paintFormXObjectEnd) ctm = saved.pop() ?? IDENTITY;
    else if (fn === ops.transform && args) ctm = multiply(ctm, args as number[]);
    else if (fn === ops.paintFormXObjectBegin) {
      saved.push(ctm);
      if (Array.isArray(args?.[0])) ctm = multiply(ctm, args[0] as number[]);
    } else if (fn === ops.constructPath && args && painted.has(args[0] as number)) {
      // pdf.js gives each path with its paint step and its bounds: [paint, path, [minX, minY, maxX, maxY]].
      const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = Array.from((args[2] as ArrayLike<number> | undefined) ?? []);
      const corners = [
        [x0, y0],
        [x1, y1],
        [x0, y1],
        [x1, y0],
      ].map(([x = 0, y = 0]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]] as const);
      const xs = corners.map(([x]) => x);
      const ys = corners.map(([, y]) => y);
      const mark: Mark = { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) };
      const width = mark.right - mark.left;
      const height = mark.top - mark.bottom;
      if (width >= 1 && height >= 1 && width <= 8 && height <= 8 && width / height >= 0.6 && width / height <= 1.6) marks.push(mark);
    }
  });
  return marks;
}
