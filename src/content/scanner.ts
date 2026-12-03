import type { Diagnostics, ScanRequest, ScanResponse } from '@/shared/messaging/protocol';
import { normalizeText, pressEscape, query, queryAll, safeClick, textContainsKeyword, closestInteractive } from './dom/helpers';
import { checkAbort, keywords, rateLimitOutcome, waitFor } from './strategies/common';
import { StepAbortedError, type StrategyContext } from './strategies/types';
import { scanActivityComments } from './activityScan';
import { controlLabels, scrollForMore } from './activity';
import { canonicalPostPath } from '@/shared/instagramUrls';

const MAX_LABELS = 60;
const MAX_COMMENT_PAGES = 3;

export { canonicalPostPath };

function mainRoot(ctx: StrategyContext): ParentNode {
  return query(ctx.doc, ctx.config, 'mainContent')[0] ?? ctx.doc.body;
}

/** Icon names only (aria-labels of SVGs): enough to see which UI language and controls Instagram rendered, without page content. */
function svgLabels(root: ParentNode): string[] {
  const labels = new Set<string>();
  for (const svg of Array.from(root.querySelectorAll('svg[aria-label]'))) {
    const label = svg.getAttribute('aria-label')?.trim();
    if (label && label.length <= 80) labels.add(label);
    if (labels.size >= MAX_LABELS) break;
  }
  return [...labels];
}

function diagnostics(ctx: StrategyContext, step: Diagnostics['step'], probes: Record<string, number>, notes: string[]): Diagnostics {
  return { step, path: ctx.location.pathname.slice(0, 300), probes, labels: svgLabels(mainRoot(ctx)), notes: notes.slice(0, 20) };
}

function unavailableReason(ctx: StrategyContext): 'private' | 'not_found' | null {
  const text = (mainRoot(ctx) as Element).textContent ?? '';
  if (textContainsKeyword(text, keywords(ctx, 'privateAccount'))) return 'private';
  if (textContainsKeyword(text, keywords(ctx, 'unavailable'))) return 'not_found';
  return null;
}

function collectPostPaths(ctx: StrategyContext): string[] {
  const paths = new Set<string>();
  for (const link of Array.from(mainRoot(ctx).querySelectorAll(ctx.config.queries.postLink.join(', ')))) {
    const path = canonicalPostPath(link.getAttribute('href') ?? '');
    if (path) paths.add(path);
  }
  return [...paths];
}

function scrollPage(ctx: StrategyContext): void {
  const scroller = ctx.doc.scrollingElement ?? ctx.doc.documentElement;
  scroller.scrollTop = scroller.scrollHeight;
  ctx.doc.defaultView?.dispatchEvent(new Event('scroll'));
}

export async function scanProfile(request: Extract<ScanRequest, { kind: 'profile' }>, ctx: StrategyContext): Promise<ScanResponse> {
  const notes: string[] = [];
  const first = await waitFor(ctx, () => (collectPostPaths(ctx).length > 0 || unavailableReason(ctx) ? true : null));
  const limited = rateLimitOutcome(ctx);
  if (limited?.status === 'rate_limited') return limited;

  const reason = unavailableReason(ctx);
  if (reason && collectPostPaths(ctx).length === 0) {
    return { status: 'unavailable', reason, diagnostics: diagnostics(ctx, 'profile', { postLinks: 0 }, [`unavailable:${reason}`]) };
  }
  if (!first) notes.push('no post links appeared before timeout');

  let paths = collectPostPaths(ctx);
  const maxScrolls = Math.ceil(request.maxPosts / 12) + 2;
  let scrolls = 0;
  while (paths.length < request.maxPosts && scrolls < maxScrolls) {
    checkAbort(ctx);
    scrolls++;
    scrollPage(ctx);
    await ctx.pause(1500 + Math.round(Math.random() * 1000));
    const before = paths.length;
    await waitFor(ctx, () => (collectPostPaths(ctx).length > before ? true : null));
    paths = collectPostPaths(ctx);
    if (paths.length === before) {
      notes.push(`no new posts after scroll ${scrolls}`);
      break;
    }
  }

  const probes = {
    postLinks: paths.length,
    anchors: mainRoot(ctx).querySelectorAll('a[href]').length,
    scrolls,
    articles: mainRoot(ctx).querySelectorAll('article').length,
  };
  return { status: 'profile', posts: paths.slice(0, request.maxPosts), diagnostics: diagnostics(ctx, 'profile', probes, notes) };
}

function svgSize(svg: Element): number {
  const height = Number.parseFloat(svg.getAttribute('height') ?? '');
  const width = Number.parseFloat(svg.getAttribute('width') ?? '');
  if (Number.isFinite(height)) return height;
  if (Number.isFinite(width)) return width;
  return svg.getBoundingClientRect?.().height ?? 0;
}

/**
 * True when the heart sits in the post's action bar: the smallest ancestor that also holds a
 * Comment/Share/Save icon contains no other heart. For a comment's heart that ancestor is the whole
 * post (all comments plus the bar), which holds many hearts.
 */
function inActionBar(svg: Element, actions: readonly Element[], hearts: readonly Element[]): boolean {
  for (let node = svg.parentElement, depth = 0; node && depth < 10; node = node.parentElement, depth++) {
    if (!actions.some((icon) => node!.contains(icon))) continue;
    return hearts.filter((heart) => node!.contains(heart)).length === 1;
  }
  return false;
}

/**
 * The post's own heart. Preferred: the heart in the action bar next to Comment/Share/Save. Fallback:
 * the first large (24px) icon, since comment rows carry small (12px) hearts that may come earlier.
 */
export function findPostLike(root: ParentNode, ctx: StrategyContext): { svg: Element; liked: boolean } | null {
  const active = queryAll(root, ctx.config.queries.likeActive).map((svg) => ({ svg, liked: true }));
  const inactive = queryAll(root, ctx.config.queries.likeInactive).map((svg) => ({ svg, liked: false }));
  const all = [...active, ...inactive];
  if (all.length === 0) return null;
  const byOrder = (a: { svg: Element }, b: { svg: Element }): number => (a.svg.compareDocumentPosition(b.svg) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const actions = queryAll(root, ctx.config.queries.postActions);
  const hearts = all.map(({ svg }) => svg);
  const bar = actions.length > 0 ? all.filter(({ svg }) => inActionBar(svg, actions, hearts)) : [];
  if (bar.length > 0) return bar.sort(byOrder)[0] ?? null;
  const large = all.filter(({ svg }) => svgSize(svg) >= 16);
  const pool = large.length > 0 ? large : all;
  return pool.sort(byOrder)[0] ?? null;
}

const LIKE_SETTLE_CHECKS = 8;

/**
 * The post's like state once it has settled. After a full page load Instagram can draw an empty
 * heart first and fill it only when the viewer's own state arrives, so an empty heart is re-checked
 * for a few seconds before it is trusted.
 */
export async function settledPostLike(ctx: StrategyContext, root: () => ParentNode): Promise<{ svg: Element; liked: boolean } | null> {
  const first = await waitFor(ctx, () => findPostLike(root(), ctx));
  if (!first || first.liked) return first;
  for (let i = 0; i < LIKE_SETTLE_CHECKS; i++) {
    checkAbort(ctx);
    await ctx.pause(500);
    const now = findPostLike(root(), ctx);
    if (now?.liked) return now;
  }
  return findPostLike(root(), ctx) ?? first;
}

function profileHref(username: string): RegExp {
  return new RegExp(`^(?:https:\\/\\/www\\.instagram\\.com)?/${username.replace(/\./g, '\\.')}/?$`, 'i');
}

/** A comment row: the nearest list item, or the closest ancestor that also holds the comment's timestamp. */
export function commentContainer(anchor: Element, stop: ParentNode): Element | null {
  const li = anchor.closest('li');
  if (li) return li;
  let node: Element | null = anchor.parentElement;
  for (let depth = 0; node && node !== stop && depth < 8; depth++, node = node.parentElement) {
    if (node.querySelector('time')) return node;
  }
  return null;
}

/** Comment body text: the longest dir="auto" text block in the row that is not the author link itself. */
export function commentText(container: Element, author: string): string {
  let best = '';
  for (const el of Array.from(container.querySelectorAll('[dir="auto"]'))) {
    if (el.closest('a[href]')) continue;
    const text = (el.textContent ?? '').trim();
    if (text.length > best.length && normalizeText(text) !== normalizeText(author)) best = text;
  }
  if (best) return best;
  const clone = (container.textContent ?? '').replace(author, '').trim();
  return clone.slice(0, 500);
}

export function findOwnComments(root: ParentNode, ownUsername: string): Array<{ container: Element; text: string }> {
  const pattern = profileHref(ownUsername);
  const seen = new Set<Element>();
  const result: Array<{ container: Element; text: string }> = [];
  for (const anchor of Array.from(root.querySelectorAll('a[href]'))) {
    if (!pattern.test(anchor.getAttribute('href') ?? '')) continue;
    if (!normalizeText(anchor.textContent).includes(normalizeText(ownUsername))) continue;
    const container = commentContainer(anchor, root);
    if (!container || seen.has(container)) continue;
    if (!container.querySelector('time')) continue;
    seen.add(container);
    const text = commentText(container, ownUsername).slice(0, 500);
    if (text) result.push({ container, text });
  }
  return result;
}

const HANDLE_PATH = /^(?:https:\/\/www\.instagram\.com)?\/([a-z0-9._]{1,30})\/?$/i;
const RESERVED_PATHS = new Set(['explore', 'reels', 'direct', 'accounts', 'stories', 'p', 'reel', 'tv', 'your_activity']);

function handleOf(anchor: Element): string | null {
  const match = HANDLE_PATH.exec(anchor.getAttribute('href') ?? '');
  const handle = match?.[1]?.toLowerCase();
  return handle && !RESERVED_PATHS.has(handle) ? handle : null;
}

/**
 * The post author: the first profile link in the post header. Without a header, the first profile
 * link whose visible text is its own handle (comment authors come later in document order).
 */
export function postOwner(root: ParentNode): string | null {
  for (const anchor of Array.from(root.querySelectorAll('header a[href]'))) {
    const handle = handleOf(anchor);
    if (handle) return handle;
  }
  for (const anchor of Array.from(root.querySelectorAll('a[href]'))) {
    const handle = handleOf(anchor);
    if (handle && normalizeText(anchor.textContent) === handle) return handle;
  }
  return null;
}

async function expandComments(ctx: StrategyContext, root: ParentNode): Promise<number> {
  let clicks = 0;
  for (; clicks < MAX_COMMENT_PAGES; clicks++) {
    checkAbort(ctx);
    const more = queryAll(root, ctx.config.queries.loadMoreComments)[0];
    const button = closestInteractive(more ?? null) ?? (more as HTMLElement | undefined) ?? null;
    if (!button || !safeClick(button)) break;
    await ctx.pause(1800 + Math.round(Math.random() * 1200));
  }
  return clicks;
}

export async function scanPost(request: Extract<ScanRequest, { kind: 'post' }>, ctx: StrategyContext): Promise<ScanResponse> {
  const notes: string[] = [];
  const root = mainRoot(ctx);
  const seen = await waitFor(ctx, () => findPostLike(mainRoot(ctx), ctx) ?? (unavailableReason(ctx) ? 'gone' : null));
  const like = seen && seen !== 'gone' && request.wantLike ? await settledPostLike(ctx, () => mainRoot(ctx)) : seen;
  const limited = rateLimitOutcome(ctx);
  if (limited?.status === 'rate_limited') return limited;
  if (like === 'gone') return { status: 'unavailable', reason: 'not_found', diagnostics: diagnostics(ctx, 'post', {}, ['post unavailable']) };
  if (!like) notes.push('like button not recognised');

  let expanded = 0;
  let comments: Array<{ text: string }> = [];
  if (request.wantComments && request.ownUsername) {
    expanded = await expandComments(ctx, root);
    comments = findOwnComments(mainRoot(ctx), request.ownUsername).map(({ text }) => ({ text }));
    if (comments.length === 0) notes.push('no comments by own account found');
  }

  const scope = mainRoot(ctx);
  const probes = {
    likeActive: queryAll(scope, ctx.config.queries.likeActive).length,
    likeInactive: queryAll(scope, ctx.config.queries.likeInactive).length,
    ownProfileLinks: request.ownUsername
      ? Array.from(scope.querySelectorAll('a[href]')).filter((a) => profileHref(request.ownUsername!).test(a.getAttribute('href') ?? '')).length
      : 0,
    listItems: scope.querySelectorAll('li').length,
    timeElements: scope.querySelectorAll('time').length,
    commentOptions: queryAll(scope, ctx.config.queries.commentOptions).length,
    loadMoreClicks: expanded,
    ownComments: comments.length,
    ownerFound: postOwner(scope) ? 1 : 0,
  };
  return {
    status: 'post',
    liked: like ? like.liked : null,
    owner: postOwner(mainRoot(ctx)),
    comments: request.wantComments ? comments.slice(0, 50) : [],
    diagnostics: diagnostics(ctx, 'post', probes, notes),
  };
}

const MAX_TILE_SCROLLS = 40;

const MIN_TILE_PX = 80;

/**
 * Tiles of the likes grid. Some accounts get labelled tiles ("Image with button"); others get bare
 * thumbnails, so fall back to large images (an <img> or a background-image box) in the main area.
 * Avatars and icons are far smaller than a grid tile, which is what the size check relies on.
 */
function likeTiles(ctx: StrategyContext): HTMLElement[] {
  const labelled = queryAll(ctx.doc, ctx.config.queries.activityItem).filter((el) => !el.closest('[role="dialog"]'));
  if (labelled.length > 0) return labelled;
  return thumbnails(ctx);
}

function thumbnails(ctx: StrategyContext): HTMLElement[] {
  const tiles: HTMLElement[] = [];
  for (const el of Array.from(mainRoot(ctx).querySelectorAll<HTMLElement>('img, [style*="background-image"]'))) {
    if (el.closest('[role="dialog"], header, nav')) continue;
    const box = el.getBoundingClientRect();
    if (box.width < MIN_TILE_PX || box.height < MIN_TILE_PX) continue;
    if (tiles.some((tile) => tile.contains(el) || el.contains(tile))) continue;
    tiles.push(el);
  }
  return tiles;
}

/** The likes grid can sit in its own scroll box; scroll the nearest scrollable ancestor of the last tile. */
function scrollGridContainer(tiles: HTMLElement[]): void {
  const last = tiles[tiles.length - 1];
  if (!last) return;
  last.scrollIntoView?.({ block: 'end' });
  for (let node = last.parentElement; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 4) {
      node.scrollTop = node.scrollHeight;
      node.dispatchEvent(new Event('scroll'));
      return;
    }
  }
}

function tileProbes(ctx: StrategyContext): Record<string, number> {
  const root = mainRoot(ctx);
  return {
    labelledTiles: queryAll(ctx.doc, ctx.config.queries.activityItem).length,
    images: root.querySelectorAll('img').length,
    backgroundImages: root.querySelectorAll('[style*="background-image"]').length,
    largeImages: thumbnails(ctx).length,
  };
}

function postRoot(ctx: StrategyContext): ParentNode {
  const dialogs = query(ctx.doc, ctx.config, 'dialog');
  return dialogs[dialogs.length - 1] ?? mainRoot(ctx);
}

/** Back to the likes grid after a tile opened a post: Escape closes a post modal, otherwise go back in history. */
async function returnToGrid(ctx: StrategyContext, gridPath: string): Promise<boolean> {
  const onGrid = (): true | null => (ctx.location.pathname === gridPath && likeTiles(ctx).length > 0 ? true : null);
  if (query(ctx.doc, ctx.config, 'dialog').length > 0) {
    pressEscape(ctx.doc);
    if (await waitFor(ctx, onGrid)) return true;
  }
  if (ctx.location.pathname !== gridPath) ctx.doc.defaultView?.history.back();
  return (await waitFor(ctx, onGrid)) === true;
}

/**
 * Opens the n-th tile of the "Your activity → Likes" grid in place, reads the post's owner and like
 * state from the modal or the client-side page it opens, then returns to the grid. Tiles carry no
 * link or owner, so this is the only way to learn whose post a like belongs to.
 */
export async function scanLikeTile(request: Extract<ScanRequest, { kind: 'likeTile' }>, ctx: StrategyContext): Promise<ScanResponse> {
  const notes: string[] = [];
  const gridPath = ctx.location.pathname;
  const report = (probes: Record<string, number>): Diagnostics => ({ step: 'likeTile', path: gridPath.slice(0, 300), probes, labels: controlLabels(ctx), notes: notes.slice(0, 20) });
  const empty = { postPath: null, owner: null, liked: null, returned: true };
  await waitFor(ctx, () => (likeTiles(ctx).length > 0 ? true : null));
  const limited = rateLimitOutcome(ctx);
  if (limited?.status === 'rate_limited') return limited;

  let scrolls = 0;
  while (likeTiles(ctx).length <= request.index && scrolls < MAX_TILE_SCROLLS) {
    checkAbort(ctx);
    scrolls++;
    scrollGridContainer(likeTiles(ctx));
    if (!(await scrollForMore(ctx, () => likeTiles(ctx).length))) break;
  }
  const tiles = likeTiles(ctx);
  const tile = tiles[request.index];
  if (!tile || !safeClick(tile)) {
    notes.push(tiles.length === 0 ? 'no like tiles recognised' : tile ? 'tile click refused' : 'end of likes list');
    return { status: 'likeTile', opened: false, tiles: tiles.length, ...empty, diagnostics: report({ tiles: tiles.length, scrolls, ...tileProbes(ctx) }) };
  }

  const postPath = await waitFor(ctx, () => canonicalPostPath(ctx.location.pathname));
  if (!postPath) {
    notes.push('tile click did not open a post');
    return { status: 'likeTile', opened: true, tiles: tiles.length, ...empty, diagnostics: report({ tiles: tiles.length, scrolls, ...tileProbes(ctx) }) };
  }
  const owner = await waitFor(ctx, () => postOwner(postRoot(ctx)));
  const like = findPostLike(postRoot(ctx), ctx);
  const inModal = query(ctx.doc, ctx.config, 'dialog').length > 0 ? 1 : 0;
  const warning = rateLimitOutcome(ctx);
  if (warning?.status === 'rate_limited') return warning;
  if (!owner) notes.push('post owner not recognised');
  const returned = await returnToGrid(ctx, gridPath);
  if (!returned) notes.push('could not return to the likes grid');
  return {
    status: 'likeTile',
    opened: true,
    tiles: tiles.length,
    postPath,
    owner,
    liked: like ? like.liked : null,
    returned,
    diagnostics: report({ tiles: tiles.length, scrolls, inModal, ownerFound: owner ? 1 : 0, likeFound: like ? 1 : 0 }),
  };
}

export async function runScan(request: ScanRequest, ctx: StrategyContext): Promise<ScanResponse> {
  try {
    switch (request.kind) {
      case 'profile':
        return await scanProfile(request, ctx);
      case 'post':
        return await scanPost(request, ctx);
      case 'activityComments':
        return await scanActivityComments(request, ctx);
      case 'likeTile':
        return await scanLikeTile(request, ctx);
    }
  } catch (error) {
    if (error instanceof StepAbortedError || ctx.signal.aborted) return { status: 'aborted' };
    return { status: 'failed', reason: error instanceof Error ? error.message.slice(0, 300) : 'Unknown error' };
  }
}
