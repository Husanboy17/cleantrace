import type { TraceStore } from '@/storage/db';
import type { TraceItem } from '@/core/parser/types';
import type { Diagnostics, ScanArea, ScanProgress, ScanResponse } from '@/shared/messaging/protocol';
import { abortableSleep, type AbortableSleep, type TabDriver } from './orchestrator';
import { COMMENTS_ACTIVITY_URL, LIKES_ACTIVITY_URL } from '@/shared/instagramUrls';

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
  /** Activity method: how many rows/tiles to read at most per list. */
  maxItems?: number;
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
    if (!ownUsername) throw new Error('Own username is required for the profile scan');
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
   * Faster method: reads the user's own "Your activity" lists. Comments rows show the post author, so
   * one pass covers all targets; liked tiles show only a picture, so the list is filtered per target.
   */
  private async scanActivity(options: ScanOptions, tabId: number, signal: AbortSignal, progress: ScanProgress, emit: Emit, nextSeq: () => number): Promise<void> {
    const tabs = this.deps.tabs;
    const maxItems = options.maxItems ?? 200;
    const wantComments = options.areas.includes('comment');
    const wantLikes = options.areas.includes('like');
    emit({ phase: 'activity', total: (wantComments ? 1 : 0) + (wantLikes ? options.targets.length : 0) });

    if (wantComments && !signal.aborted) {
      await tabs.navigate(tabId, COMMENTS_ACTIVITY_URL);
      if (!(await this.settle(signal))) return;
      const result = await tabs.scan(tabId, { kind: 'activityComments', targets: [...options.targets], maxItems });
      await this.record(options.jobId, result, options.targets.join(','));
      if (this.stopFor(result, emit)) return;
      const items = result.status === 'activityComments'
        ? result.comments.map((c, i) => this.activityItem(options, c.target, 'comment', `${i}`, c.text, null, nextSeq()))
        : [];
      if (items.length > 0) await this.deps.store.insertTraceItems(options.jobId, items);
      emit({ visited: progress.visited + 1, found: { ...progress.found, comment: progress.found.comment + items.length } });
    }

    if (!wantLikes) return;
    for (const target of options.targets) {
      if (signal.aborted) return;
      if (progress.visited > 0 && !(await this.sleep(this.delayMs(), signal))) return;
      await tabs.navigate(tabId, LIKES_ACTIVITY_URL);
      if (!(await this.settle(signal))) return;
      const result = await tabs.scan(tabId, { kind: 'activityLikes', targetUsername: target, maxItems });
      await this.record(options.jobId, result, target);
      if (this.stopFor(result, emit)) return;
      const items = result.status === 'activityLikes'
        ? result.likes.map((like) => this.activityItem(options, target, 'like', like.key, '', like, nextSeq()))
        : [];
      if (items.length > 0) await this.deps.store.insertTraceItems(options.jobId, items);
      emit({ visited: progress.visited + 1, found: { ...progress.found, like: progress.found.like + items.length } });
    }
  }

  private activityItem(
    options: ScanOptions,
    target: string,
    category: 'like' | 'comment',
    key: string,
    text: string,
    thumbnail: { thumbnailUrl: string; key: string } | null,
    seq: number,
  ): TraceItem {
    return {
      id: `scan_${options.jobId}_${category}_act_${target}_${key.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 120)}`,
      jobId: options.jobId,
      seq,
      category,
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
      thumbnailUrl: thumbnail?.thumbnailUrl ?? null,
      thumbnailKey: thumbnail?.key ?? null,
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
      ...(response.status === 'activityLikes' ? { likes: response.likes.length } : {}),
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

  private delayMs(): number {
    const [min, max] = this.deps.delayRange();
    return Math.round((min + this.random() * Math.max(0, max - min)) * 1000);
  }
}
