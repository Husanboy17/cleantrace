import { keywordsFor, type KeywordKey } from '@/shared/selectors/schema';
import {
  detectInstagramRateLimitBanner,
  findInteractiveByKeywords,
  isVisible,
  query,
  safeClick,
  textContainsKeyword,
  waitForElement,
} from '../dom/helpers';
import { StepAbortedError, type StepOutcome, type StrategyContext } from './types';

export function keywords(ctx: StrategyContext, key: KeywordKey): string[] {
  return keywordsFor(ctx.config, key, ctx.locales);
}

export function checkAbort(ctx: StrategyContext): void {
  if (ctx.signal.aborted) throw new StepAbortedError();
}

export function rateLimitOutcome(ctx: StrategyContext): StepOutcome | null {
  const signal = detectInstagramRateLimitBanner(ctx.doc, ctx.config);
  return signal ? { status: 'rate_limited', signal } : null;
}

export function waitFor<T>(ctx: StrategyContext, predicate: () => T | null | undefined): Promise<T | null> {
  return waitForElement(predicate, { timeoutMs: ctx.timeoutMs, root: ctx.doc, signal: ctx.signal });
}

/** Finds a visible button by keyword inside open dialogs/menus first, then the whole page. */
export function findAction(ctx: StrategyContext, key: KeywordKey, scope: 'overlay' | 'page' = 'overlay'): HTMLElement | null {
  const words = keywords(ctx, key);
  const overlays = [...query(ctx.doc, ctx.config, 'dialog'), ...query(ctx.doc, ctx.config, 'menuItem').map((m) => m.parentElement ?? m)];
  const roots: ParentNode[] = scope === 'overlay' ? overlays : [...overlays, ctx.doc];
  for (const root of roots) {
    const el = findInteractiveByKeywords(words, root);
    if (el && isVisible(el)) return el;
  }
  return null;
}

/** Clicks the confirm button of the dialog that appears after a destructive action, if one appears. */
export async function confirmIfAsked(ctx: StrategyContext, preferred: KeywordKey): Promise<'confirmed' | 'none' | 'failed'> {
  const button = await waitForElement(() => findAction(ctx, preferred) ?? findAction(ctx, 'confirm'), {
    timeoutMs: Math.min(ctx.timeoutMs, 2000),
    root: ctx.doc,
    signal: ctx.signal,
  });
  if (!button) return 'none';
  await ctx.pause(250);
  return safeClick(button) ? 'confirmed' : 'failed';
}

export function pageUnavailable(ctx: StrategyContext): boolean {
  const main = query(ctx.doc, ctx.config, 'mainContent')[0] ?? ctx.doc.body;
  return textContainsKeyword(main?.textContent ?? '', keywords(ctx, 'unavailable'));
}

export async function guarded(ctx: StrategyContext, run: () => Promise<StepOutcome>): Promise<StepOutcome> {
  try {
    const before = rateLimitOutcome(ctx);
    if (before) return before;
    const outcome = await run();
    if (ctx.signal.aborted) return { status: 'aborted' };
    return rateLimitOutcome(ctx) ?? outcome;
  } catch (error) {
    if (error instanceof StepAbortedError || ctx.signal.aborted) return { status: 'aborted' };
    return { status: 'failed', reason: error instanceof Error ? error.message.slice(0, 300) : 'Unknown error' };
  }
}
