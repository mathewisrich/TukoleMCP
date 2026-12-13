import type { z } from "zod";
import type { FormBrowser } from "../../browser/form-browser.ts";
import type { FindLive, ReadLink, ReadPosting } from "../../jobs/finder.ts";
import type { PeopleDeps } from "../../outreach/people.ts";
import type { Profile } from "../../store/facts.ts";
import type { Home } from "../../store/home.ts";
import type { Store } from "../../store/store.ts";

/** What a tool may use while it runs. Everything is on this machine; nothing runs in the background. */
export interface ToolContext {
  home: Home;
  store: Store;
  env?: NodeJS.ProcessEnv;
  /** The facts file, read afresh for each call, so the user's edits count at once. */
  profile: () => Promise<Profile>;
  findLive: FindLive;
  readPosting: ReadPosting;
  readLink: ReadLink;
  people: PeopleDeps;
  browser: FormBrowser;
  /** A choice made in the local tab takes the same turn as a form tool. */
  inFormTurn: <T>(work: () => Promise<T>) => Promise<T>;
  /** The names of the web search services a key is set for. Never the keys. */
  searchServices: string[];
  /** Tukole was started as its Claude Desktop extension, whose settings in Claude hold the optional keys. */
  extension: boolean;
  /** The form state each job's filled form was in when its result was last shown to the user, by job id. */
  shown: Map<number, number>;
  /**
   * The lines import_profile read in this session, from pasted text or a file, shown or not. A link or web address
   * the model writes may not carry them (checkChosenAddress, in shared.ts).
   */
  importedLines: Set<string>;
  progress: (message: string) => Promise<void>;
  signal: AbortSignal;
  now: () => Date;
  /** The user's own confirm box, where their app can show one. Never the only check (apply.ts). */
  confirm: Confirm;
}

/** A box the user's app shows them (MCP form elicitation), asked by throwing AskTheUser. */
export interface Confirm {
  /** The app declared it can show the user a form. */
  canAsk: boolean;
  /** The user's answer to a box whose name starts with prefix, carried by this call when the app asked them; "missing" when not. */
  answer: (prefix: string) => { kind: "missing" } | { kind: "answered"; key: string; accepted: boolean; content: Record<string, unknown> };
  /** The boxes asked in this session and not yet answered: what each covered, and when it was asked. */
  pending: Map<string, { covers: string; at: number }>;
}

/**
 * What a tool does, told to the client so it can decide when to ask the user first. Every tool gives all four, so
 * no client has to fall back on its own guess.
 */
export interface ToolHints {
  /** It changes nothing in the user's folder or anywhere else. */
  readOnlyHint: boolean;
  /** It can send something or overwrite the user's data. When false, any change it makes only adds. */
  destructiveHint: boolean;
  /** Calling it again with the same input changes nothing more. */
  idempotentHint: boolean;
  /** It reaches past this computer: job boards, web pages, forms, web search, or the browser download. */
  openWorldHint: boolean;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodObject;
  /** The shape of the result, for the tools that answer with data. Their result also goes out as structuredContent. */
  outputSchema?: z.ZodObject;
  annotations: ToolHints;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<Record<string, unknown>>;
}

/** A tool, with its arguments typed by its input schema and, when it has an output schema, its result typed by that. */
export function tool<I extends z.ZodObject, O extends z.ZodObject | undefined = undefined>(definition: {
  name: string;
  title: string;
  description: string;
  inputSchema: I;
  outputSchema?: O;
  annotations: ToolHints;
  run: (args: z.infer<I>, ctx: ToolContext) => Promise<O extends z.ZodObject ? z.infer<O> : Record<string, unknown>>;
}): Tool {
  return definition as unknown as Tool;
}
