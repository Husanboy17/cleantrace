import { describe, expect, it, vi } from 'vitest';
import {
  BUNDLED_SELECTORS,
  SELECTOR_CACHE_KEY,
  SELECTOR_REFRESH_INTERVAL_MS,
  SelectorConfigSchema,
  SelectorRegistry,
  isSemanticSelector,
  keywordsFor,
  type SelectorConfig,
} from '@/shared/selectors';
import { createMemoryStorage } from '@/shared/utils/storage';

const ENDPOINT = 'https://selectors.example.com/cleantrace.json';

function withVersion(version: number, patch: (c: SelectorConfig) => void = () => undefined): SelectorConfig {
  const config = structuredClone(BUNDLED_SELECTORS);
  config.version = version;
  patch(config);
  return config;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
}

describe('SelectorConfigSchema', () => {
  it('accepts the bundled defaults', () => {
    expect(SelectorConfigSchema.safeParse(BUNDLED_SELECTORS).success).toBe(true);
    expect(keywordsFor(BUNDLED_SELECTORS, 'unsend')).toContain('Unsend');
    expect(keywordsFor(BUNDLED_SELECTORS, 'delete', ['uz'])).toEqual(['O‘chirish', "O'chirish"]);
  });

  it.each([
    ['obfuscated class', '._ab8w'],
    ['compound class', 'div.x1i10hfl > span'],
    ['id selector', '#react-root button'],
    ['class attribute', '[class*="x1i10"]'],
    ['style attribute', '[style="display:none"]'],
  ])('rejects %s selectors', (_label, selector) => {
    expect(isSemanticSelector(selector)).toBe(false);
    const config = withVersion(2, (c) => {
      c.queries.dialog = [selector];
    });
    expect(SelectorConfigSchema.safeParse(config).success).toBe(false);
  });

  it.each(['[role="dialog"]', 'svg[aria-label="More options"]', 'a[href*="instagram.com/p."]', '[data-testid="x.y"]'])(
    'accepts semantic selector %s',
    (selector) => {
      expect(isSemanticSelector(selector)).toBe(true);
    },
  );

  it.each([
    ['missing keyword bank', (c: Record<string, unknown>) => delete (c.keywords as Record<string, unknown>).unsend],
    ['unknown top-level key', (c: Record<string, unknown>) => (c.script = 'alert(1)')],
    ['empty english keywords', (c: Record<string, unknown>) => ((c.keywords as { delete: { en: string[] } }).delete.en = [])],
    ['non-integer version', (c: Record<string, unknown>) => (c.version = 1.5)],
    ['empty query list', (c: Record<string, unknown>) => ((c.queries as { toast: string[] }).toast = [])],
  ])('rejects invalid config: %s', (_label, mutate) => {
    const config = structuredClone(BUNDLED_SELECTORS) as unknown as Record<string, unknown>;
    mutate(config);
    expect(SelectorConfigSchema.safeParse(config).success).toBe(false);
  });
});

describe('SelectorRegistry', () => {
  it('starts with bundled defaults and ignores a missing or invalid cache', async () => {
    const storage = createMemoryStorage({ [SELECTOR_CACHE_KEY]: { config: { version: 'x' }, fetchedAt: 1 } });
    const registry = new SelectorRegistry({ storage });
    expect(await registry.loadCached()).toBe('bundled');
    expect(registry.current).toEqual(BUNDLED_SELECTORS);
    expect(storage.data.has(SELECTOR_CACHE_KEY)).toBe(false);
  });

  it('uses a valid newer cached config', async () => {
    const storage = createMemoryStorage({ [SELECTOR_CACHE_KEY]: { config: withVersion(50), fetchedAt: 10 } });
    const registry = new SelectorRegistry({ storage });
    expect(await registry.loadCached()).toBe('cache');
    expect(registry.current.version).toBe(50);
  });

  it('refreshes from the endpoint, validates and caches the result', async () => {
    const storage = createMemoryStorage();
    const fetchFn = vi.fn(async () => jsonResponse(withVersion(10)));
    const registry = new SelectorRegistry({ storage, endpoint: ENDPOINT, fetchFn, now: () => 5000 });

    expect(await registry.refresh()).toEqual({ ok: true, version: 10 });
    expect(registry.currentSource).toBe('remote');
    expect(storage.data.get(SELECTOR_CACHE_KEY)).toMatchObject({ fetchedAt: 5000, config: { version: 10 } });
    expect(fetchFn).toHaveBeenCalledWith(ENDPOINT, expect.objectContaining({ credentials: 'omit', method: 'GET' }));
  });

  it.each([
    ['invalid schema', () => jsonResponse(withVersion(3, (c) => (c.queries.dialog = ['.x1i10hfl'])))],
    ['malformed JSON', () => jsonResponse('{not json')],
    ['HTTP error', () => jsonResponse({}, 500)],
    ['oversized body', () => jsonResponse('x'.repeat(70 * 1024))],
    ['network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('falls back silently on %s', async (_label, respond) => {
    const storage = createMemoryStorage();
    const registry = new SelectorRegistry({ storage, endpoint: ENDPOINT, fetchFn: vi.fn(respond) as unknown as typeof fetch });
    const result = await registry.refresh();
    expect(result.ok).toBe(false);
    expect(registry.current).toEqual(BUNDLED_SELECTORS);
    expect(registry.currentSource).toBe('bundled');
    expect(storage.data.has(SELECTOR_CACHE_KEY)).toBe(false);
  });

  it('refuses downgrades, non-HTTPS endpoints and missing endpoints', async () => {
    const storage = createMemoryStorage();
    const older = new SelectorRegistry({ storage, endpoint: ENDPOINT, fetchFn: vi.fn(async () => jsonResponse(withVersion(1))), bundled: withVersion(2) });
    expect(await older.refresh()).toMatchObject({ ok: false, reason: expect.stringMatching(/older/) });

    const http = new SelectorRegistry({ storage, endpoint: 'http://selectors.example.com/x.json', fetchFn: vi.fn() });
    expect(await http.refresh()).toMatchObject({ ok: false, reason: 'Endpoint must use HTTPS' });

    expect(await new SelectorRegistry({ storage }).refresh()).toMatchObject({ ok: false });
  });

  it('marks a refresh as due once a day', async () => {
    let now = 0;
    const registry = new SelectorRegistry({
      storage: createMemoryStorage(),
      endpoint: ENDPOINT,
      fetchFn: vi.fn(async () => jsonResponse(withVersion(10))),
      now: () => now,
    });
    expect(registry.isRefreshDue()).toBe(true);
    await registry.refresh();
    now = SELECTOR_REFRESH_INTERVAL_MS - 1;
    expect(registry.isRefreshDue()).toBe(false);
    now = SELECTOR_REFRESH_INTERVAL_MS;
    expect(registry.isRefreshDue()).toBe(true);
    expect(new SelectorRegistry({ storage: createMemoryStorage() }).isRefreshDue()).toBe(false);
  });

  it('can reset to the bundled defaults', async () => {
    const storage = createMemoryStorage({ [SELECTOR_CACHE_KEY]: { config: withVersion(4), fetchedAt: 1 } });
    const registry = new SelectorRegistry({ storage });
    await registry.loadCached();
    await registry.resetToBundled();
    expect(registry.current).toEqual(BUNDLED_SELECTORS);
    expect(storage.data.has(SELECTOR_CACHE_KEY)).toBe(false);
  });
});
