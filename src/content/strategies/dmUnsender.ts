import {
  closestInteractive,
  dispatchHumanHover,
  normalizeText,
  pressEscape,
  query,
  queryAll,
  queryFirst,
  safeClick,
  textContainsKeyword,
  waitForRemoval,
} from '../dom/helpers';
import { checkAbort, confirmIfAsked, findAction, guarded, keywords, waitFor } from './common';
import { matchRow, rowTimestamp, TIMESTAMP_TOLERANCE_MS } from './matching';
import type { CleanMode, CleanerStrategy, StepOutcome, StepTarget, StrategyContext } from './types';

export const DM_INBOX_URL = 'https://www.instagram.com/direct/inbox/';
const MAX_HISTORY_SCROLLS = 8;

function threadHeaderMatches(ctx: StrategyContext, title: string): boolean {
  const wanted = normalizeText(title);
  const headings = queryAll<HTMLElement>(ctx.doc, ['header', 'h1', 'h2', '[role="heading"]']);
  return headings.some((h) => normalizeText(h.textContent).includes(wanted)) || normalizeText(ctx.doc.title).includes(wanted);
}

async function openThreadFromInbox(target: StepTarget, ctx: StrategyContext): Promise<StepOutcome | null> {
  if (!target.threadTitle) return { status: 'not_found', reason: 'Thread title unknown' };
  const wanted = normalizeText(target.threadTitle);
  const link = await waitFor(ctx, () => query(ctx.doc, ctx.config, 'threadLink').find((a) => normalizeText(a.textContent).includes(wanted)) ?? null);
  if (!link) return { status: 'not_found', reason: 'Thread not found in inbox' };
  if (!safeClick(link)) return { status: 'failed', reason: 'Thread link not clickable' };
  const opened = await waitFor(ctx, () => (ctx.location.pathname.startsWith('/direct/t/') && query(ctx.doc, ctx.config, 'messageList')[0] ? true : null));
  return opened ? null : { status: 'failed', reason: 'Thread did not open' };
}

function isCandidate(row: HTMLElement, target: StepTarget, mode: CleanMode, ctx: StrategyContext): boolean {
  if (matchRow(row, target, mode)) return true;
  if (mode !== 'archive' || target.timestamp === null) return false;
  const at = rowTimestamp(row);
  return (
    at !== null &&
    Math.abs(at - target.timestamp) <= TIMESTAMP_TOLERANCE_MS &&
    textContainsKeyword(row.textContent ?? '', keywords(ctx, 'unavailable'))
  );
}

type UnsendAttempt = 'unsent' | 'not_outgoing' | 'failed';

/**
 * Only rows whose menu offers "Unsend" are touched: Instagram shows that option exclusively on the
 * current user's own messages, so incoming messages are recognised and left alone.
 */
async function tryUnsend(row: HTMLElement, ctx: StrategyContext): Promise<UnsendAttempt> {
  row.scrollIntoView?.({ block: 'center' });
  dispatchHumanHover(row);
  const more = await waitFor(ctx, () => closestInteractive(queryFirst(row, ctx.config.queries.moreOptions)));
  if (!more || !safeClick(more)) return 'not_outgoing';
  await ctx.pause(300);

  const unsend = await waitFor(ctx, () => findAction(ctx, 'unsend'));
  if (!unsend) {
    pressEscape(ctx.doc);
    return 'not_outgoing';
  }
  if (!safeClick(unsend)) return 'failed';
  if ((await confirmIfAsked(ctx, 'unsend')) === 'failed') return 'failed';
  return (await waitForRemoval(row, { timeoutMs: ctx.timeoutMs, root: ctx.doc, signal: ctx.signal })) ? 'unsent' : 'failed';
}

async function unsendInThread(target: StepTarget, mode: CleanMode, ctx: StrategyContext): Promise<StepOutcome> {
  const list = await waitFor(ctx, () => query(ctx.doc, ctx.config, 'messageList')[0] ?? null);
  if (!list) return { status: 'failed', reason: 'Message list not found' };

  const inspected = new WeakSet<Element>();
  let sawIncomingMatch = false;
  for (let scrolls = 0; scrolls <= MAX_HISTORY_SCROLLS; scrolls++) {
    const rows = query(list, ctx.config, 'messageRow').reverse();
    for (const row of rows) {
      checkAbort(ctx);
      if (inspected.has(row) || !isCandidate(row, target, mode, ctx)) continue;
      inspected.add(row);
      const result = await tryUnsend(row, ctx);
      if (result === 'unsent') return { status: 'cleaned' };
      if (result === 'failed') return { status: 'failed', reason: 'Unsend did not complete' };
      sawIncomingMatch = true;
    }
    const before = query(list, ctx.config, 'messageRow').length;
    list.scrollTop = 0;
    list.dispatchEvent(new Event('scroll'));
    const loaded = await waitFor(ctx, () => (query(list, ctx.config, 'messageRow').length > before ? true : null));
    if (!loaded) break;
  }
  return {
    status: 'not_found',
    reason: sawIncomingMatch ? 'Only messages from other people matched' : 'No matching outgoing message in thread',
  };
}

export const dmUnsender: CleanerStrategy = {
  id: 'dm',
  canRunOn: (pathname) => pathname.startsWith('/direct/'),
  execute(target, mode, ctx) {
    if (!this.canRunOn(ctx.location.pathname)) return Promise.resolve({ status: 'needs_navigation', url: DM_INBOX_URL });
    return guarded(ctx, async () => {
      const inThread = ctx.location.pathname.startsWith('/direct/t/');
      if (inThread && target.threadTitle && !threadHeaderMatches(ctx, target.threadTitle)) {
        return { status: 'needs_navigation', url: DM_INBOX_URL };
      }
      if (!inThread) {
        const failure = await openThreadFromInbox(target, ctx);
        if (failure) return failure;
      }
      return unsendInThread(target, mode, ctx);
    });
  },
};
