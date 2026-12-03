import type { Diagnostics, ScanRequest, ScanResponse } from '@/shared/messaging/protocol';
import { query } from './dom/helpers';
import {
  applyAuthorFilter,
  checkboxes,
  controlLabels,
  enterSelectMode,
  findByLabel,
  gridItems,
  rowCommentText,
  rowFor,
  rowMentionsUser,
  rowShape,
  rowTexts,
  scrollForMore,
  thumbnailOf,
} from './activity';
import { checkAbort, rateLimitOutcome, waitFor } from './strategies/common';
import type { StrategyContext } from './strategies/types';

const MAX_SCROLLS = 40;
const HANDLE_LIKE = /^@?[a-z0-9._]{3,30}$/;

function diagnostics(ctx: StrategyContext, step: Diagnostics['step'], probes: Record<string, number>, notes: string[]): Diagnostics {
  return { step, path: ctx.location.pathname.slice(0, 300), probes, labels: controlLabels(ctx), notes: notes.slice(0, 20) };
}

export async function scanActivityComments(request: Extract<ScanRequest, { kind: 'activityComments' }>, ctx: StrategyContext): Promise<ScanResponse> {
  const notes: string[] = [];
  const main = query(ctx.doc, ctx.config, 'mainContent')[0] ?? null;
  await waitFor(ctx, () => findByLabel(ctx, 'select') ?? (checkboxes(ctx).length > 0 ? true : null));
  const limited = rateLimitOutcome(ctx);
  if (limited?.status === 'rate_limited') return limited;

  const selecting = await enterSelectMode(ctx, () => checkboxes(ctx).length > 0);
  if (!selecting) notes.push('select mode not entered (no checkboxes appeared)');

  const seen = new Set<string>();
  const found: Array<{ target: string; text: string }> = [];
  let rowsWithHandle = 0;
  let scrolls = 0;
  for (;;) {
    checkAbort(ctx);
    for (const box of checkboxes(ctx)) {
      const row = rowFor(box, main);
      const signature = rowTexts(row).join('\u0001');
      if (seen.has(signature)) continue;
      seen.add(signature);
      if (rowTexts(row).some((t) => HANDLE_LIKE.test(t))) rowsWithHandle++;
      const target = request.targets.find((name) => rowMentionsUser(row, name));
      if (!target) continue;
      const text = rowCommentText(row, request.targets);
      if (found.length < 5) notes.push(`row ${found.length + 1}: ${rowShape(row, request.targets)}`);
      if (text) found.push({ target, text });
      else notes.push('matched row has no comment text');
    }
    if (seen.size >= request.maxItems || scrolls >= MAX_SCROLLS) break;
    scrolls++;
    if (!(await scrollForMore(ctx, () => checkboxes(ctx).length))) break;
  }
  if (selecting && seen.size === 0) notes.push('checkboxes found but no rows read');
  if (seen.size > 0 && rowsWithHandle === 0) notes.push('rows show no username-like text; post author may not be visible');

  const probes = { checkboxes: checkboxes(ctx).length, rowsSeen: seen.size, rowsWithHandle, matched: found.length, scrolls };
  return { status: 'activityComments', comments: found.slice(0, 500), diagnostics: diagnostics(ctx, 'activityComments', probes, notes) };
}

export async function scanActivityLikes(request: Extract<ScanRequest, { kind: 'activityLikes' }>, ctx: StrategyContext): Promise<ScanResponse> {
  const notes: string[] = [];
  await waitFor(ctx, () => findByLabel(ctx, 'sortFilter') ?? (gridItems(ctx).length > 0 ? true : null));
  const limited = rateLimitOutcome(ctx);
  if (limited?.status === 'rate_limited') return limited;

  const filter = await applyAuthorFilter(ctx, request.targetUsername);
  if (!filter.ok) {
    return {
      status: 'unavailable',
      reason: 'filter_failed',
      diagnostics: diagnostics(ctx, 'activityLikes', { gridItems: gridItems(ctx).length }, [`author filter failed at ${filter.step}`]),
    };
  }

  await waitFor(ctx, () => (gridItems(ctx).length > 0 ? true : null));
  const likes = new Map<string, { thumbnailUrl: string; key: string }>();
  let withoutImage = 0;
  let scrolls = 0;
  for (;;) {
    checkAbort(ctx);
    withoutImage = 0;
    for (const item of gridItems(ctx)) {
      const thumb = thumbnailOf(item);
      if (!thumb) withoutImage++;
      else if (!likes.has(thumb.key)) likes.set(thumb.key, { thumbnailUrl: thumb.url, key: thumb.key });
    }
    if (likes.size >= request.maxItems || scrolls >= MAX_SCROLLS) break;
    scrolls++;
    if (!(await scrollForMore(ctx, () => gridItems(ctx).length))) break;
  }
  if (gridItems(ctx).length === 0) notes.push('no liked tiles after filtering');
  if (withoutImage > 0) notes.push(`${withoutImage} tiles without an image`);

  const probes = { gridItems: gridItems(ctx).length, withImage: likes.size, withoutImage, scrolls };
  return { status: 'activityLikes', likes: [...likes.values()].slice(0, request.maxItems), diagnostics: diagnostics(ctx, 'activityLikes', probes, notes) };
}
