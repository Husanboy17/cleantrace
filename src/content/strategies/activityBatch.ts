import { normalizeText, query, safeClick, waitForElement, waitForRemoval } from '../dom/helpers';
import {
  applyAuthorFilter,
  checkboxes,
  enterSelectMode,
  findByLabel,
  gridItems,
  isSelected,
  overlayRoot,
  rowCommentText,
  rowFor,
  rowMentionsUser,
  scrollForMore,
  thumbnailOf,
} from '../activity';
import { checkAbort, keywords, waitFor } from './common';
import { matchRow, previewMatches } from './matching';
import type { CleanMode, StepOutcome, StepTarget, StrategyContext } from './types';
import { textContainsKeyword } from '../dom/helpers';
import type { KeywordKey } from '@/shared/selectors/schema';

export const LIVE_BATCH_LIMIT = 10;
const MAX_SCROLLS = 15;

export interface ActivityPageSpec {
  url: string;
  actionKey: KeywordKey;
}

function sameText(a: string, b: string): boolean {
  return normalizeText(a).replace(/…$/, '') === normalizeText(b).replace(/…$/, '');
}

/**
 * Archive/scan items name one comment: prefer rows that show the target account, and only fall back to
 * a text-only match when exactly one row has that text, so an identical comment elsewhere is never hit.
 */
function pickRows(rows: Element[], target: StepTarget, mode: CleanMode): Element[] {
  if (mode === 'live') return rows.filter((row) => matchRow(row, target, 'live') !== null);
  const byText = rows.filter((row) => sameText(rowCommentText(row, [target.targetUsername]), target.previewText) || previewMatches(row, target));
  const withTarget = byText.filter((row) => rowMentionsUser(row, target.targetUsername));
  if (withTarget.length > 0) return withTarget.slice(0, 1);
  return byText.length === 1 ? byText : [];
}

function blockedByInstagram(ctx: StrategyContext): StepOutcome | null {
  const text = Array.from(query(ctx.doc, ctx.config, 'dialog')).map((d) => d.textContent ?? '').join(' ');
  if (textContainsKeyword(text, keywords(ctx, 'actionBlocked'))) return { status: 'rate_limited', signal: 'action_blocked' };
  if (textContainsKeyword(text, keywords(ctx, 'tryAgainLater'))) return { status: 'rate_limited', signal: 'try_again_later' };
  return null;
}

async function pressBulkAction(ctx: StrategyContext, actionKey: KeywordKey): Promise<StepOutcome | null> {
  const action = await waitFor(ctx, () => findByLabel(ctx, actionKey));
  if (!safeClick(action)) return { status: 'failed', reason: `${actionKey} button not found` };
  const confirm = await waitForElement(
    () => {
      const scope = overlayRoot(ctx);
      if (scope === ctx.doc) return null;
      return findByLabel(ctx, actionKey, scope) ?? findByLabel(ctx, 'confirm', scope);
    },
    { timeoutMs: Math.min(ctx.timeoutMs, 4000), root: ctx.doc, signal: ctx.signal },
  );
  if (confirm) {
    await ctx.pause(400);
    safeClick(confirm);
  }
  await ctx.pause(600);
  return blockedByInstagram(ctx);
}

/** "Your activity" → Comments: enter selection mode, tick the matching row(s), Delete, confirm. */
export async function cleanActivityPage(spec: ActivityPageSpec, target: StepTarget, mode: CleanMode, ctx: StrategyContext): Promise<StepOutcome> {
  const main = query(ctx.doc, ctx.config, 'mainContent')[0] ?? null;
  if (!(await enterSelectMode(ctx, () => checkboxes(ctx).length > 0))) return { status: 'failed', reason: 'Selection mode did not open' };

  const limit = mode === 'live' ? LIVE_BATCH_LIMIT : 1;
  let matches: Array<{ row: Element; box: HTMLElement }> = [];
  for (let scrolls = 0; ; scrolls++) {
    checkAbort(ctx);
    const pairs = checkboxes(ctx).map((box) => ({ box, row: rowFor(box, main) }));
    const picked = new Set(pickRows(pairs.map((p) => p.row), target, mode));
    matches = pairs.filter((p) => picked.has(p.row)).slice(0, limit);
    if (matches.length >= limit || scrolls >= MAX_SCROLLS || !(await scrollForMore(ctx, () => checkboxes(ctx).length))) break;
  }
  if (matches.length === 0) return { status: 'not_found', reason: 'No matching items on the activity page' };

  for (const { box } of matches) {
    checkAbort(ctx);
    if (isSelected(box) !== true && !safeClick(box)) return { status: 'failed', reason: 'Could not select item' };
    await ctx.pause(350);
    if (isSelected(box) === false) return { status: 'failed', reason: 'Item did not become selected' };
  }

  const blocked = await pressBulkAction(ctx, spec.actionKey);
  if (blocked) return blocked;

  const removed = await Promise.all(matches.map(({ row }) => waitForRemoval(row, { timeoutMs: ctx.timeoutMs, root: ctx.doc, signal: ctx.signal })));
  const count = removed.filter(Boolean).length;
  if (count === 0) return { status: 'failed', reason: 'Items are still present after the action' };
  return { status: 'cleaned', count };
}

function findTile(ctx: StrategyContext, key: string): HTMLElement | null {
  return gridItems(ctx).find((item) => thumbnailOf(item)?.key === key) ?? null;
}

/** "Your activity" → Likes, filtered to the target's posts: select the tile with this picture, Unlike, confirm. */
export async function unlikeFilteredTile(target: StepTarget, ctx: StrategyContext): Promise<StepOutcome> {
  const key = target.thumbnailKey;
  if (!key) return { status: 'failed', reason: 'Missing picture key' };
  await waitFor(ctx, () => findByLabel(ctx, 'sortFilter') ?? (gridItems(ctx).length > 0 ? true : null));
  const filter = await applyAuthorFilter(ctx, target.targetUsername);
  if (!filter.ok) return { status: 'failed', reason: `Author filter failed at ${filter.step}` };

  await waitFor(ctx, () => (gridItems(ctx).length > 0 ? true : null));
  let tile = findTile(ctx, key);
  for (let scrolls = 0; !tile && scrolls < MAX_SCROLLS; scrolls++) {
    checkAbort(ctx);
    if (!(await scrollForMore(ctx, () => gridItems(ctx).length))) break;
    tile = findTile(ctx, key);
  }
  if (!tile) return { status: 'already_gone' };

  // The likes grid gives no reliable "selection mode" signal, so press Select whenever it is offered.
  const select = findByLabel(ctx, 'select');
  if (select && checkboxes(ctx).length === 0) {
    if (!safeClick(select)) return { status: 'failed', reason: 'Select button not clickable' };
    await ctx.pause(800);
  }
  tile = findTile(ctx, key) ?? tile;
  if (!safeClick(tile)) return { status: 'failed', reason: 'Could not select the liked post' };
  await ctx.pause(400);

  const blocked = await pressBulkAction(ctx, 'unlike');
  if (blocked) return blocked;
  const gone = await waitFor(ctx, () => (findTile(ctx, key) ? null : true));
  return gone ? { status: 'cleaned' } : { status: 'failed', reason: 'Post still in the likes list after Unlike' };
}

export function isOnPath(pathname: string, url: string): boolean {
  return normalizeText(pathname).replace(/\/+$/, '') === normalizeText(new URL(url).pathname).replace(/\/+$/, '');
}
