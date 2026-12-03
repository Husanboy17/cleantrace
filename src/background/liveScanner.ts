import type { TraceStore } from '@/storage/db';
import type { TraceItem } from '@/core/parser/types';
import type { Diagnostics, ScanArea, ScanProgress, ScanResponse } from '@/shared/messaging/protocol';
import { abortableSleep, type AbortableSleep, type TabDriver } from './orchestrator';
import { canonicalPostPath, COMMENTS_ACTIVITY_URL, LIKES_ACTIVITY_URL } from '@/shared/instagramUrls';

export const SCAN_SOURCE_PATH = 'live_scan';
export { DIAGNOSTIC_NOTE_PREFIX } from '@/core/report/debugReport';
import { DIAGNOSTIC_NOTE_PREFIX } from '@/core/report/debugReport';
const ORIGIN = 'https://www.instagram.com';

export interface ScanOptions {
  jobId: string;
  targets: readonly string[];
  ownUsername: string | null;
  areas: readonly ScanArea[];
  maxPosts: number;
  /** Activity method: how many comment rows to read at most. */
  maxItems?: number;
  /** Activity method: how many of the user's most recent likes to open one by one. */
  maxLikes?: number;
  /** Activity likes walk: 'fast' uses short read-only pauses, 'safe' the preset's delay. */
  pace?: 'fast' | 'safe';
  method?: 'activity' | 'profile';
}

type Emit = (patch: Partial<ScanProgress>) => void;

export interface LiveScannerDeps {
  store: TraceStore;
  tabs: TabDriver;
  /** Seconds to wait between post pages, as [min, max]; read at each step so settings changes apply. */
  delayRange: () => readonly [number, number];
  onProgress: (progress: ScanProgress) => void;
  sleep?: AbortableSleep;
  random?: () => number;
}

export function scanItemId(jobId: string, category: 'like' | 'comment', postPath: string, index = 0): string {
  return `scan_${jobId}_${category}_${postPath.replace(/[^A-Za-z0-9_-]/g, '')}_${index}`;
}

/**
 * Read-only discovery for the live mode: visits the target's profile, then each recent post, and
 * records the user's own likes and comments as ordinary queue items. Nothing is clicked except
 * Instagram's own "load more comments" control.
 */
export class LiveScanner {
  private controller: AbortController | null = null;
  private tabId: number | null = null;
  private progress: ScanProgress | null = null;
  private readonly sleep: AbortableSleep;
  private readonly random: () => number;

  constructor(private readonly deps: LiveScannerDeps) {
    this.sleep = deps.sleep ?? abortableSleep;
    this.random = deps.random ?? Math.random;
  }

  get active(): boolean {
    return this.controller !== null;
  }

  get current(): ScanProgress | null {
    return this.progress;
  }

  async stop(): Promise<boolean> {
    const controller = this.controller;
    if (!controller) return false;
    controller.abort();
    if (this.tabId !== null) await this.deps.tabs.abort(this.tabId).catch(() => undefined);
    return true;
  }

  async handleTabClosed(tabId: number): Promise<void> {
    if (tabId !== this.tabId) return;
    this.tabId = null;
    await this.stop();
  }

  async scan(options: ScanOptions): Promise<ScanProgress> {
    if (this.controller) throw new Error('A scan is already running');
    const controller = new AbortController();
    this.controller = controller;
    const { signal } = controller;
    const progress: ScanProgress = { jobId: options.jobId, phase: 'profile', visited: 0, total: 0, found: { comment: 0, like: 0 }, error: null };
    const emit = (patch: Partial<ScanProgress> = {}): void => {
      Object.assign(progress, patch);
      this.progress = { ...progress, found: { ...progress.found } };
      this.deps.onProgress(this.progress);
    };
    let seq = 0;

    try {
      emit();
      const tabs = this.deps.tabs;
      const tabId = await tabs.ensureTab();
      this.tabId = tabId;

      if ((options.method ?? 'profile') === 'activity') await this.scanActivity(options, tabId, signal, progress, emit, () => seq++);
      else await this.scanProfiles(options, tabId, signal, progress, emit, () => seq++);

      if (progress.phase !== 'error') emit({ phase: signal.aborted ? 'stopped' : 'done' });
    } catch (error) {
      emit({ phase: signal.aborted ? 'stopped' : 'error', error: signal.aborted ? null : error instanceof Error ? error.message.slice(0, 300) : 'Scan failed' });
    } finally {
      await this.deps.store.setJobState(options.jobId, 'ready').catch(() => undefined);
      this.controller = null;
    }
    return { ...progress, found: { ...progress.found } };
  }

  private async scanProfiles(options: ScanOptions, tabId: number, signal: AbortSignal, progress: ScanProgress, emit: Emit, nextSeq: () => number): Promise<void> {
    const tabs = this.deps.tabs;
    const ownUsername = options.ownUsername;
    if (options.areas.includes('comment') && !ownUsername) throw new Error('Own username is required to find comments on posts');
    for (const target of options.targets) {
      if (signal.aborted) break;
      await tabs.navigate(tabId, `${ORIGIN}/${target}/`);
      if (!(await this.settle(signal))) break;
      const profile = await tabs.scan(tabId, { kind: 'profile', targetUsername: target, maxPosts: options.maxPosts });
      await this.record(options.jobId, profile, target);
      if (this.stopFor(profile, emit)) break;
      if (profile.status !== 'profile') continue;

      emit({ phase: 'posts', total: progress.total + profile.posts.length });
      for (const postPath of profile.posts) {
        if (!(await this.sleep(this.delayMs(), signal))) break;
        const url = `${ORIGIN}${postPath}`;
        await tabs.navigate(tabId, url);
        if (!(await this.settle(signal))) break;
        const post = await tabs.scan(tabId, {
          kind: 'post',
          ownUsername,
          wantLike: options.areas.includes('like'),
          wantComments: options.areas.includes('comment'),
        });
        await this.record(options.jobId, post, target);
        if (this.stopFor(post, emit)) break;

        const items: TraceItem[] = [];
        if (post.status === 'post') {
          if (post.liked && options.areas.includes('like')) {
            items.push(this.item(options, target, 'like', url, postPath, 0, '', nextSeq()));
          }
          post.comments.forEach((comment, index) => {
            items.push(this.item(options, target, 'comment', url, postPath, index, comment.text, nextSeq()));
          });
        }
        if (items.length > 0) await this.deps.store.insertTraceItems(options.jobId, items);
        emit({
          visited: progress.visited + 1,
          found: {
            like: progress.found.like + items.filter((i) => i.category === 'like').length,
            comment: progress.found.comment + items.filter((i) => i.category === 'comment').length,
          },
        });
        if (progress.phase === 'error') break;
      }
      if (progress.phase === 'error') break;
    }

  }

  /**
   * Faster method: comments come from the user's own "Your activity" list, where each row shows the
   * post author, so one pass covers all targets. Likes tiles show no author, so each recent like is
   * opened one at a time (with the usual delay) and kept only when the post belongs to a target.
   */
  private async scanActivity(options: ScanOptions, tabId: number, signal: AbortSignal, progress: ScanProgress, emit: Emit, nextSeq: () => number): Promise<void> {
    const tabs = this.deps.tabs;
    const maxItems = options.maxItems ?? 200;
    const maxLikes = options.maxLikes ?? 50;
    const wantComments = options.areas.includes('comment');
    const wantLikes = options.areas.includes('like');
    emit({ phase: 'activity', total: (wantComments ? 1 : 0) + (wantLikes ? maxLikes : 0) });

    if (wantComments && !signal.aborted) {
      await tabs.navigate(tabId, COMMENTS_ACTIVITY_URL);
      if (!(await this.settle(signal))) return;
      const result = await tabs.scan(tabId, { kind: 'activityComments', targets: [...options.targets], maxItems });
      await this.record(options.jobId, result, options.targets.join(','));
      if (this.stopFor(result, emit)) return;
      const items = result.status === 'activityComments'
        ? result.comments.map((c, i) => this.activityItem(options, c.target, `${i}`, c.text, nextSeq()))
        : [];
      if (items.length > 0) await this.deps.store.insertTraceItems(options.jobId, items);
      emit({ visited: progress.visited + 1, found: { ...progress.found, comment: progress.found.comment + items.length } });
    }

    if (wantLikes && !signal.aborted) await this.walkLikes(options, tabId, signal, progress, emit, nextSeq, maxLikes, wantComments);
  }

  private async walkLikes(options: ScanOptions, tabId: number, signal: AbortSignal, progress: ScanProgress, emit: Emit, nextSeq: () => number, maxLikes: number, delayFirst: boolean): Promise<void> {
    const tabs = this.deps.tabs;
    const fast = options.pace !== 'safe';
    const targets = new Set(options.targets.map((t) => t.toLowerCase()));
    const seen = new Set<string>();
    let onGrid = false;
    let misses = 0;
    for (let index = 0; index < maxLikes && !signal.aborted; index++) {
      if ((index > 0 || delayFirst) && !(await this.sleep(fast ? this.quickMs() : this.delayMs(), signal))) return;
      if (!onGrid) {
        await tabs.navigate(tabId, LIKES_ACTIVITY_URL);
        if (!(await this.settle(signal))) return;
      }
      const tile = await tabs.scan(tabId, { kind: 'likeTile', index });
      if (this.stopFor(tile, emit)) {
        await this.record(options.jobId, tile, `like#${index}`);
        return;
      }

      let postPath: string | null = null;
      let owner: string | null = null;
      let liked: boolean | null = null;
      if (tile.status === 'likeTile') {
        if (!tile.opened) {
          await this.record(options.jobId, tile, `like#${index}`);
          onGrid = tile.returned;
          if (tile.tiles <= index) {
            emit({ total: progress.visited });
            return;
          }
          continue;
        }
        ({ postPath, owner, liked } = tile);
        onGrid = tile.returned;
        if (index < 3 || !owner || !tile.returned) await this.record(options.jobId, tile, `like#${index}`);
      } else {
        // The reply is lost when the tile triggers a full page load; read the URL the tab ended on.
        await this.record(options.jobId, tile, `like#${index}`);
        onGrid = false;
        postPath = await this.waitForPostPath(tabId, signal);
      }

      if (!postPath) {
        misses++;
        emit({ visited: progress.visited + 1 });
        if (misses >= 3 && seen.size === 0) return;
        continue;
      }
      if (seen.has(postPath)) {
        emit({ visited: progress.visited + 1 });
        continue;
      }
      seen.add(postPath);

      const url = `${ORIGIN}${postPath}`;
      if (!owner) {
        onGrid = false;
        await tabs.navigate(tabId, url);
        if (!(await this.settle(signal))) return;
        const post = await tabs.scan(tabId, { kind: 'post', ownUsername: null, wantLike: true, wantComments: false });
        if (post.status !== 'post' || !post.owner) await this.record(options.jobId, post, `like#${index}`);
        if (this.stopFor(post, emit)) return;
        if (post.status === 'post') ({ owner, liked } = post);
      }

      let found = 0;
      if (owner && targets.has(owner.toLowerCase()) && liked !== false) {
        const target = options.targets.find((t) => t.toLowerCase() === owner!.toLowerCase()) ?? owner;
        await this.deps.store.insertTraceItems(options.jobId, [this.item(options, target, 'like', url, postPath, 0, '', nextSeq())]);
        found = 1;
      }
      emit({ visited: progress.visited + 1, found: { ...progress.found, like: progress.found.like + found } });
    }
  }

  /** Clicking a tile changes the URL client-side; poll the tab until it shows a post path. */
  private async waitForPostPath(tabId: number, signal: AbortSignal): Promise<string | null> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const path = canonicalPostPath((await this.deps.tabs.currentUrl(tabId).catch(() => null)) ?? '');
      if (path) return path;
      if (!(await this.sleep(500, signal))) return null;
    }
    return null;
  }

  private activityItem(options: ScanOptions, target: string, key: string, text: string, seq: number): TraceItem {
    return {
      id: `scan_${options.jobId}_comment_act_${target}_${key}`,
      jobId: options.jobId,
      seq,
      category: 'comment',
      targetUsername: target,
      sourceUrl: null,
      threadTitle: null,
      threadId: null,
      timestamp: null,
      previewText: text,
      matchedBy: 'live_scan',
      sourcePath: SCAN_SOURCE_PATH,
      status: 'pending',
      errorReason: null,
      authorUsername: null,
    };
  }

  private item(options: ScanOptions, target: string, category: 'like' | 'comment', url: string, postPath: string, index: number, text: string, seq: number): TraceItem {
    return {
      id: scanItemId(options.jobId, category, postPath, index),
      jobId: options.jobId,
      seq,
      category,
      targetUsername: target,
      sourceUrl: url,
      threadTitle: null,
      threadId: null,
      timestamp: null,
      previewText: text,
      matchedBy: 'live_scan',
      sourcePath: SCAN_SOURCE_PATH,
      status: 'pending',
      errorReason: null,
      authorUsername: category === 'comment' ? options.ownUsername : null,
    };
  }

  /** Stops the whole scan on a rate-limit signal; Instagram warnings are the cue to back off, not retry. */
  private stopFor(response: ScanResponse, emit: (patch: Partial<ScanProgress>) => void): boolean {
    if (response.status === 'rate_limited') {
      emit({ phase: 'error', error: `rate_limited:${response.signal}` });
      return true;
    }
    return response.status === 'aborted';
  }

  private async record(jobId: string, response: ScanResponse, target: string): Promise<void> {
    const diagnostics: Diagnostics | null = 'diagnostics' in response ? response.diagnostics : null;
    const summary = {
      status: response.status,
      ...(response.status === 'unavailable' ? { reason: response.reason } : {}),
      ...(response.status === 'failed' ? { reason: response.reason } : {}),
      ...(response.status === 'rate_limited' ? { signal: response.signal } : {}),
      ...(response.status === 'profile' ? { posts: response.posts.length } : {}),
      ...(response.status === 'post' ? { liked: response.liked, comments: response.comments.length } : {}),
      ...(response.status === 'activityComments' ? { comments: response.comments.length } : {}),
      ...(response.status === 'likeTile' ? { opened: response.opened, tiles: response.tiles, returned: response.returned } : {}),
      target,
      diagnostics,
    };
    await this.deps.store.appendAuditLog({
      jobId,
      action: 'note',
      itemId: null,
      fromStatus: null,
      toStatus: null,
      message: `${DIAGNOSTIC_NOTE_PREFIX}${JSON.stringify(summary)}`,
    });
  }

  private settle(signal: AbortSignal): Promise<boolean> {
    return this.sleep(1500 + Math.round(this.random() * 1500), signal);
  }

  /** Pause between read-only like checks in the fast pace: short, still jittered. */
  private quickMs(): number {
    return 1500 + Math.round(this.random() * 1500);
  }

  private delayMs(): number {
    const [min, max] = this.deps.delayRange();
    return Math.round((min + this.random() * Math.max(0, max - min)) * 1000);
  }
}
