import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveScanner, SCAN_SOURCE_PATH } from '@/background/liveScanner';
import { toStepRequest, type TabDriver } from '@/background/orchestrator';
import { TraceStore, deleteCleanTraceDb } from '@/storage/db';
import { buildDebugReport, parseDiagnosticNotes } from '@/core/report/debugReport';
import type { Diagnostics, ScanProgress, ScanRequest, ScanResponse } from '@/shared/messaging/protocol';

const diag = (step: Diagnostics['step'], path: string): Diagnostics => ({ step, path, probes: { postLinks: 2 }, labels: ['Like'], notes: [] });

function fakeTabs(pages: Record<string, (req: ScanRequest) => ScanResponse | Promise<ScanResponse>>) {
  let url = '';
  const visited: string[] = [];
  const tabs: TabDriver = {
    activity: () => 'idle',
    ensureTab: async () => 9,
    currentUrl: async () => url,
    navigate: async (_tab, next) => {
      url = next;
      visited.push(new URL(next).pathname);
    },
    execute: async () => ({ status: 'failed', reason: 'not used' }),
    scan: async (_tab, req) => (pages[new URL(url).pathname] ?? (() => ({ status: 'failed', reason: 'no page' }) as ScanResponse))(req),
    abort: vi.fn(async () => undefined),
  };
  return { tabs, visited };
}

let dbName: string;
let store: TraceStore;
let sleeps: number[];

beforeEach(async () => {
  dbName = `scan-${crypto.randomUUID()}`;
  store = await TraceStore.open({ name: dbName });
  await store.createJob('job-1', ['target.user']);
  sleeps = [];
});

afterEach(async () => {
  store.close();
  await deleteCleanTraceDb(dbName);
});

function scanner(tabs: TabDriver, progress: ScanProgress[] = []) {
  return new LiveScanner({
    store,
    tabs,
    delayRange: () => [8, 16],
    onProgress: (p) => progress.push(p),
    random: () => 0.5,
    sleep: async (ms, signal) => {
      if (signal.aborted) return false;
      sleeps.push(ms);
      return true;
    },
  });
}

const options = { jobId: 'job-1', targets: ['target.user'], ownUsername: 'me.user', areas: ['comment', 'like'] as const, maxPosts: 12 };

describe('LiveScanner', () => {
  it('visits the profile, then each post slowly, and queues only what it found', async () => {
    const { tabs, visited } = fakeTabs({
      '/target.user/': () => ({ status: 'profile', posts: ['/p/AAA/', '/reel/BBB/'], diagnostics: diag('profile', '/target.user/') }),
      '/p/AAA/': () => ({ status: 'post', liked: true, comments: [{ text: 'nice' }, { text: 'wow' }], diagnostics: diag('post', '/p/AAA/') }),
      '/reel/BBB/': () => ({ status: 'post', liked: false, comments: [], diagnostics: diag('post', '/reel/BBB/') }),
    });
    const progress: ScanProgress[] = [];
    const result = await scanner(tabs, progress).scan({ ...options, areas: [...options.areas] });

    expect(visited).toEqual(['/target.user/', '/p/AAA/', '/reel/BBB/']);
    expect(sleeps.filter((ms) => ms >= 8000)).toEqual([12000, 12000]);
    expect(result).toMatchObject({ phase: 'done', visited: 2, total: 2, found: { comment: 2, like: 1 } });
    expect(progress.at(-1)?.phase).toBe('done');

    const items = await store.getItemsByJob('job-1');
    expect(items.map((i) => [i.category, i.previewText, i.sourceUrl, i.authorUsername])).toEqual([
      ['comment', 'nice', 'https://www.instagram.com/p/AAA/', 'me.user'],
      ['comment', 'wow', 'https://www.instagram.com/p/AAA/', 'me.user'],
      ['like', '', 'https://www.instagram.com/p/AAA/', null],
    ]);
    expect(items.every((i) => i.status === 'pending' && i.sourcePath === SCAN_SOURCE_PATH)).toBe(true);
    const request = toStepRequest(items.find((i) => i.category === 'comment')!);
    expect(request).toMatchObject({ strategy: 'comments', mode: 'archive', target: { authorUsername: 'me.user', previewText: 'nice' } });

    const notes = parseDiagnosticNotes(await store.getAuditLogs('job-1'));
    expect(notes.map((n) => n.status)).toEqual(['profile', 'post', 'post']);
  });

  it('skips likes when only comments were requested', async () => {
    const { tabs } = fakeTabs({
      '/target.user/': () => ({ status: 'profile', posts: ['/p/AAA/'], diagnostics: diag('profile', '/target.user/') }),
      '/p/AAA/': (req) => {
        expect(req).toEqual({ kind: 'post', ownUsername: 'me.user', wantLike: false, wantComments: true });
        return { status: 'post', liked: true, comments: [], diagnostics: diag('post', '/p/AAA/') };
      },
    });
    const result = await scanner(tabs).scan({ ...options, areas: ['comment'] });
    expect(result.found).toEqual({ comment: 0, like: 0 });
    expect(await store.getItemsByJob('job-1')).toEqual([]);
  });

  it('stops at the first rate-limit warning', async () => {
    const { tabs, visited } = fakeTabs({
      '/target.user/': () => ({ status: 'profile', posts: ['/p/AAA/', '/p/BBB/'], diagnostics: diag('profile', '/target.user/') }),
      '/p/AAA/': () => ({ status: 'rate_limited', signal: 'try_again_later' }),
    });
    const result = await scanner(tabs).scan({ ...options, areas: [...options.areas] });
    expect(result).toMatchObject({ phase: 'error', error: 'rate_limited:try_again_later' });
    expect(visited).toEqual(['/target.user/', '/p/AAA/']);
  });

  it('records a private profile and finishes without posts', async () => {
    const { tabs } = fakeTabs({
      '/target.user/': () => ({ status: 'unavailable', reason: 'private', diagnostics: diag('profile', '/target.user/') }),
    });
    const result = await scanner(tabs).scan({ ...options, areas: [...options.areas] });
    expect(result).toMatchObject({ phase: 'done', total: 0 });
    expect(parseDiagnosticNotes(await store.getAuditLogs('job-1'))).toMatchObject([{ status: 'unavailable', reason: 'private' }]);
  });

  it('can be stopped mid-scan', async () => {
    let release: () => void = () => undefined;
    const { tabs } = fakeTabs({
      '/target.user/': () => ({ status: 'profile', posts: ['/p/AAA/', '/p/BBB/'], diagnostics: diag('profile', '/target.user/') }),
      '/p/AAA/': () => new Promise<ScanResponse>((resolve) => (release = () => resolve({ status: 'aborted' }))),
    });
    const s = scanner(tabs);
    const run = s.scan({ ...options, areas: [...options.areas] });
    await vi.waitFor(() => expect(s.current?.phase).toBe('posts'));
    await vi.waitFor(() => expect(s.active).toBe(true));
    const stopped = s.stop();
    release();
    expect(await stopped).toBe(true);
    expect((await run).phase).toBe('stopped');
    expect(tabs.abort).toHaveBeenCalled();
  });
});

describe('LiveScanner, Your activity method', () => {
  it('reads the comments list once and the likes list per target, storing what matched', async () => {
    const { tabs, visited } = fakeTabs({
      '/your_activity/interactions/comments/': (req) => {
        expect(req).toEqual({ kind: 'activityComments', targets: ['target.user'], maxItems: 200 });
        return { status: 'activityComments', comments: [{ target: 'target.user', text: 'zo‘r' }], diagnostics: diag('activityComments', '/your_activity/interactions/comments/') };
      },
      '/your_activity/interactions/likes/': () => ({
        status: 'activityLikes',
        likes: [{ thumbnailUrl: 'https://scontent.cdninstagram.com/v/AAA_n.jpg', key: 'AAA_n.jpg' }],
        diagnostics: diag('activityLikes', '/your_activity/interactions/likes/'),
      }),
    });
    const result = await scanner(tabs).scan({ ...options, areas: [...options.areas], ownUsername: null, method: 'activity', maxItems: 200 });
    expect(visited).toEqual(['/your_activity/interactions/comments/', '/your_activity/interactions/likes/']);
    expect(result).toMatchObject({ phase: 'done', visited: 2, total: 2, found: { comment: 1, like: 1 } });

    const items = await store.getItemsByJob('job-1');
    const like = items.find((i) => i.category === 'like')!;
    expect(like).toMatchObject({ thumbnailKey: 'AAA_n.jpg', sourceUrl: null, targetUsername: 'target.user' });
    expect(toStepRequest(like)).toMatchObject({ strategy: 'likes', mode: 'archive', target: { thumbnailKey: 'AAA_n.jpg' } });
    expect(items.find((i) => i.category === 'comment')).toMatchObject({ previewText: 'zo‘r', sourceUrl: null, authorUsername: null });
  });

  it('records a failed author filter for the debug report', async () => {
    const { tabs } = fakeTabs({
      '/your_activity/interactions/likes/': () => ({
        status: 'unavailable',
        reason: 'filter_failed',
        diagnostics: { ...diag('activityLikes', '/your_activity/interactions/likes/'), notes: ['author filter failed at sort_filter_button'] },
      }),
    });
    const result = await scanner(tabs).scan({ ...options, areas: ['like'], ownUsername: null, method: 'activity', maxItems: 100 });
    expect(result).toMatchObject({ phase: 'done', found: { like: 0 } });
    expect(parseDiagnosticNotes(await store.getAuditLogs('job-1'))).toMatchObject([{ status: 'unavailable', reason: 'filter_failed' }]);
  });
});

describe('debug report', () => {
  it('includes diagnostics and outcomes but never comment text or the own handle', async () => {
    const { tabs } = fakeTabs({
      '/target.user/': () => ({ status: 'profile', posts: ['/p/AAA/'], diagnostics: diag('profile', '/target.user/') }),
      '/p/AAA/': () => ({ status: 'post', liked: false, comments: [{ text: 'secret words' }], diagnostics: diag('post', '/p/AAA/') }),
    });
    await scanner(tabs).scan({ ...options, areas: [...options.areas] });
    const json = buildDebugReport({
      appVersion: '1.0.1',
      selectorVersion: 4,
      uiLanguage: 'uz',
      userAgent: 'test',
      generatedAt: 0,
      items: await store.getItemsByJob('job-1'),
      logs: await store.getAuditLogs('job-1'),
    });
    const report = JSON.parse(json) as { scan: unknown[]; items: Array<{ post: string; status: string }> };
    expect(report.scan).toHaveLength(2);
    expect(report.items).toEqual([{ category: 'comment', post: '/p/AAA/', source: 'live_scan', status: 'pending', reason: null }]);
    expect(json).not.toContain('secret words');
    expect(json).not.toContain('me.user');
  });
});
