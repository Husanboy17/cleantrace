import { closestInteractive, query, queryFirst, safeClick } from '../dom/helpers';
import { cleanActivityPage, isOnPath } from './activityBatch';
import { guarded, pageUnavailable, waitFor } from './common';
import { normalizePath } from './matching';
import type { CleanerStrategy, StepOutcome, StepTarget, StrategyContext } from './types';

export const LIKES_ACTIVITY_URL = 'https://www.instagram.com/your_activity/interactions/likes/';

function postRoot(ctx: StrategyContext): ParentNode {
  const main = query(ctx.doc, ctx.config, 'mainContent')[0] ?? ctx.doc;
  return main.querySelector('article') ?? main;
}

async function unlikeOnPost(target: StepTarget, ctx: StrategyContext): Promise<StepOutcome> {
  if (pageUnavailable(ctx)) return { status: 'already_gone' };
  const state = await waitFor(ctx, () => {
    const root = postRoot(ctx);
    const active = queryFirst(root, ctx.config.queries.likeActive);
    const inactive = queryFirst(root, ctx.config.queries.likeInactive);
    if (active && (!inactive || active.compareDocumentPosition(inactive) & Node.DOCUMENT_POSITION_FOLLOWING)) return { active };
    if (inactive) return { active: null };
    return null;
  });
  if (!state) return pageUnavailable(ctx) ? { status: 'already_gone' } : { status: 'failed', reason: 'Like button not found' };
  if (!state.active) return { status: 'already_gone' };

  if (!safeClick(closestInteractive(state.active) ?? state.active)) return { status: 'failed', reason: 'Like button not clickable' };
  const unliked = await waitFor(ctx, () => (state.active?.isConnected && state.active.matches(ctx.config.queries.likeActive.join(',')) ? null : true));
  return unliked ? { status: 'cleaned' } : { status: 'failed', reason: `Post ${target.sourceUrl ?? ''} is still liked` };
}

export const likesCleaner: CleanerStrategy = {
  id: 'likes',
  canRunOn: (pathname) => isOnPath(pathname, LIKES_ACTIVITY_URL) || /^\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/[^/]+\/?$/i.test(pathname),
  execute(target, mode, ctx) {
    if (mode === 'archive' && target.sourceUrl) {
      const wanted = normalizePath(target.sourceUrl);
      if (normalizePath(ctx.location.pathname) !== wanted) return Promise.resolve({ status: 'needs_navigation', url: target.sourceUrl });
      return guarded(ctx, () => unlikeOnPost(target, ctx));
    }
    if (!isOnPath(ctx.location.pathname, LIKES_ACTIVITY_URL)) return Promise.resolve({ status: 'needs_navigation', url: LIKES_ACTIVITY_URL });
    return guarded(ctx, () => cleanActivityPage({ url: LIKES_ACTIVITY_URL, actionKey: 'unlike' }, target, mode, ctx));
  },
};
