import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";

/**
 * A small cache on the user's own machine, so asking twice in a few minutes
 * does not read every board twice. It holds public data only: board lists,
 * posting texts, search results. Each entry has a time to live; the whole
 * cache can be wiped at any time. Tukole keeps no central store of jobs.
 *
 * Entries are gzipped JSON, one file each, named by a hash of their key, so
 * nothing in a file name says what was searched for.
 */

/** "none": a board that answered that it is not there. Kept a shorter time, in case it was a passing fault. */
export type CacheKind = "board" | "none" | "text" | "search" | "listing";

/** How long each kind of entry is trusted. A board's list changes within hours; a posting's text rarely does. */
export const CACHE_TTL_MS: Readonly<Record<CacheKind, number>> = {
  board: 30 * 60_000,
  none: 20 * 60_000,
  text: 24 * 60 * 60_000,
  search: 6 * 60 * 60_000,
  listing: 15 * 60_000,
};

/** The most files, and bytes, kept; past either the oldest go. */
const MAX_FILES = 5000;
const MAX_BYTES = 200 * 1024 * 1024;
const SWEEP_EVERY_WRITES = 200;

const zip = promisify(gzip);
const unzip = promisify(gunzip);
const FILE = /^(board|none|text|search|listing)-[0-9a-f]{32}\.json\.gz(?:\.\d+\.\d+\.tmp)?$/;

interface Entry<T> {
  at: number;
  key: string;
  value: T;
}

export class LiveCache {
  readonly dir: string;
  private readonly now: () => number;
  /** False: entries are written but never read back (a search asked to read everything again). */
  private readonly reads: boolean;
  private writes = 0;
  private swept = false;

  constructor(dir: string, options: { now?: () => number; reads?: boolean } = {}) {
    this.dir = dir;
    this.now = options.now ?? Date.now;
    this.reads = options.reads ?? true;
  }

  private file(kind: CacheKind, key: string): string {
    return path.join(this.dir, `${kind}-${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json.gz`);
  }

  /** The value saved under this key, or null when there is none or it is too old. */
  async get<T>(kind: CacheKind, key: string): Promise<T | null> {
    if (!this.swept) {
      this.swept = true;
      void this.sweep().catch(() => undefined);
    }
    if (!this.reads) return null;
    try {
      const entry = JSON.parse((await unzip(await readFile(this.file(kind, key)))).toString("utf8")) as Entry<T>;
      if (entry.key !== key || this.now() - entry.at > CACHE_TTL_MS[kind]) return null;
      return entry.value;
    } catch {
      return null;
    }
  }

  async set<T>(kind: CacheKind, key: string, value: T): Promise<void> {
    try {
      await mkdir(this.dir, { recursive: true });
      const file = this.file(kind, key);
      const tmp = `${file}.${process.pid}.${this.writes}.tmp`;
      await writeFile(tmp, await zip(JSON.stringify({ at: this.now(), key, value } satisfies Entry<T>)));
      await rename(tmp, file);
      if (++this.writes % SWEEP_EVERY_WRITES === 0) await this.sweep();
    } catch {
      // A cache that cannot be written is only slower, never wrong.
    }
  }

  /** Removes every entry. Returns how many files were removed. Files the cache did not write are left alone. */
  async wipe(): Promise<number> {
    return wipeCache(this.dir);
  }

  /** Removes entries past their time to live, and the oldest when there are too many or they take too much room. */
  async sweep(): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return 0;
    }
    const files: { name: string; at: number; size: number }[] = [];
    let removed = 0;
    for (const name of names) {
      const kind = FILE.exec(name)?.[1] as CacheKind | undefined;
      if (!kind) continue;
      const full = path.join(this.dir, name);
      const info = await stat(full).catch(() => null);
      if (!info) continue;
      // A half-written file is left a minute, in case its write is still going.
      if (this.now() - info.mtimeMs > (name.endsWith(".tmp") ? 60_000 : CACHE_TTL_MS[kind])) {
        await rm(full, { force: true });
        removed++;
      } else if (!name.endsWith(".tmp")) {
        files.push({ name: full, at: info.mtimeMs, size: info.size });
      }
    }
    files.sort((a, b) => b.at - a.at);
    let bytes = 0;
    for (const [i, file] of files.entries()) {
      bytes += file.size;
      if (i >= MAX_FILES || bytes > MAX_BYTES) {
        await rm(file.name, { force: true });
        removed++;
      }
    }
    return removed;
  }
}

/** Removes every cache entry in a folder. Returns how many files were removed. Other files are left alone. */
export async function wipeCache(dir: string): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!FILE.test(name)) continue;
    await rm(path.join(dir, name), { force: true });
    removed++;
  }
  return removed;
}
