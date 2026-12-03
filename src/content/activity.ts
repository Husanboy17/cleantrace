import type { KeywordKey } from '@/shared/selectors/schema';
import { isVisible, normalizeText, query, queryAll, safeClick } from './dom/helpers';
import { checkAbort, keywords, waitFor } from './strategies/common';
import type { StrategyContext } from './strategies/types';

export { COMMENTS_ACTIVITY_URL } from '@/shared/instagramUrls';

const CLICKABLE_TEXT = 'button, [role="button"], [aria-label], span, div';
const TIME_LIKE = /^\d+\s?[a-zа-яё‘']{1,6}\.?$/i;
const USERNAME = /^@?[a-z0-9._]{1,30}$/i;

function ownText(el: Element): string {
  let text = '';
  for (const node of Array.from(el.childNodes)) if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
  return text;
}

/**
 * Instagram's activity pages are server-driven (Bloks) markup: controls are often plain divs with a
 * text span inside, so we match the label text exactly and click the deepest element carrying it;
 * the click bubbles to whatever handler Instagram attached higher up.
 */
export function findByLabel(ctx: StrategyContext, key: KeywordKey, root: ParentNode = ctx.doc): HTMLElement | null {
  const wanted = new Set(keywords(ctx, key).map(normalizeText));
  let best: HTMLElement | null = null;
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(CLICKABLE_TEXT))) {
    const label = normalizeText(el.getAttribute('aria-label') ?? ownText(el));
    if (!label || !wanted.has(label) || !isVisible(el)) continue;
    if (!best || best.contains(el)) best = el;
  }
  return best;
}

export function overlayRoot(ctx: StrategyContext): ParentNode {
  const dialogs = query(ctx.doc, ctx.config, 'dialog');
  return dialogs[dialogs.length - 1] ?? ctx.doc;
}

export function checkboxes(ctx: StrategyContext): HTMLElement[] {
  return query(ctx.doc, ctx.config, 'checkbox').filter((el) => !el.closest('[role="dialog"]'));
}

/** The widest ancestor of a checkbox that still holds only that one checkbox: the activity row. */
export function rowFor(checkbox: Element, stop: Element | null): Element {
  let row: Element = checkbox;
  const selector = checkbox.matches('[aria-label]') ? `[aria-label="${checkbox.getAttribute('aria-label')}"]` : '[role="checkbox"], input[type="checkbox"]';
  for (let node = checkbox.parentElement; node && node !== stop; node = node.parentElement) {
    if (node.querySelectorAll(selector).length > 1) break;
    row = node;
  }
  return row;
}

export function rowTexts(row: Element): string[] {
  const texts: string[] = [];
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? '').trim();
    if (text) texts.push(text);
  }
  return texts;
}

export function rowMentionsUser(row: Element, username: string): boolean {
  const wanted = normalizeText(username);
  if (rowTexts(row).some((text) => normalizeText(text).replace(/^@/, '') === wanted)) return true;
  return Array.from(row.querySelectorAll('a[href]')).some((a) => normalizeText(a.getAttribute('href') ?? '').replace(/\/+$/, '').endsWith(`/${wanted}`));
}

/**
 * The comment body: the longest text in the row, skipping known handles and relative times like "3w".
 * Handle-shaped words only win when nothing else is there, so a one-word comment still comes through.
 */
export function rowCommentText(row: Element, handles: readonly string[] = []): string {
  const skip = new Set(handles.map((h) => normalizeText(h)));
  let best = '';
  let bestScore = -Infinity;
  for (const text of rowTexts(row)) {
    const normalized = normalizeText(text).replace(/^@/, '');
    if (skip.has(normalized) || TIME_LIKE.test(text)) continue;
    const score = text.length - (USERNAME.test(text) && !/\s/.test(text) ? 1000 : 0);
    if (score > bestScore) {
      best = text;
      bestScore = score;
    }
  }
  return best.slice(0, 500);
}

/**
 * Content-free description of a row for the debug report: one token per text block, e.g.
 * "H,X24,T" = the target handle, a 24-character text, a relative time. Picked block is marked with *.
 */
export function rowShape(row: Element, handles: readonly string[]): string {
  const skip = new Set(handles.map((h) => normalizeText(h)));
  const picked = rowCommentText(row, handles);
  return rowTexts(row)
    .slice(0, 12)
    .map((text) => {
      const normalized = normalizeText(text).replace(/^@/, '');
      const token = skip.has(normalized) ? 'H' : TIME_LIKE.test(text) ? 'T' : USERNAME.test(text) && !/\s/.test(text) ? 'h' : `X${text.length}`;
      return text === picked ? `${token}*` : token;
    })
    .join(',');
}

export function isSelected(checkbox: HTMLElement): boolean | null {
  const aria = checkbox.getAttribute('aria-checked');
  if (aria !== null) return aria === 'true';
  if (checkbox instanceof HTMLInputElement) return checkbox.checked;
  return null;
}

export async function enterSelectMode(ctx: StrategyContext, ready: () => boolean): Promise<boolean> {
  if (ready()) return true;
  const select = await waitFor(ctx, () => findByLabel(ctx, 'select'));
  if (!select || !safeClick(select)) return false;
  return (await waitFor(ctx, () => (ready() ? true : null))) === true;
}

export async function scrollForMore(ctx: StrategyContext, count: () => number): Promise<boolean> {
  const before = count();
  const items = checkboxes(ctx);
  items[items.length - 1]?.scrollIntoView?.({ block: 'end' });
  for (const scroller of [query(ctx.doc, ctx.config, 'mainContent')[0], ctx.doc.scrollingElement ?? ctx.doc.documentElement]) {
    if (!scroller) continue;
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event('scroll'));
  }
  ctx.doc.defaultView?.dispatchEvent(new Event('scroll'));
  await ctx.pause(1500 + Math.round(Math.random() * 1500));
  return (await waitFor(ctx, () => (count() > before ? true : null))) === true;
}

/** UI labels of controls on the page (aria-labels and short button texts), for the debug report. */
export function controlLabels(ctx: StrategyContext): string[] {
  const labels = new Set<string>();
  for (const el of Array.from(ctx.doc.querySelectorAll('[aria-label], button, [role="button"]'))) {
    const label = (el.getAttribute('aria-label') ?? ownText(el) ?? '').trim();
    // Handles are lowercase; UI labels start with a capital or contain spaces.
    if (!label || label.length > 40 || (label === label.toLowerCase() && USERNAME.test(label))) continue;
    labels.add(label);
    if (labels.size >= 60) break;
  }
  return [...labels];
}
