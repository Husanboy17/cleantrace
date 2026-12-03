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
