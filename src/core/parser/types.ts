export const TRACE_CATEGORIES = ['comment', 'like', 'dm_share', 'saved', 'repost'] as const;
export type TraceCategory = (typeof TRACE_CATEGORIES)[number];

export const TRACE_STATUSES = ['pending', 'processing', 'cleaned', 'skipped', 'failed'] as const;
export type TraceStatus = (typeof TRACE_STATUSES)[number];

export type MatchReason = 'media_owner' | 'share_owner' | 'url' | 'mention' | 'title' | 'live_scan';

export interface TraceItem {
  id: string;
  jobId: string;
  seq: number;
  category: TraceCategory;
  targetUsername: string;
  sourceUrl: string | null;
  threadTitle: string | null;
  threadId: string | null;
  timestamp: number | null;
  previewText: string;
  matchedBy: MatchReason;
  sourcePath: string;
  status: TraceStatus;
  errorReason: string | null;
  /** Set for items found by the live scan: the user's own handle, so deletion only touches their comment. */
  authorUsername?: string | null;
  /** Liked tiles on the activity page carry no link, only a picture; its file name identifies the tile. */
  thumbnailUrl?: string | null;
  thumbnailKey?: string | null;
}

export type CategoryCounts = Record<TraceCategory, number>;

export interface SkippedFile {
  path: string;
  reason: string;
}

export interface TraceAuditSummary {
  jobId: string;
  targetUsernames: string[];
  ownerName: string | null;
  totals: CategoryCounts;
  byTarget: Record<string, CategoryCounts>;
  totalItems: number;
  filesScanned: number;
  filesSkipped: SkippedFile[];
  warnings: string[];
  startedAt: number;
  finishedAt: number;
}

export function emptyCounts(): CategoryCounts {
  return { comment: 0, like: 0, dm_share: 0, saved: 0, repost: 0 };
}
