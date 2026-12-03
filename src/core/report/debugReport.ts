import type { TraceItem } from '@/core/parser/types';

export const DIAGNOSTIC_NOTE_PREFIX = 'diag:';

export interface DiagnosticEntry {
  status: string;
  target?: string;
  reason?: string;
  signal?: string;
  posts?: number;
  liked?: boolean | null;
  comments?: number;
  diagnostics: {
    step: string;
    path: string;
    probes: Record<string, number>;
    labels: string[];
    notes: string[];
  } | null;
}

export function parseDiagnosticNotes(logs: readonly { action: string; message: string | null }[]): DiagnosticEntry[] {
  const entries: DiagnosticEntry[] = [];
  for (const log of logs) {
    if (log.action !== 'note' || !log.message?.startsWith(DIAGNOSTIC_NOTE_PREFIX)) continue;
    try {
      const parsed = JSON.parse(log.message.slice(DIAGNOSTIC_NOTE_PREFIX.length)) as DiagnosticEntry;
      if (parsed && typeof parsed.status === 'string') entries.push(parsed);
    } catch {
      // A truncated or foreign note is not worth failing the report over.
    }
  }
  return entries;
}

export interface DebugReportInput {
  appVersion: string;
  selectorVersion: number;
  uiLanguage: string;
  userAgent: string;
  generatedAt: number;
  items: readonly TraceItem[];
  logs: readonly { action: string; message: string | null }[];
}

function postPath(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

/**
 * Builds the JSON a user can send back when something is not recognised. It carries page paths,
 * element counts and Instagram's icon labels, never comment text, the user's own handle or cookies.
 */
export function buildDebugReport(input: DebugReportInput): string {
  const report = {
    kind: 'cleantrace-debug-report',
    formatVersion: 1,
    generatedAt: new Date(input.generatedAt).toISOString(),
    app: { version: input.appVersion, selectorVersion: input.selectorVersion, uiLanguage: input.uiLanguage, userAgent: input.userAgent },
    scan: parseDiagnosticNotes(input.logs),
    items: input.items.map((item) => ({
      category: item.category,
      post: postPath(item.sourceUrl),
      source: item.sourcePath === 'live_scan' ? 'live_scan' : 'archive',
      status: item.status,
      reason: item.errorReason,
    })),
  };
  return `${JSON.stringify(report, null, 2)}\n`;
}
