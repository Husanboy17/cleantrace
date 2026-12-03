import JSZip from 'jszip';
import { decodeMojibakeDeep } from './mojibake';
import {
  classifyPath,
  extractComments,
  extractLikes,
  extractMessageThread,
  extractOwnerName,
  extractSaved,
  isHtmlExportPath,
  type ArchiveFileKind,
  type CandidateRecord,
} from './extractors';
import { stableHash } from './hash';
import { normalizeTargets, normalizeUsername, usernamesInText, usernamesInUrl } from './usernames';
import { emptyCounts, type MatchReason, type SkippedFile, type TraceAuditSummary, type TraceItem } from './types';

export interface ArchiveFileEntry {
  path: string;
  content: Blob | string;
}

export type ArchiveSource =
  | { type: 'zip'; data: Blob | ArrayBuffer | Uint8Array }
  | { type: 'files'; files: ArchiveFileEntry[] };

export interface ParseProgress {
  phase: 'loading' | 'scanning' | 'done';
  processedFiles: number;
  totalFiles: number;
  currentPath: string | null;
}

export interface ParseOptions {
  jobId: string;
  targets: string | readonly string[];
  /** Display name of the archive owner as used in `sender_name`; auto-detected when omitted. */
  ownerName?: string;
  /** `owner` keeps only DMs the archive owner sent (the only ones that can be unsent). */
  dmSender?: 'owner' | 'any';
  onProgress?: (progress: ParseProgress) => void;
  now?: () => number;
}

export interface ParseResult {
  summary: TraceAuditSummary;
  items: TraceItem[];
}

interface PendingFile {
  path: string;
  kind: ArchiveFileKind;
  read: () => Promise<string>;
}

export const MAX_ZIP_ENTRIES = 200_000;

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function sortByKind(files: PendingFile[]): PendingFile[] {
  const order: Record<ArchiveFileKind, number> = { personal_info: 0, comments: 1, likes: 2, saved: 3, messages: 4 };
  return [...files].sort((a, b) => order[a.kind] - order[b.kind] || a.path.localeCompare(b.path));
}

async function listFiles(source: ArchiveSource, warnings: string[]): Promise<PendingFile[]> {
  const files: PendingFile[] = [];
  let htmlSeen = false;

  const consider = (path: string, read: () => Promise<string>): void => {
    const normalized = path.replace(/\\/g, '/');
    const kind = classifyPath(normalized);
    if (kind) files.push({ path: normalized, kind, read });
    else if (isHtmlExportPath(normalized)) htmlSeen = true;
  };

  if (source.type === 'zip') {
    const zip = await JSZip.loadAsync(source.data);
    if (Object.keys(zip.files).length > MAX_ZIP_ENTRIES) throw new Error(`Archive has more than ${MAX_ZIP_ENTRIES} entries`);
    zip.forEach((path, entry) => {
      if (!entry.dir) consider(path, () => entry.async('string'));
    });
  } else {
    for (const file of source.files) {
      const content = file.content;
      consider(file.path, () => (typeof content === 'string' ? Promise.resolve(content) : content.text()));
    }
  }

  if (htmlSeen && files.length === 0) {
    warnings.push('HTML export detected. Request the Instagram export in JSON format.');
  } else if (files.length === 0) {
    warnings.push('No supported Instagram activity files were found.');
  }
  return sortByKind(files);
}

function matchTargets(record: CandidateRecord, targets: readonly string[]): Array<[string, MatchReason]> {
  const owners = new Set(record.owners.map((o) => normalizeUsername(o)).filter((o): o is string => o !== null));
  const urlUsers = new Set(record.urls.flatMap((u) => usernamesInUrl(u)));
  const mentioned = new Set(record.text ? usernamesInText(record.text) : []);

  const matches: Array<[string, MatchReason]> = [];
  for (const target of targets) {
    if (owners.has(target)) matches.push([target, record.ownerReason]);
    else if (urlUsers.has(target)) matches.push([target, 'url']);
    else if (mentioned.has(target)) matches.push([target, 'mention']);
  }
  return matches;
}

function mostFrequent(names: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [first, second] = ranked;
  if (!first || (second && second[1] === first[1])) return null;
  return first[0];
}

export async function parseMetaArchive(source: ArchiveSource, options: ParseOptions): Promise<ParseResult> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const targets = normalizeTargets(options.targets);
  if (targets.length === 0) throw new Error('At least one valid target username is required');

  const warnings: string[] = [];
  const filesSkipped: SkippedFile[] = [];
  const report = (p: ParseProgress): void => options.onProgress?.(p);

  report({ phase: 'loading', processedFiles: 0, totalFiles: 0, currentPath: null });
  const files = await listFiles(source, warnings);

  let ownerName = options.ownerName ?? null;
  const threadParticipants: string[] = [];
  const dmCandidates: Array<[CandidateRecord, string]> = [];
  const matched: Array<{ record: CandidateRecord; path: string; target: string; reason: MatchReason }> = [];
  let filesScanned = 0;

  const totalFiles = files.length;
  // Files are consumed from the queue so each entry's reader (and with it the ZIP slice and the
  // decoded JSON text) becomes unreachable right after use instead of living until the end.
  for (let index = 0; files.length > 0; index++) {
    const file = files.shift() as PendingFile;
    report({ phase: 'scanning', processedFiles: index, totalFiles, currentPath: file.path });
    let json: unknown;
    try {
      json = decodeMojibakeDeep(JSON.parse(await file.read()) as unknown);
    } catch (error) {
      filesSkipped.push({ path: file.path, reason: error instanceof SyntaxError ? 'Malformed JSON' : 'Unreadable file' });
      await yieldToEventLoop();
      continue;
    }
    filesScanned++;

    let records: CandidateRecord[] = [];
    switch (file.kind) {
      case 'personal_info':
        ownerName ??= extractOwnerName(json);
        break;
      case 'comments':
        records = extractComments(json);
        break;
      case 'likes':
        records = extractLikes(json);
        break;
      case 'saved':
        records = extractSaved(json);
        break;
      case 'messages': {
        const thread = extractMessageThread(json, file.path);
        threadParticipants.push(...new Set(thread.participants));
        for (const record of thread.records) {
          if (matchTargets(record, targets).length > 0) dmCandidates.push([record, file.path]);
        }
        break;
      }
    }
    for (const record of records) {
      for (const [target, reason] of matchTargets(record, targets)) matched.push({ record, path: file.path, target, reason });
    }
    await yieldToEventLoop();
  }

  const dmSender = options.dmSender ?? 'owner';
  if (dmSender === 'owner' && dmCandidates.length > 0) {
    ownerName ??= mostFrequent(threadParticipants);
    if (!ownerName) {
      warnings.push('Could not determine the archive owner; DM shares were skipped. Provide the owner name to include them.');
    }
  }
  for (const [record, path] of dmCandidates) {
    if (dmSender === 'owner' && (ownerName === null || record.sender !== ownerName)) continue;
    for (const [target, reason] of matchTargets(record, targets)) matched.push({ record, path, target, reason });
  }

  const items: TraceItem[] = [];
  const seen = new Set<string>();
  const totals = emptyCounts();
  const byTarget: TraceAuditSummary['byTarget'] = Object.fromEntries(targets.map((t) => [t, emptyCounts()]));

  for (const { record, path, target, reason } of matched) {
    const sourceUrl = record.urls[0] ?? null;
    const key = [options.jobId, record.category, target, record.threadId, sourceUrl, record.timestamp, record.previewText].join('|');
    const id = `${record.category}_${stableHash(key)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      jobId: options.jobId,
      seq: items.length,
      category: record.category,
      targetUsername: target,
      sourceUrl,
      threadTitle: record.threadTitle,
      threadId: record.threadId,
      timestamp: record.timestamp,
      previewText: record.previewText,
      matchedBy: reason,
      sourcePath: path,
      status: 'pending',
      errorReason: null,
    });
    totals[record.category]++;
    const counts = byTarget[target];
    if (counts) counts[record.category]++;
  }

  report({ phase: 'done', processedFiles: totalFiles, totalFiles, currentPath: null });

  return {
    items,
    summary: {
      jobId: options.jobId,
      targetUsernames: targets,
      ownerName,
      totals,
      byTarget,
      totalItems: items.length,
      filesScanned,
      filesSkipped,
      warnings,
      startedAt,
      finishedAt: now(),
    },
  };
}
