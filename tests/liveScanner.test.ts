import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveScanner, SCAN_SOURCE_PATH } from '@/background/liveScanner';
import { toStepRequest, type TabDriver } from '@/background/orchestrator';
import { TraceStore, deleteCleanTraceDb } from '@/storage/db';
import { buildDebugReport, parseDiagnosticNotes } from '@/core/report/debugReport';
import type { Diagnostics, ScanProgress, ScanRequest, ScanResponse } from '@/shared/messaging/protocol';

const diag = (step: Diagnostics['step'], path: string): Diagnostics => ({ step, path, probes: { postLinks: 2 }, labels: ['Like'], notes: [] });

function fakeTabs(pages: Record<string, (req: ScanRequest, go: (path: string) => void) => ScanResponse | Promise<ScanResponse>>) {
  let url = '';
  const go = (path: string): void => {
    url = `https://www.instagram.com${path}`;
  };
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
    scan: async (_tab, req) => (pages[new URL(url).pathname] ?? (() => ({ status: 'failed', reason: 'no page' }) as ScanResponse))(req, go),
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
      '/p/AAA/': () => ({ status: 'post', owner: null, liked: true, comments: [{ text: 'nice' }, { text: 'wow' }], diagnostics: diag('post', '/p/AAA/') }),
      '/reel/BBB/': () => ({ status: 'post', owner: null, liked: false, comments: [], diagnostics: diag('post', '/reel/BBB/') }),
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
        return { status: 'post', owner: null, liked: true, comments: [], diagnostics: diag('post', '/p/AAA/') };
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

const LIKES = '/your_activity/interactions/likes/';

/**
 * A fake likes grid. Tile n reads posts[n] in place and stays on the grid; with `fullLoad` the click
 * instead loads the post as a new page, so the reply is lost and the post page must be read.
 */
function likesGrid(posts: Array<[string, string, boolean]>, fullLoad = false) {
  const pages: Record<string, (req: ScanRequest, go: (path: string) => void) => ScanResponse> = {
    [LIKES]: (req, go) => {
      if (req.kind !== 'likeTile') throw new Error('unexpected request');
      const post = posts[req.index];
      const base = { tiles: posts.length, diagnostics: diag('likeTile', LIKES) };
      if (!post) return { status: 'likeTile', opened: false, postPath: null, owner: null, liked: null, returned: true, ...base };
      if (fullLoad) {
        go(post[0]);
        return { status: 'failed', reason: 'Messaging failed' };
      }
      return { status: 'likeTile', opened: true, postPath: post[0], owner: post[1].toLowerCase(), liked: post[2], returned: true, ...base };
    },
  };
  for (const [path, owner, liked] of posts) {
    pages[path] = (req) => {
      expect(req).toEqual({ kind: 'post', ownUsername: null, wantLike: true, wantComments: false });
      return { status: 'post', liked, owner, comments: [], diagnostics: diag('post', path) };
    };
  }
  return pages;
}

describe('LiveScanner, Your activity method', () => {
  it('takes comments from the activity list and checks recent likes in place on the grid', async () => {
    const { tabs, visited } = fakeTabs({
      '/your_activity/interactions/comments/': (req) => {
        expect(req).toEqual({ kind: 'activityComments', targets: ['target.user'], maxItems: 200 });
        return { status: 'activityComments', comments: [{ target: 'target.user', text: 'zo‘r' }], diagnostics: diag('activityComments', '/your_activity/interactions/comments/') };
      },
      ...likesGrid([
        ['/p/AAA/', 'target.user', true],
        ['/reel/BBB/', 'someone.else', true],
        ['/p/CCC/', 'Target.User', true],
      ]),
    });
    const result = await scanner(tabs).scan({ ...options, areas: [...options.areas], ownUsername: null, method: 'activity', maxItems: 200, maxLikes: 10 });
    expect(visited).toEqual(['/your_activity/interactions/comments/', LIKES]);
    expect(sleeps.filter((ms) => ms >= 8000)).toEqual([]);
    expect(sleeps.filter((ms) => ms === 2250)).toHaveLength(6);
    expect(result).toMatchObject({ phase: 'done', visited: 4, total: 4, found: { comment: 1, like: 2 } });

    const items = await store.getItemsByJob('job-1');
    expect(items.find((i) => i.category === 'comment')).toMatchObject({ previewText: 'zo‘r', sourceUrl: null, authorUsername: null });
    const likes = items.filter((i) => i.category === 'like');
    expect(likes.map((i) => [i.sourceUrl, i.targetUsername])).toEqual([
      ['https://www.instagram.com/p/AAA/', 'target.user'],
      ['https://www.instagram.com/p/CCC/', 'target.user'],
    ]);
    expect(toStepRequest(likes[0]!)).toMatchObject({ strategy: 'likes', mode: 'archive', target: { sourceUrl: 'https://www.instagram.com/p/AAA/' } });
  });

  it('uses the preset delay in the safe pace', async () => {
    const { tabs } = fakeTabs(likesGrid([['/p/AAA/', 'target.user', true], ['/p/BBB/', 'target.user', true]]));
    const result = await scanner(tabs).scan({ ...options, areas: ['like'], ownUsername: null, method: 'activity', maxLikes: 2, pace: 'safe' });
    expect(sleeps.filter((ms) => ms >= 8000)).toEqual([12000]);
    expect(result.found.like).toBe(2);
  });

  it('reads the post page when a tile click loads a new page', async () => {
    const { tabs, visited } = fakeTabs(likesGrid([['/p/AAA/', 'target.user', true], ['/reel/BBB/', 'other', true]], true));
    const result = await scanner(tabs).scan({ ...options, areas: ['like'], ownUsername: null, method: 'activity', maxLikes: 5 });
    expect(visited).toEqual([LIKES, '/p/AAA/', LIKES, '/reel/BBB/', LIKES]);
    expect(result).toMatchObject({ phase: 'done', found: { comment: 0, like: 1 } });
  });

  it('stops at the cap and skips repeats and posts no longer liked, without the user’s handle', async () => {
    const { tabs } = fakeTabs(likesGrid([
      ['/p/AAA/', 'target.user', true],
      ['/p/AAA/', 'target.user', true],
      ['/p/BBB/', 'target.user', false],
      ['/p/DDD/', 'target.user', true],
    ]));
    const result = await scanner(tabs).scan({ ...options, areas: ['like'], ownUsername: null, method: 'activity', maxLikes: 3 });
    expect(result).toMatchObject({ phase: 'done', visited: 3, found: { comment: 0, like: 1 } });
  });

  it('stops when the likes grid shows no tiles', async () => {
    const { tabs, visited } = fakeTabs(likesGrid([]));
    const result = await scanner(tabs).scan({ ...options, areas: ['like'], ownUsername: null, method: 'activity', maxLikes: 50 });
    expect(visited).toEqual([LIKES]);
    expect(result).toMatchObject({ phase: 'done', visited: 0, total: 0 });
    expect(parseDiagnosticNotes(await store.getAuditLogs('job-1'))).toMatchObject([{ status: 'likeTile', opened: false, tiles: 0 }]);
  });

  it('stops the walk at a rate-limit warning', async () => {
    const { tabs, visited } = fakeTabs({
      [LIKES]: () => ({ status: 'rate_limited', signal: 'try_again_later' }),
    });
    const result = await scanner(tabs).scan({ ...options, areas: ['like'], ownUsername: null, method: 'activity', maxLikes: 50 });
    expect(visited).toEqual([LIKES]);
    expect(result).toMatchObject({ phase: 'error', error: 'rate_limited:try_again_later' });
  });
});

describe('debug report', () => {
  it('includes diagnostics and outcomes but never comment text or the own handle', async () => {
    const { tabs } = fakeTabs({
      '/target.user/': () => ({ status: 'profile', posts: ['/p/AAA/'], diagnostics: diag('profile', '/target.user/') }),
      '/p/AAA/': () => ({ status: 'post', owner: null, liked: false, comments: [{ text: 'secret words' }], diagnostics: diag('post', '/p/AAA/') }),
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
