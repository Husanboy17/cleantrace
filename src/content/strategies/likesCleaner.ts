import { closestInteractive, query, safeClick } from '../dom/helpers';
import { findPostLike } from '../scanner';
import { cleanActivityPage, isOnPath, unlikeFilteredTile } from './activityBatch';
import { guarded, pageUnavailable, waitFor } from './common';
import { normalizePath } from './matching';
import type { CleanerStrategy, StepOutcome, StepTarget, StrategyContext } from './types';

export { LIKES_ACTIVITY_URL } from '@/shared/instagramUrls';
import { LIKES_ACTIVITY_URL } from '@/shared/instagramUrls';

function postRoot(ctx: StrategyContext): ParentNode {
  return query(ctx.doc, ctx.config, 'mainContent')[0] ?? ctx.doc;
}

async function unlikeOnPost(target: StepTarget, ctx: StrategyContext): Promise<StepOutcome> {
  if (pageUnavailable(ctx)) return { status: 'already_gone' };
  const state = await waitFor(ctx, () => findPostLike(postRoot(ctx), ctx));
  if (!state) return pageUnavailable(ctx) ? { status: 'already_gone' } : { status: 'failed', reason: 'Like button not found' };
  if (!state.liked) return { status: 'already_gone' };

  const heart = state.svg;
  if (!safeClick(closestInteractive(heart) ?? (heart as HTMLElement))) return { status: 'failed', reason: 'Like button not clickable' };
  const unliked = await waitFor(ctx, () => {
    const now = findPostLike(postRoot(ctx), ctx);
    return now && !now.liked ? true : null;
  });
  return unliked ? { status: 'cleaned' } : { status: 'failed', reason: `Post ${target.sourceUrl ?? ''} is still liked` };
}

export const likesCleaner: CleanerStrategy = {
  id: 'likes',
  canRunOn: (pathname) => isOnPath(pathname, LIKES_ACTIVITY_URL) || /^\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/[^/]+\/?$/i.test(pathname),
  execute(target, mode, ctx) {
    if (target.thumbnailKey) {
      if (!isOnPath(ctx.location.pathname, LIKES_ACTIVITY_URL)) return Promise.resolve({ status: 'needs_navigation', url: LIKES_ACTIVITY_URL });
      return guarded(ctx, () => unlikeFilteredTile(target, ctx));
    }
    if (mode === 'archive' && target.sourceUrl) {
      const wanted = normalizePath(target.sourceUrl);
      if (normalizePath(ctx.location.pathname) !== wanted) return Promise.resolve({ status: 'needs_navigation', url: target.sourceUrl });
      return guarded(ctx, () => unlikeOnPost(target, ctx));
    }
    if (!isOnPath(ctx.location.pathname, LIKES_ACTIVITY_URL)) return Promise.resolve({ status: 'needs_navigation', url: LIKES_ACTIVITY_URL });
    return guarded(ctx, () => cleanActivityPage({ url: LIKES_ACTIVITY_URL, actionKey: 'unlike' }, target, mode, ctx));
  },
};
