/**
 * Adding Tukole to an app's settings file, or taking it out, without touching anything else in it. Each function
 * takes the file's text (null when there is no file) and gives the new text, or says why it will not edit the file.
 * A file it cannot read for certain, such as JSON with comments, is left alone: the user gets the lines to add by
 * hand instead of a file Tukole might have broken.
 */

export type Edit =
  | { kind: "unchanged" }
  /** `empty`, on a removal: the file is left holding nothing but an empty server list (or nothing), so it can go. */
  | { kind: "changed"; text: string; was: "added" | "updated" | "removed"; empty?: true }
  | { kind: "unreadable"; why: string };

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const eolOf = (text: string): string => (text.includes("\r\n") ? "\r\n" : "\n");

/**
 * Whether every number in a JSON text would be written back the same. A number past 2^53 loses digits, and "1.0"
 * comes back as "1": a file holding one is left alone, so only Tukole's own entry ever changes.
 */
function numbersKeep(text: string): boolean {
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      const token = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i))?.[0] ?? c;
      if (String(Number(token)) !== token) return false;
      i += token.length - 1;
    }
  }
  return true;
}

/** The server list in a JSON settings file, and the whole file, or why it cannot be edited. */
function readJson(text: string | null, key: string): { file: Json; servers: Json } | { why: string } {
  let file: unknown = {};
  if (text !== null && text.trim() !== "") {
    try {
      file = JSON.parse(text);
    } catch {
      return { why: "it is not plain JSON (it may have comments in it)" };
    }
    if (!numbersKeep(text)) return { why: "it has a number Tukole could not write back exactly (a very large one, or one written like 1.0)" };
  }
  if (!isObject(file)) return { why: "it does not hold a { } object" };
  const servers = file[key] ?? {};
  if (!isObject(servers)) return { why: `its "${key}" is not a { } object` };
  return { file, servers };
}

/** The file written back with the indent it had (two spaces for a new one), its line endings and a final newline. */
function writeJson(file: Json, before: string | null): string {
  const indent = before?.match(/^([ \t]+)"/m)?.[1] ?? "  ";
  const text = `${JSON.stringify(file, null, indent)}\n`;
  return before !== null && eolOf(before) === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
}

/**
 * Sets one server in a JSON settings file. Fields of an existing entry that `entry` does not name, such as the
 * user's own env settings, are kept.
 */
export function setJsonServer(text: string | null, key: string, name: string, entry: Json): Edit {
  const read = readJson(text, key);
  if ("why" in read) return { kind: "unreadable", why: read.why };
  const { file, servers } = read;
  const existing = servers[name];
  const next = isObject(existing) ? { ...existing, ...entry } : entry;
  if (JSON.stringify(existing) === JSON.stringify(next)) return { kind: "unchanged" };
  file[key] = { ...servers, [name]: next };
  return { kind: "changed", text: writeJson(file, text), was: existing === undefined ? "added" : "updated" };
}

/** Takes one server out of a JSON settings file. */
export function removeJsonServer(text: string | null, key: string, name: string): Edit {
  const read = readJson(text, key);
  if ("why" in read) return { kind: "unreadable", why: read.why };
  const { file, servers } = read;
  if (!(name in servers)) return { kind: "unchanged" };
  const { [name]: _removed, ...rest } = servers;
  file[key] = rest;
  const empty = Object.keys(rest).length === 0 && Object.keys(file).length === 1;
  return { kind: "changed", text: writeJson(file, text), was: "removed", ...(empty ? { empty } : {}) };
}

/** One server's entry in a JSON settings file, or undefined. */
export function jsonServer(text: string | null, key: string, name: string): Json | undefined {
  const read = readJson(text, key);
  if ("why" in read) return undefined;
  const entry = read.servers[name];
  return isObject(entry) ? entry : undefined;
}

// TOML, for Codex's config.toml. Only the [mcp_servers.<name>] table and its sub-tables are read or written; every
// other line stays exactly as it was.

const tomlValue = (value: string | number | string[]): string =>
  Array.isArray(value) ? `[${value.map((v) => JSON.stringify(v)).join(", ")}]` : typeof value === "string" ? JSON.stringify(value) : String(value);

/** A dotted name with its spaces and quotes taken out: `mcp_servers . "tukole"` is `mcp_servers.tukole`. */
const dotted = (name: string): string => name.replace(/\s*\.\s*/g, ".").replace(/["']/g, "").trim();

/** The table a header line opens, as a dotted name, or null when the line is not a header. */
const header = (line: string): string | null => {
  const found = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/)?.[1];
  return found === undefined ? null : dotted(found);
};

/** The key a line sets, as a dotted name, or undefined. */
const keyOf = (line: string): string | undefined => {
  const found = line.match(/^\s*([A-Za-z0-9_\-."' ]+?)\s*=/)?.[1];
  return found === undefined ? undefined : dotted(found);
};

interface Range {
  start: number;
  /** One past the last line: the next table's header, or the end of the file. */
  end: number;
}

interface TomlLines {
  lines: string[];
  eol: string;
  /** The server's own table, or null when it has none. */
  table: Range | null;
  /** Its sub-tables, such as [mcp_servers.<name>.env]. */
  subTables: Range[];
}

function readToml(text: string | null, name: string): TomlLines | { why: string } {
  const eol = eolOf(text ?? "");
  const lines = text === null || text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  const own = `mcp_servers.${name}`;
  const ours = (full: string): boolean => full === own || full.startsWith(`${own}.`);
  let table: Range | null = null;
  const subTables: Range[] = [];
  let current: Range | null = null;
  let section = "";
  for (let i = 0; i < lines.length; i++) {
    const opened = header(lines[i]!);
    if (opened !== null) {
      if (current) current.end = i;
      section = opened;
      current = ours(opened) ? { start: i, end: lines.length } : null;
      if (current && opened === own) table = current;
      else if (current) subTables.push(current);
      continue;
    }
    // The server written any other way, with dotted keys or as an inline table, is not edited line by line.
    const key = keyOf(lines[i]!);
    if (key !== undefined && current === null && ours(section ? `${section}.${key}` : key)) return { why: `it sets up ${name} in a way this tool does not edit` };
  }
  return { lines, eol, table, subTables };
}

const joinLines = (lines: string[], eol: string): string => (lines.length === 0 ? "" : `${lines.join(eol)}${eol}`);
const line = (key: string, value: string | number | string[]): string => `${key} = ${tomlValue(value)}`;

/** A server's table as TOML lines: the header, then one line per value. */
export const tomlTable = (name: string, values: Readonly<Record<string, string | number | string[]>>): string[] => [
  `[mcp_servers.${name}]`,
  ...Object.entries(values).map(([k, v]) => line(k, v)),
];

/**
 * Sets one server's table in a TOML settings file. `values` are always set; `defaults` only where the table has no
 * value of its own, so a user's own time limits stay. Sub-tables such as its env are left as they are.
 */
export function setTomlServer(text: string | null, name: string, values: Readonly<Record<string, string | string[]>>, defaults: Readonly<Record<string, number>>): Edit {
  const read = readToml(text, name);
  if ("why" in read) return { kind: "unreadable", why: read.why };
  const { lines, eol, table } = read;
  if (table === null) {
    const block = tomlTable(name, { ...values, ...defaults });
    const before = lines.length > 0 && lines.at(-1)!.trim() !== "" ? [...lines, ""] : lines;
    return { kind: "changed", text: joinLines([...before, ...block], eol), was: "added" };
  }
  const body = lines.slice(table.start + 1, table.end);
  for (const row of body) {
    const key = keyOf(row);
    // A value that runs over several lines cannot be swapped safely.
    if (key !== undefined && key in values && !/=\s*("[^"]*"|\[.*\])\s*(#.*)?$/.test(row)) return { kind: "unreadable", why: `its ${key} for ${name} runs over several lines` };
  }
  const has = new Set(body.map(keyOf));
  const updated = body.map((row) => {
    const key = keyOf(row);
    return key !== undefined && key in values ? line(key, values[key]!) : row;
  });
  // New values go right under the header, new defaults after the table's last line that says something.
  let last = updated.length;
  while (last > 0 && updated[last - 1]!.trim() === "") last--;
  const newBody = [
    ...Object.entries(values).filter(([k]) => !has.has(k)).map(([k, v]) => line(k, v)),
    ...updated.slice(0, last),
    ...Object.entries(defaults).filter(([k]) => !has.has(k)).map(([k, v]) => line(k, v)),
    ...updated.slice(last),
  ];
  const next = joinLines([...lines.slice(0, table.start + 1), ...newBody, ...lines.slice(table.end)], eol);
  return next === joinLines(lines, eol) ? { kind: "unchanged" } : { kind: "changed", text: next, was: "updated" };
}

/** Takes one server's table, and its sub-tables, out of a TOML settings file. */
export function removeTomlServer(text: string | null, name: string): Edit {
  const read = readToml(text, name);
  if ("why" in read) return { kind: "unreadable", why: read.why };
  const { eol, table, subTables } = read;
  const lines = [...read.lines];
  const parts = [...(table ? [table] : []), ...subTables].sort((a, b) => b.start - a.start);
  if (parts.length === 0) return { kind: "unchanged" };
  for (const { start, end } of parts) {
    // A table at the end of the file takes the blank line before it along, so the file does not end in one.
    const from = end >= lines.length && start > 0 && lines[start - 1]!.trim() === "" ? start - 1 : start;
    lines.splice(from, end - from);
  }
  const empty = lines.every((l) => l.trim() === "");
  return { kind: "changed", text: joinLines(lines, eol), was: "removed", ...(empty ? { empty } : {}) };
}
