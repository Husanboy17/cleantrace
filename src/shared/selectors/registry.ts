import { z } from 'zod';
import bundledJson from './defaultSelectors.json';
import { SelectorConfigSchema, type SelectorConfig } from './schema';
import type { KeyValueStorage } from '../utils/storage';
import { toErrorMessage } from '../utils/errors';

export const SELECTOR_CACHE_KEY = 'selectorConfig.cache';
export const SELECTOR_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_REMOTE_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 10_000;

export const BUNDLED_SELECTORS: SelectorConfig = SelectorConfigSchema.parse(bundledJson);

const CacheSchema = z.object({ config: z.unknown(), fetchedAt: z.number().int().nonnegative() }).strict();

export type SelectorSource = 'bundled' | 'cache' | 'remote';
export type RefreshResult = { ok: true; version: number } | { ok: false; reason: string };

export interface SelectorRegistryOptions {
  storage: KeyValueStorage;
  /** Read-only HTTPS JSON endpoint; refresh is disabled when null. */
  endpoint?: string | null;
  fetchFn?: typeof fetch;
  now?: () => number;
  bundled?: SelectorConfig;
}

export class SelectorRegistry {
  private config: SelectorConfig;
  private source: SelectorSource = 'bundled';
  private lastFetchedAt: number | null = null;
  private readonly bundled: SelectorConfig;
  private readonly storage: KeyValueStorage;
  private readonly endpoint: string | null;
  private readonly fetchFn: typeof fetch | null;
  private readonly now: () => number;

  constructor(options: SelectorRegistryOptions) {
    this.bundled = options.bundled ?? BUNDLED_SELECTORS;
    this.config = this.bundled;
    this.storage = options.storage;
    this.endpoint = options.endpoint ?? null;
    this.fetchFn = options.fetchFn ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    this.now = options.now ?? Date.now;
  }

  get current(): SelectorConfig {
    return this.config;
  }

  get isEndpointConfigured(): boolean {
    return this.endpoint !== null;
  }

  get currentSource(): SelectorSource {
    return this.source;
  }

  /** Applies a valid cached config that is not older than the bundled one; anything else keeps the bundled defaults. */
  async loadCached(): Promise<SelectorSource> {
    try {
      const cache = CacheSchema.safeParse(await this.storage.get(SELECTOR_CACHE_KEY));
      if (!cache.success) return this.source;
      const parsed = SelectorConfigSchema.safeParse(cache.data.config);
      if (!parsed.success) {
        await this.storage.remove(SELECTOR_CACHE_KEY);
        return this.source;
      }
      this.lastFetchedAt = cache.data.fetchedAt;
      if (parsed.data.version >= this.bundled.version) {
        this.config = parsed.data;
        this.source = 'cache';
      }
    } catch {
      // Storage unavailable: bundled defaults stay active.
    }
    return this.source;
  }

  isRefreshDue(): boolean {
    if (!this.endpoint) return false;
    return this.lastFetchedAt === null || this.now() - this.lastFetchedAt >= SELECTOR_REFRESH_INTERVAL_MS;
  }

  async refresh(): Promise<RefreshResult> {
    if (!this.endpoint) return { ok: false, reason: 'No selector endpoint configured' };
    if (!this.fetchFn) return { ok: false, reason: 'fetch is unavailable' };

    let url: URL;
    try {
      url = new URL(this.endpoint);
    } catch {
      return { ok: false, reason: 'Invalid endpoint URL' };
    }
    if (url.protocol !== 'https:') return { ok: false, reason: 'Endpoint must use HTTPS' };

    try {
      const response = await this.fetchFn(url.href, {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
      const text = await response.text();
      if (text.length > MAX_REMOTE_BYTES) return { ok: false, reason: 'Remote config too large' };

      const parsed = SelectorConfigSchema.safeParse(JSON.parse(text) as unknown);
      if (!parsed.success) return { ok: false, reason: `Invalid remote config: ${z.prettifyError(parsed.error)}` };
      if (parsed.data.version < this.config.version) return { ok: false, reason: 'Remote config is older than the active one' };

      const fetchedAt = this.now();
      await this.storage.set(SELECTOR_CACHE_KEY, { config: parsed.data, fetchedAt });
      this.config = parsed.data;
      this.source = 'remote';
      this.lastFetchedAt = fetchedAt;
      return { ok: true, version: parsed.data.version };
    } catch (error) {
      return { ok: false, reason: toErrorMessage(error) };
    }
  }

  async resetToBundled(): Promise<void> {
    await this.storage.remove(SELECTOR_CACHE_KEY);
    this.config = this.bundled;
    this.source = 'bundled';
    this.lastFetchedAt = null;
  }
}
