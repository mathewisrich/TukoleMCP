import { USER_AGENT } from "../jobs/feeds/http.ts";

/**
 * Web search through services the user has a key for. Each has a free monthly
 * allowance; they are tried in order, and one that says it is out of searches
 * is rested for an hour so the next is used. Keys come from the environment
 * the MCP client starts Tukole with, go only to their own service, and are
 * never logged or returned.
 */

export interface SearchResult {
  title: string;
  url: string;
}

export interface SearchKeys {
  tavily: string | null;
  exa: string | null;
}

/** One web search, through the services a key is given for; `domains` limits it to those sites. Null when none could take it. */
export type WebSearchFn = (query: string, signal: AbortSignal, domains?: readonly string[]) => Promise<{ provider: string; results: SearchResult[] } | null>;

interface Provider {
  name: string;
  /** `domains`, when given, limits results to pages on those sites. */
  search(query: string, signal: AbortSignal, domains?: readonly string[]): Promise<SearchResult[]>;
}

const TIMEOUT_MS = 20_000;
const REST_MS = 3_600_000;
const MAX_RESULTS = 10;

class OutOfSearches extends Error {}

async function post(url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": USER_AGENT, ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  // 401/403: the key is not accepted. 402/429/432/433: the allowance or the rate is used up.
  if ([401, 402, 403, 429, 432, 433].includes(response.status)) throw new OutOfSearches(`answered ${response.status}`);
  if (!response.ok) throw new Error(`answered ${response.status}`);
  return response.json();
}

const results = (list: unknown): SearchResult[] =>
  (Array.isArray(list) ? list : [])
    .map((r) => ({ title: String((r as { title?: unknown }).title ?? ""), url: String((r as { url?: unknown }).url ?? "") }))
    .filter((r) => /^https?:\/\//.test(r.url));

function tavily(key: string): Provider {
  return {
    name: "tavily",
    async search(query, signal, domains) {
      const body = await post(
        "https://api.tavily.com/search",
        { authorization: `Bearer ${key}` },
        { query, max_results: MAX_RESULTS, search_depth: "basic", ...(domains && domains.length > 0 ? { include_domains: [...domains] } : {}) },
        signal,
      );
      return results((body as { results?: unknown }).results);
    },
  };
}

function exa(key: string): Provider {
  return {
    name: "exa",
    async search(query, signal, domains) {
      const body = await post("https://api.exa.ai/search", { "x-api-key": key }, { query, numResults: MAX_RESULTS, ...(domains && domains.length > 0 ? { includeDomains: [...domains] } : {}) }, signal);
      return results((body as { results?: unknown }).results);
    },
  };
}

export class WebSearch {
  private readonly providers: Provider[];
  private readonly restingUntil = new Map<string, number>();

  constructor(keys: SearchKeys) {
    this.providers = [keys.tavily ? tavily(keys.tavily) : null, keys.exa ? exa(keys.exa) : null].filter((p): p is Provider => p !== null);
  }

  /** The services a key is saved for, in the order they are tried. */
  get names(): string[] {
    return this.providers.map((p) => p.name);
  }

  /**
   * Runs one search on the first service that can take it. Returns null when
   * no key is saved or every service is resting, so the caller can fall back.
   */
  async search(query: string, signal: AbortSignal, domains?: readonly string[]): Promise<{ provider: string; results: SearchResult[] } | null> {
    for (const provider of this.providers) {
      if ((this.restingUntil.get(provider.name) ?? 0) > Date.now()) continue;
      try {
        return { provider: provider.name, results: await provider.search(query, signal, domains) };
      } catch (err) {
        if (signal.aborted) throw err;
        // Out of searches, or a passing fault: rest it and try the next one.
        this.restingUntil.set(provider.name, Date.now() + (err instanceof OutOfSearches ? REST_MS : 60_000));
      }
    }
    return null;
  }
}
