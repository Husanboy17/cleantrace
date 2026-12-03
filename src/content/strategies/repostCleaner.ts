import { findAllInteractiveByKeywords, normalizeText, query, safeClick } from '../dom/helpers';
import { confirmIfAsked, guarded, keywords, pageUnavailable, waitFor } from './common';
import { normalizePath } from './matching';
import type { CleanerStrategy, StepOutcome, StepTarget, StrategyContext } from './types';

const PLAIN_REPOST_LABELS = new Set(['repost', 'репост']);

function findRepostToggle(ctx: StrategyContext): HTMLElement | null {
  const main = query(ctx.doc, ctx.config, 'mainContent')[0] ?? ctx.doc;
  return findAllInteractiveByKeywords(keywords(ctx, 'repost'), main.querySelector('article') ?? main)[0] ?? null;
}

function isActive(toggle: HTMLElement): boolean {
  const pressed = toggle.getAttribute('aria-pressed');
  if (pressed !== null) return pressed === 'true';
  const label = normalizeText(toggle.getAttribute('aria-label') ?? toggle.textContent);
  return !PLAIN_REPOST_LABELS.has(label);
}

async function removeRepost(target: StepTarget, ctx: StrategyContext): Promise<StepOutcome> {
  if (pageUnavailable(ctx)) return { status: 'already_gone' };
  const toggle = await waitFor(ctx, () => findRepostToggle(ctx));
  if (!toggle) return pageUnavailable(ctx) ? { status: 'already_gone' } : { status: 'not_found', reason: 'Repost control not found' };
  if (!isActive(toggle)) return { status: 'already_gone' };

  if (!safeClick(toggle)) return { status: 'failed', reason: 'Repost control not clickable' };
  if ((await confirmIfAsked(ctx, 'repost')) === 'failed') return { status: 'failed', reason: 'Could not confirm repost removal' };
  const off = await waitFor(ctx, () => {
    const current = findRepostToggle(ctx);
    return current && !isActive(current) ? true : null;
  });
  return off ? { status: 'cleaned' } : { status: 'failed', reason: `Repost on ${target.sourceUrl ?? 'post'} is still active` };
}

export const repostCleaner: CleanerStrategy = {
  id: 'repost',
  canRunOn: (pathname) => /^\/(?:[^/]+\/)?(?:p|reel|reels)\/[^/]+\/?$/i.test(pathname),
  execute(target, _mode, ctx) {
    if (!target.sourceUrl) return Promise.resolve({ status: 'not_found', reason: 'Repost cleanup needs a post URL' });
    if (normalizePath(ctx.location.pathname) !== normalizePath(target.sourceUrl)) {
      return Promise.resolve({ status: 'needs_navigation', url: target.sourceUrl });
    }
    return guarded(ctx, () => removeRepost(target, ctx));
  },
};
