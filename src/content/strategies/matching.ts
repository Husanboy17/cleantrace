import { usernamesInUrl } from '@/core/parser/usernames';
import { normalizeText } from '../dom/helpers';
import type { CleanMode, StepTarget } from './types';

const INSTAGRAM_ORIGIN = 'https://www.instagram.com';

export function normalizePath(href: string): string | null {
  try {
    const url = new URL(href, INSTAGRAM_ORIGIN);
    if (!/(^|\.)instagram\.com$/i.test(url.hostname)) return null;
    return `${url.pathname.replace(/\/+$/, '').toLowerCase()}/`;
  } catch {
    return null;
  }
}

function mentionsHandle(text: string, handle: string): boolean {
  const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9._])@?${escaped}($|[^a-z0-9_]|\\.(?![a-z0-9_]))`).test(normalizeText(text));
}

export function previewMatches(row: Element, target: StepTarget): boolean {
  const preview = normalizeText(target.previewText).replace(/…$/, '');
  return preview.length >= 4 && normalizeText(row.textContent).includes(preview);
}

export type RowMatch = 'url' | 'handle' | 'text' | null;

/** Decides whether a DOM row (comment, DM message, liked item) refers to the target. */
export function matchRow(row: Element, target: StepTarget, mode: CleanMode): RowMatch {
  const sourcePath = target.sourceUrl ? normalizePath(target.sourceUrl) : null;
  for (const link of Array.from(row.querySelectorAll('a[href]'))) {
    const href = link.getAttribute('href') ?? '';
    if (sourcePath && normalizePath(href) === sourcePath) return 'url';
    if (usernamesInUrl(new URL(href, INSTAGRAM_ORIGIN).href).includes(target.targetUsername)) return 'url';
  }
  const text = row.textContent ?? '';
  if (mentionsHandle(text, target.targetUsername)) return 'handle';
  if (mode === 'archive' && previewMatches(row, target)) return 'text';
  return null;
}

export function rowTimestamp(row: Element): number | null {
  const value = row.querySelector('time[datetime]')?.getAttribute('datetime');
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

export const TIMESTAMP_TOLERANCE_MS = 2 * 60_000;
