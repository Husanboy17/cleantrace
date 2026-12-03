import {
  collectHrefs,
  collectLabeledValues,
  entriesOf,
  findLabel,
  findTimestamp,
  isRecord,
  num,
  str,
  toMillis,
} from './json';
import type { MatchReason, TraceCategory } from './types';

export interface CandidateRecord {
  category: TraceCategory;
  owners: string[];
  ownerReason: MatchReason;
  urls: string[];
  text: string;
  previewText: string;
  timestamp: number | null;
  threadTitle: string | null;
  threadId: string | null;
  sender: string | null;
}

export type ArchiveFileKind = 'comments' | 'likes' | 'saved' | 'messages' | 'personal_info';

const FILE_PATTERNS: ReadonlyArray<[ArchiveFileKind, RegExp]> = [
  ['comments', /(?:^|\/)comments\/(?:post_comments(?:_\d+)?|reels_comments|comments)\.json$/i],
  ['likes', /(?:^|\/)likes\/liked_posts\.json$/i],
  ['saved', /(?:^|\/)saved\/saved_posts\.json$/i],
  ['messages', /(?:^|\/)messages\/inbox\/[^/]+\/message_\d+\.json$/i],
  ['personal_info', /(?:^|\/)personal_information\/personal_information\.json$/i],
];

const HTML_EXPORT_RE = /(?:^|\/)(?:comments|likes|saved|messages\/inbox\/[^/]+)\/[^/]+\.html$/i;

export function classifyPath(path: string): ArchiveFileKind | null {
  for (const [kind, pattern] of FILE_PATTERNS) if (pattern.test(path)) return kind;
  return null;
}

export function isHtmlExportPath(path: string): boolean {
  return HTML_EXPORT_RE.test(path);
}

function truncate(text: string, max = 280): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function base(category: TraceCategory, ownerReason: MatchReason): CandidateRecord {
  return {
    category,
    owners: [],
    ownerReason,
    urls: [],
    text: '',
    previewText: '',
    timestamp: null,
    threadTitle: null,
    threadId: null,
    sender: null,
  };
}

export function extractComments(json: unknown): CandidateRecord[] {
  const entries = entriesOf(json, ['comments_reels_comments', 'comments_media_comments', 'comments_comments']);
  const out: CandidateRecord[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const labels = collectLabeledValues(entry);
    const comment = findLabel(labels, ['Comment'])?.value ?? '';
    const owner = findLabel(labels, ['Media Owner', 'Owner', 'Username'])?.value;
    const time = findLabel(labels, ['Time']);
    const record = base('comment', 'media_owner');
    if (owner) record.owners.push(owner);
    record.urls = [...collectHrefs(entry)];
    record.text = comment;
    record.previewText = truncate(comment);
    record.timestamp = toMillis(time?.timestamp ?? null) ?? findTimestamp(entry);
    out.push(record);
  }
  return out;
}

function extractOwnedLinks(json: unknown, keys: readonly string[], category: 'like' | 'saved'): CandidateRecord[] {
  const out: CandidateRecord[] = [];
  for (const entry of entriesOf(json, keys)) {
    if (!isRecord(entry)) continue;
    const labels = collectLabeledValues(entry);
    const owner = str(entry.title) ?? findLabel(labels, ['Username', 'Owner'])?.value ?? null;
    const urls = [...collectHrefs(entry)];
    const urlLabel = findLabel(labels, ['URL']);
    if (urlLabel?.value && /instagram\.com/i.test(urlLabel.value) && !urls.includes(urlLabel.value)) urls.push(urlLabel.value);
    const record = base(category, 'title');
    if (owner) record.owners.push(owner);
    record.urls = urls;
    record.previewText = urls[0] ?? owner ?? '';
    record.timestamp = findTimestamp(entry);
    out.push(record);
  }
  return out;
}

export function extractLikes(json: unknown): CandidateRecord[] {
  return extractOwnedLinks(json, ['likes_media_likes'], 'like');
}

export function extractSaved(json: unknown): CandidateRecord[] {
  return extractOwnedLinks(json, ['saved_saved_media', 'saved_saved_collections'], 'saved');
}

export interface MessageThreadResult {
  participants: string[];
  senders: string[];
  records: CandidateRecord[];
}

export function extractMessageThread(json: unknown, path: string): MessageThreadResult {
  const result: MessageThreadResult = { participants: [], senders: [], records: [] };
  if (!isRecord(json)) return result;

  const folder = /messages\/inbox\/([^/]+)\//i.exec(path)?.[1] ?? null;
  const threadPath = str(json.thread_path);
  const threadId = threadPath?.split('/').pop() ?? folder;
  const threadTitle = str(json.title);

  if (Array.isArray(json.participants)) {
    for (const p of json.participants) {
      const name = isRecord(p) ? str(p.name) : null;
      if (name) result.participants.push(name);
    }
  }

  const messages = Array.isArray(json.messages) ? json.messages : [];
  for (const message of messages) {
    if (!isRecord(message)) continue;
    const sender = str(message.sender_name);
    if (sender) result.senders.push(sender);

    const share = isRecord(message.share) ? message.share : null;
    const content = str(message.content) ?? '';
    const shareText = share ? (str(share.share_text) ?? '') : '';
    const link = share ? str(share.link) : null;
    const shareOwner = share ? str(share.original_content_owner) : null;
    if (!share && !content) continue;

    const record = base('dm_share', 'share_owner');
    if (shareOwner) record.owners.push(shareOwner);
    if (link) record.urls.push(link);
    record.text = [content, shareText].filter(Boolean).join('\n');
    record.previewText = truncate(shareText || content || link || '');
    record.timestamp = toMillis(num(message.timestamp), num(message.timestamp_ms));
    record.threadTitle = threadTitle;
    record.threadId = threadId;
    record.sender = sender;
    result.records.push(record);
  }
  return result;
}

export function extractOwnerName(json: unknown): string | null {
  const labels = collectLabeledValues(json);
  return findLabel(labels, ['Name'])?.value ?? null;
}

const LOOSE_FILE_FOLDERS: ReadonlyArray<[RegExp, string]> = [
  [/^(?:post_comments(?:_\d+)?|reels_comments)\.json$/i, 'comments'],
  [/^liked_posts\.json$/i, 'likes'],
  [/^saved_posts\.json$/i, 'saved'],
  [/^personal_information\.json$/i, 'personal_information'],
];

/**
 * Individually picked JSON files lose their folders; this restores the folder the parser expects.
 * Each loose `message_N.json` gets its own synthetic thread folder.
 */
export function normalizeLoosePath(path: string, index: number): string {
  const normalized = path.replace(/\\/g, '/');
  if (normalized.includes('/')) return normalized;
  if (/^message_\d+\.json$/i.test(normalized)) return `messages/inbox/thread_${index}/${normalized}`;
  for (const [pattern, folder] of LOOSE_FILE_FOLDERS) if (pattern.test(normalized)) return `${folder}/${normalized}`;
  return normalized;
}
