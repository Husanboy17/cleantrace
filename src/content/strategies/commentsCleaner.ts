import { cleanActivityPage, isOnPath } from './activityBatch';
import { guarded } from './common';
import type { CleanerStrategy } from './types';

export const COMMENTS_ACTIVITY_URL = 'https://www.instagram.com/your_activity/interactions/comments/';

export const commentsCleaner: CleanerStrategy = {
  id: 'comments',
  canRunOn: (pathname) => isOnPath(pathname, COMMENTS_ACTIVITY_URL),
  execute(target, mode, ctx) {
    if (!this.canRunOn(ctx.location.pathname)) return Promise.resolve({ status: 'needs_navigation', url: COMMENTS_ACTIVITY_URL });
    return guarded(ctx, () => cleanActivityPage({ url: COMMENTS_ACTIVITY_URL, actionKey: 'delete' }, target, mode, ctx));
  },
};
