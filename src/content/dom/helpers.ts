import type { SelectorConfig, QueryKey, KeywordKey, Locale } from '@/shared/selectors/schema';
import { keywordsFor } from '@/shared/selectors/schema';
import type { RateLimitSignal } from '@/core/safety/rateLimiter';

export const INTERACTIVE_SELECTOR = 'button, [role="button"], [role="menuitem"], a[role="link"]';

export function normalizeText(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKC').replace(/[‘’ʻʼ`']/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

export function queryAll<T extends Element = HTMLElement>(root: ParentNode, selectors: readonly string[]): T[] {
  const found: T[] = [];
  for (const selector of selectors) {
    for (const el of Array.from(root.querySelectorAll<T & Element>(selector))) if (!found.includes(el)) found.push(el);
  }
  return found;
}

export function queryFirst<T extends Element = HTMLElement>(root: ParentNode, selectors: readonly string[]): T | null {
  for (const selector of selectors) {
    const el = root.querySelector<T & Element>(selector);
    if (el) return el;
  }
  return null;
}

export function query(root: ParentNode, config: SelectorConfig, key: QueryKey): HTMLElement[] {
  return queryAll<HTMLElement>(root, config.queries[key]);
}

function labelsOf(el: Element): string[] {
  const labels = [el.textContent, el.getAttribute('aria-label'), el.getAttribute('title')];
  for (const svg of Array.from(el.querySelectorAll('svg[aria-label], img[alt]'))) {
    labels.push(svg.getAttribute('aria-label') ?? svg.getAttribute('alt'));
  }
  return labels.map(normalizeText).filter(Boolean);
}

export interface KeywordMatchOptions {
  /** `exact` compares the whole label; `contains` accepts the keyword anywhere in it. */
  match?: 'exact' | 'contains';
  selector?: string;
}

export function findAllInteractiveByKeywords(keywords: readonly string[], root: ParentNode, options: KeywordMatchOptions = {}): HTMLElement[] {
  const wanted = keywords.map(normalizeText).filter(Boolean);
  const mode = options.match ?? 'exact';
  return Array.from(root.querySelectorAll<HTMLElement>(options.selector ?? INTERACTIVE_SELECTOR)).filter((el) =>
    labelsOf(el).some((label) => wanted.some((kw) => (mode === 'exact' ? label === kw : label.includes(kw)))),
  );
}

export function findInteractiveByKeywords(keywords: readonly string[], root: ParentNode, options: KeywordMatchOptions = {}): HTMLElement | null {
  return findAllInteractiveByKeywords(keywords, root, options)[0] ?? null;
}

export function findByKeyword(config: SelectorConfig, key: KeywordKey, root: ParentNode, locales?: readonly Locale[], options?: KeywordMatchOptions): HTMLElement | null {
  return findInteractiveByKeywords(keywordsFor(config, key, locales), root, options);
}

export function textContainsKeyword(text: string, keywords: readonly string[]): boolean {
  const haystack = normalizeText(text);
  return keywords.some((kw) => haystack.includes(normalizeText(kw)));
}

export interface WaitOptions {
  timeoutMs?: number;
  root?: Node;
  signal?: AbortSignal;
}

/** Resolves with the predicate's first non-null result, re-checking only when the DOM mutates. */
export function waitForElement<T>(predicate: () => T | null | undefined, options: WaitOptions = {}): Promise<T | null> {
  const { timeoutMs = 5000, signal } = options;
  const root = options.root ?? document;
  return new Promise((resolve) => {
    const immediate = predicate();
    if (immediate) return resolve(immediate);
    if (signal?.aborted) return resolve(null);

    let settled = false;
    const finish = (value: T | null): void => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = (): void => finish(null);
    const observer = new MutationObserver(() => {
      const value = predicate();
      if (value) finish(value);
    });
    observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
    const timer = setTimeout(() => finish(predicate() ?? null), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function waitForRemoval(element: Element, options: WaitOptions = {}): Promise<boolean> {
  return waitForElement(() => (element.isConnected ? null : true), options).then((v) => v === true);
}

export function detectInstagramRateLimitBanner(root: ParentNode, config: SelectorConfig): RateLimitSignal | null {
  const containers = queryAll<HTMLElement>(root, [...config.queries.dialog, ...config.queries.toast]);
  for (const container of containers) {
    const text = container.textContent ?? '';
    if (textContainsKeyword(text, keywordsFor(config, 'actionBlocked'))) return 'action_blocked';
    if (textContainsKeyword(text, keywordsFor(config, 'tryAgainLater'))) return 'try_again_later';
  }
  return null;
}

export function isVisible(el: Element): boolean {
  if (!el.isConnected) return false;
  if (el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
  const view = el.ownerDocument.defaultView;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = view?.getComputedStyle(node);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  }
  return true;
}

export function isDisabled(el: Element): boolean {
  return el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true';
}

function fire(el: Element, type: string, init: MouseEventInit = {}): void {
  const view = el.ownerDocument.defaultView;
  const PointerCtor = view && 'PointerEvent' in view ? (view.PointerEvent as typeof PointerEvent) : null;
  const MouseCtor = (view?.MouseEvent ?? MouseEvent) as typeof MouseEvent;
  const options = { bubbles: true, cancelable: true, composed: true, ...init };
  const event = type.startsWith('pointer') && PointerCtor ? new PointerCtor(type, options) : new MouseCtor(type.replace(/^pointer/, 'mouse'), options);
  el.dispatchEvent(event);
}

export function dispatchHumanHover(el: Element): void {
  for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
    fire(el, type, type.endsWith('enter') ? { bubbles: false } : {});
  }
}

/** Clicks only visible, enabled, connected elements; returns false instead of clicking anything doubtful. */
export function safeClick(el: Element | null): boolean {
  if (!el || !isVisible(el) || isDisabled(el)) return false;
  if (typeof (el as HTMLElement).scrollIntoView === 'function') (el as HTMLElement).scrollIntoView({ block: 'center', inline: 'nearest' });
  dispatchHumanHover(el);
  fire(el, 'pointerdown');
  fire(el, 'mousedown');
  fire(el, 'pointerup');
  fire(el, 'mouseup');
  (el as HTMLElement).click();
  return true;
}

export function pressEscape(doc: Document): void {
  const view = doc.defaultView;
  const KeyboardCtor = (view?.KeyboardEvent ?? KeyboardEvent) as typeof KeyboardEvent;
  (doc.activeElement ?? doc.body).dispatchEvent(new KeyboardCtor('keydown', { key: 'Escape', bubbles: true }));
}

export function closestInteractive(el: Element | null): HTMLElement | null {
  return (el?.closest(INTERACTIVE_SELECTOR) as HTMLElement | null) ?? null;
}
