import { closestInteractive, dispatchHumanHover, normalizeText, pressEscape, query, queryAll, safeClick, waitForRemoval } from '../dom/helpers';
import { commentContainer, commentText, findOwnComments } from '../scanner';
import { cleanActivityPage, isOnPath } from './activityBatch';
import { checkAbort, confirmIfAsked, findAction, guarded, pageUnavailable, waitFor } from './common';
import { normalizePath } from './matching';
import type { CleanerStrategy, StepOutcome, StepTarget, StrategyContext } from './types';

export { COMMENTS_ACTIVITY_URL } from '@/shared/instagramUrls';
import { COMMENTS_ACTIVITY_URL } from '@/shared/instagramUrls';
const POST_PATH = /^\/(?:[^/]+\/)?(?:p|reel|tv)\/[^/]+\/?$/i;

function sameText(a: string, b: string): boolean {
  return normalizeText(a).replace(/…$/, '') === normalizeText(b).replace(/…$/, '');
}

/** Rows whose body text equals the comment we are deleting; authored by the user when we know their handle. */
function candidateRows(target: StepTarget, ctx: StrategyContext): Element[] {
  const main = query(ctx.doc, ctx.config, 'mainContent')[0] ?? ctx.doc.body;
  if (target.authorUsername) {
    return findOwnComments(main, target.authorUsername)
      .filter(({ text }) => sameText(text, target.previewText))
      .map(({ container }) => container);
  }
  const rows = new Set<Element>();
  for (const time of Array.from(main.querySelectorAll('time'))) {
    const row = commentContainer(time, main);
    if (row && !rows.has(row)) rows.add(row);
  }
  return [...rows].filter((row) => sameText(commentText(row, ''), target.previewText));
}

async function deleteOnPost(target: StepTarget, ctx: StrategyContext): Promise<StepOutcome> {
  if (pageUnavailable(ctx)) return { status: 'already_gone' };
  const rows = await waitFor(ctx, () => {
    const found = candidateRows(target, ctx);
    return found.length > 0 ? found : null;
  });
  if (!rows) return pageUnavailable(ctx) ? { status: 'already_gone' } : { status: 'not_found', reason: 'Comment not visible on the post page' };
  const row = rows[0]!;

  checkAbort(ctx);
  row.scrollIntoView?.({ block: 'center' });
  dispatchHumanHover(row);
  await ctx.pause(400);
  const optionsIcon = await waitFor(ctx, () => queryAll(row, ctx.config.queries.commentOptions)[0] ?? null);
  const optionsButton = closestInteractive(optionsIcon) ?? (optionsIcon as HTMLElement | null);
  if (!safeClick(optionsButton)) return { status: 'failed', reason: 'Comment options button not found' };

  const del = await waitFor(ctx, () => findAction(ctx, 'delete'));
  if (!del) {
    pressEscape(ctx.doc);
    return { status: 'failed', reason: 'Delete option not offered for this comment' };
  }
  await ctx.pause(300);
  if (!safeClick(del)) return { status: 'failed', reason: 'Delete option not clickable' };
  if ((await confirmIfAsked(ctx, 'delete')) === 'failed') return { status: 'failed', reason: 'Could not confirm deletion' };

  const removed = await waitForRemoval(row, { timeoutMs: ctx.timeoutMs, root: ctx.doc, signal: ctx.signal });
  return removed ? { status: 'cleaned' } : { status: 'failed', reason: 'Comment still visible after deleting' };
}

export const commentsCleaner: CleanerStrategy = {
  id: 'comments',
  canRunOn: (pathname) => isOnPath(pathname, COMMENTS_ACTIVITY_URL) || POST_PATH.test(pathname),
  execute(target, mode, ctx) {
    const postPath = mode === 'archive' && target.sourceUrl ? normalizePath(target.sourceUrl) : null;
    if (postPath && POST_PATH.test(postPath) && target.previewText.trim().length > 0) {
      if (normalizePath(ctx.location.pathname) !== postPath) return Promise.resolve({ status: 'needs_navigation', url: target.sourceUrl! });
      return guarded(ctx, () => deleteOnPost(target, ctx));
    }
    if (!isOnPath(ctx.location.pathname, COMMENTS_ACTIVITY_URL)) return Promise.resolve({ status: 'needs_navigation', url: COMMENTS_ACTIVITY_URL });
    return guarded(ctx, () => cleanActivityPage({ url: COMMENTS_ACTIVITY_URL, actionKey: 'delete' }, target, mode, ctx));
  },
};
