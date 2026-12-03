import { normalizeText, query, safeClick, waitForRemoval } from '../dom/helpers';
import { checkAbort, findAction, keywords, waitFor } from './common';
import { matchRow, previewMatches } from './matching';
import type { CleanMode, StepOutcome, StepTarget, StrategyContext } from './types';
import { findInteractiveByKeywords } from '../dom/helpers';
import type { KeywordKey } from '@/shared/selectors/schema';

export const LIVE_BATCH_LIMIT = 10;
const MAX_SCROLLS = 5;

export interface ActivityPageSpec {
  url: string;
  actionKey: KeywordKey;
}

function rowsWithCheckboxes(ctx: StrategyContext): Array<{ row: HTMLElement; checkbox: HTMLElement }> {
  const rowSelector = ctx.config.queries.messageRow.join(', ');
  return query(ctx.doc, ctx.config, 'checkbox').map((checkbox) => ({
    checkbox,
    row: (checkbox.closest(rowSelector) as HTMLElement | null) ?? checkbox.parentElement ?? checkbox,
  }));
}

function isChecked(checkbox: HTMLElement): boolean {
  return checkbox.getAttribute('aria-checked') === 'true' || (checkbox instanceof HTMLInputElement && checkbox.checked);
}

async function scrollForMore(ctx: StrategyContext, knownRows: number): Promise<boolean> {
  const container = query(ctx.doc, ctx.config, 'mainContent')[0] ?? ctx.doc.scrollingElement ?? ctx.doc.body;
  container.scrollTop = container.scrollHeight;
  container.dispatchEvent(new Event('scroll'));
  const grown = await waitFor(ctx, () => (rowsWithCheckboxes(ctx).length > knownRows ? true : null));
  return grown === true;
}

/**
 * Shared flow for "Your activity" pages (comments, likes): enter selection mode, tick matching rows
 * (one in archive mode, up to 10 in live mode), press the bulk action and confirm.
 */
export async function cleanActivityPage(spec: ActivityPageSpec, target: StepTarget, mode: CleanMode, ctx: StrategyContext): Promise<StepOutcome> {
  const selectButton = findInteractiveByKeywords(keywords(ctx, 'select'), ctx.doc);
  if (selectButton && rowsWithCheckboxes(ctx).length === 0) {
    safeClick(selectButton);
    await waitFor(ctx, () => (rowsWithCheckboxes(ctx).length > 0 ? true : null));
  }

  const limit = mode === 'live' ? LIVE_BATCH_LIMIT : 1;
  let matches: Array<{ row: HTMLElement; checkbox: HTMLElement }> = [];
  for (let scrolls = 0; ; scrolls++) {
    checkAbort(ctx);
    const rows = rowsWithCheckboxes(ctx);
    // With archive text available, the exact comment must match; owner alone could hit a sibling comment.
    const strict = mode === 'archive' && target.previewText.trim().length >= 4;
    matches = rows
      .filter(({ row }) => (strict ? previewMatches(row, target) : matchRow(row, target, mode) !== null))
      .slice(0, limit);
    if (matches.length >= limit || scrolls >= MAX_SCROLLS || !(await scrollForMore(ctx, rows.length))) break;
  }
  if (matches.length === 0) return { status: 'not_found', reason: 'No matching items on the activity page' };

  for (const { checkbox } of matches) {
    checkAbort(ctx);
    if (!isChecked(checkbox) && !safeClick(checkbox)) return { status: 'failed', reason: 'Could not select item' };
    await ctx.pause(300);
    if (!isChecked(checkbox)) return { status: 'failed', reason: 'Item did not become selected' };
  }

  const action = findInteractiveByKeywords(keywords(ctx, spec.actionKey), ctx.doc);
  if (!safeClick(action)) return { status: 'failed', reason: `${spec.actionKey} button not found` };

  const confirm = await waitFor(ctx, () => findAction(ctx, spec.actionKey) ?? findAction(ctx, 'confirm'));
  if (confirm) {
    await ctx.pause(250);
    safeClick(confirm);
  }

  const removed = await Promise.all(matches.map(({ row }) => waitForRemoval(row, { timeoutMs: ctx.timeoutMs, root: ctx.doc, signal: ctx.signal })));
  const count = removed.filter(Boolean).length;
  if (count === 0) return { status: 'failed', reason: 'Items are still present after the action' };
  return { status: 'cleaned', count };
}

export function isOnPath(pathname: string, url: string): boolean {
  return normalizeText(pathname).replace(/\/+$/, '') === normalizeText(new URL(url).pathname).replace(/\/+$/, '');
}
