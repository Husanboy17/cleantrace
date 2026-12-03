import { describe, expect, it } from 'vitest';
import { UTF8_BOM, buildCsv, buildHtmlReport, escapeCsvCell, escapeHtml, summarize } from '@/core/report/exporter';
import { estimateDurationMs } from '@/core/report/estimate';
import type { TraceItem } from '@/core/parser/types';
import { buildLiveItems, countLiveRemovals, DEFAULT_LIVE_AREAS, isLiveItem } from '@/core/engine/liveItems';

function item(overrides: Partial<TraceItem> = {}): TraceItem {
  return {
    id: 'i1',
    jobId: 'job-1',
    seq: 0,
    category: 'comment',
    targetUsername: 'target.user',
    sourceUrl: 'https://www.instagram.com/p/AAA/',
    threadTitle: null,
    threadId: null,
    timestamp: Date.parse('2026-11-01T10:00:00Z'),
    previewText: 'Zo‘r rasm 🔥',
    matchedBy: 'media_owner',
    sourcePath: 'comments/post_comments_1.json',
    status: 'cleaned',
    errorReason: null,
    ...overrides,
  };
}

describe('CSV export', () => {
  it('starts with a UTF-8 BOM and uses CRLF rows', () => {
    const csv = buildCsv([item()], 'uz');
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe('Turi,Nishon,Holat,Sana,Havola,Thread,Ko‘rinish,Izoh');
    expect(lines[1]).toBe('Kommentlar,target.user,Tozalandi,2026-11-01T10:00:00.000Z,https://www.instagram.com/p/AAA/,,Zo‘r rasm 🔥,');
  });

  it('keeps Cyrillic and emoji intact', () => {
    const csv = buildCsv([item({ previewText: 'Привет 👋 Ўзбек' })], 'ru');
    expect(csv).toContain('Привет 👋 Ўзбек');
    expect(csv).toContain('Комментарии');
  });

  it.each([
    ['plain', 'plain'],
    ['comma, inside', '"comma, inside"'],
    ['semi;colon', '"semi;colon"'],
    ['quote " inside', '"quote "" inside"'],
    ['multi\nline', '"multi\nline"'],
    ['=HYPERLINK("http://evil")', `"'=HYPERLINK(""http://evil"")"`],
    ['+1+1', "'+1+1"],
    ['-2', "'-2"],
    ['@SUM(A1)', "'@SUM(A1)"],
  ])('escapes %j', (input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected);
  });

  it('writes empty cells for null values', () => {
    expect(escapeCsvCell(null)).toBe('');
    expect(buildCsv([item({ timestamp: null, sourceUrl: null })], 'en').split('\r\n')[1]).toBe('Comments,target.user,Cleaned,,,,Zo‘r rasm 🔥,');
  });
});

describe('HTML report', () => {
  const xss = '<img src=x onerror=alert(1)><script>alert(2)</script>';

  it('escapes every user-controlled value', () => {
    const html = buildHtmlReport(
      {
        jobId: `job"><script>alert(3)</script>`,
        targetUsernames: [`a<b>`],
        items: [item({ previewText: xss, errorReason: `"'&`, threadTitle: xss })],
        generatedAt: 0,
      },
      'en',
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&quot;&#39;&amp;');
    expect(html).toContain('@a&lt;b&gt;');
  });

  it('only links to https instagram.com URLs', () => {
    const html = buildHtmlReport(
      {
        jobId: 'j',
        targetUsernames: ['t'],
        items: [item({ sourceUrl: 'javascript:alert(1)' }), item({ id: 'i2', sourceUrl: 'https://evil.example/p/1/' }), item({ id: 'i3' })],
        generatedAt: 0,
      },
      'en',
    );
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('evil.example');
    expect(html.match(/<a href=/g)).toHaveLength(1);
  });

  it('includes a strict CSP, the summary and the privacy disclaimer, localized', () => {
    const items = [item(), item({ id: 'b', status: 'skipped', errorReason: 'Already deleted or unavailable' }), item({ id: 'c', status: 'failed', errorReason: 'x' })];
    const html = buildHtmlReport({ jobId: 'j', targetUsernames: ['t'], items, generatedAt: 0 }, 'uz');
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);
    expect(html).toContain('CleanTrace audit hisoboti');
    expect(html).toContain('serverga yuborilmadi');
    expect(html).toMatch(/Tozalandi<b>1<\/b>/);
    expect(html).toMatch(/Allaqachon mavjud emas<b>1<\/b>/);
    expect(summarize(items)).toEqual({ cleaned: 1, unavailable: 1, failedOrSkipped: 1, total: 3 });
  });

  it('escapeHtml handles all special characters', () => {
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;');
  });
});

describe('duration estimate', () => {
  const base = { preset: 'safe' as const, hourlyLimit: 45, dailyLimit: 150 };

  it('is zero for no items and grows with item count', () => {
    expect(estimateDurationMs({ ...base, items: 0 })).toBe(0);
    expect(estimateDurationMs({ ...base, items: 10 })).toBeLessThan(estimateDurationMs({ ...base, items: 20 }));
  });

  it('respects the hourly and daily caps', () => {
    expect(estimateDurationMs({ ...base, items: 100 })).toBeGreaterThan(2 * 3_600_000);
    expect(estimateDurationMs({ ...base, items: 300 })).toBeGreaterThan(24 * 3_600_000);
  });

  it('is slower on safer presets', () => {
    expect(estimateDurationMs({ ...base, items: 20, preset: 'ultraSafe' })).toBeGreaterThan(estimateDurationMs({ ...base, items: 20, preset: 'balanced' }));
  });
});

describe('live scan counts', () => {
  it('does not queue the open DM chat by default', () => {
    expect(DEFAULT_LIVE_AREAS).toEqual(['comment', 'like']);
  });

  it('sums what live sweeps actually removed from audit notes', () => {
    const logs = [
      { action: 'note', message: 'live:comments:cleaned:2' },
      { action: 'note', message: 'live:likes:cleaned:2' },
      { action: 'note', message: 'rate_limited:http_429:level1' },
      { action: 'status_change', message: 'live:comments:cleaned:9' },
      { action: 'note', message: null },
    ];
    expect(countLiveRemovals(logs)).toBe(4);
  });

  it('reports real removals instead of one per live placeholder', () => {
    const live = buildLiveItems('job-1', ['target.user'], ['comment', 'like']).map((i) => ({ ...i, status: 'cleaned' as const }));
    expect(live.every(isLiveItem)).toBe(true);
    expect(summarize(live)).toEqual({ cleaned: 0, unavailable: 0, failedOrSkipped: 0, total: 0 });
    expect(summarize(live, 4)).toMatchObject({ cleaned: 4 });
    const failed = { ...live[0]!, status: 'failed' as const };
    expect(summarize([failed, item()], 3)).toEqual({ cleaned: 4, unavailable: 0, failedOrSkipped: 1, total: 2 });
  });
});

describe('user exclusions', () => {
  it('does not count unticked items as failed or skipped', () => {
    const items = [item(), item({ id: 'x', status: 'skipped', errorReason: 'Excluded by user' })];
    expect(summarize(items)).toEqual({ cleaned: 1, unavailable: 0, failedOrSkipped: 0, total: 1 });
  });
});
