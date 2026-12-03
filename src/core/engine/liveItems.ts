import type { TraceCategory, TraceItem } from '@/core/parser/types';

export const LIVE_ITEM_PREFIX = 'live_';

export const LIVE_AREAS = ['comment', 'dm_share', 'like'] as const satisfies readonly TraceCategory[];
export type LiveArea = (typeof LIVE_AREAS)[number];

export function buildLiveItems(jobId: string, targets: readonly string[], areas: readonly LiveArea[]): TraceItem[] {
  const items: TraceItem[] = [];
  for (const target of targets) {
    for (const category of areas) {
      items.push({
        id: `${LIVE_ITEM_PREFIX}${category}_${target}_${jobId}`,
        jobId,
        seq: items.length,
        category,
        targetUsername: target,
        sourceUrl: null,
        threadTitle: null,
        threadId: null,
        timestamp: null,
        previewText: '',
        matchedBy: 'url',
        sourcePath: 'live',
        status: 'pending',
        errorReason: null,
      });
    }
  }
  return items;
}

export const DEFAULT_LIVE_AREAS: readonly LiveArea[] = ['comment', 'like'];

export function isLiveItem(item: Pick<TraceItem, 'id'>): boolean {
  return item.id.startsWith(LIVE_ITEM_PREFIX);
}

const LIVE_REMOVAL_NOTE = /^live:[a-z_]+:cleaned:(\d+)$/;

/** Live sweeps record what they actually removed as audit notes; the placeholder items themselves carry no count. */
export function countLiveRemovals(logs: readonly { action: string; message: string | null }[]): number {
  let total = 0;
  for (const log of logs) {
    const match = log.action === 'note' && log.message ? LIVE_REMOVAL_NOTE.exec(log.message) : null;
    if (match) total += Number(match[1]);
  }
  return total;
}
