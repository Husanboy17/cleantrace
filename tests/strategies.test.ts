import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLED_SELECTORS } from '@/shared/selectors';
import {
  detectInstagramRateLimitBanner,
  findInteractiveByKeywords,
  safeClick,
  waitForElement,
} from '@/content/dom/helpers';
import { STRATEGIES, type StepTarget, type StrategyContext } from '@/content/strategies';
import { StepExecutor } from '@/content/executor';
import { dialog, fakeLocation, h, mount } from './fixtures/dom';

const TARGET = 'target.user';

function target(overrides: Partial<StepTarget> = {}): StepTarget {
  return {
    itemId: 'item-1',
    category: 'comment',
    targetUsername: TARGET,
    sourceUrl: null,
    threadTitle: null,
    timestamp: null,
    previewText: '',
    ...overrides,
  };
}

function context(path: string, extra: Partial<StrategyContext> = {}): StrategyContext & { location: ReturnType<typeof fakeLocation> } {
  return {
    doc: document,
    location: fakeLocation(path),
    config: BUNDLED_SELECTORS,
    signal: new AbortController().signal,
    timeoutMs: 300,
    pause: async () => undefined,
    ...extra,
  } as StrategyContext & { location: ReturnType<typeof fakeLocation> };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('DOM helpers', () => {
  it('finds interactive elements by text or aria-label, case and quote insensitive', () => {
    mount(
      h('div', {}, h('button', {}, '  Delete  '), h('div', { role: 'button', 'aria-label': 'O‘chirish' }), h('span', {}, 'Unsend')),
    );
    expect(findInteractiveByKeywords(['delete'], document)?.textContent?.trim()).toBe('Delete');
    expect(findInteractiveByKeywords(["O'chirish"], document)?.getAttribute('aria-label')).toBe('O‘chirish');
    expect(findInteractiveByKeywords(['Unsend'], document)).toBeNull();
  });

  it('waits for elements via MutationObserver and times out with null', async () => {
    mount(h('main'));
    const pending = waitForElement(() => document.querySelector('[role="dialog"]'), { timeoutMs: 500 });
    setTimeout(() => document.querySelector('main')?.append(h('div', { role: 'dialog' })), 20);
    expect(await pending).not.toBeNull();
    expect(await waitForElement(() => document.querySelector('#never'), { timeoutMs: 30 })).toBeNull();
  });

  it('detects localized rate-limit banners', () => {
    mount(h('div', { role: 'dialog' }, 'Try Again Later. We limit how often you can do certain things.'));
    expect(detectInstagramRateLimitBanner(document, BUNDLED_SELECTORS)).toBe('try_again_later');
    mount(h('div', { role: 'alert' }, 'Действие заблокировано'));
    expect(detectInstagramRateLimitBanner(document, BUNDLED_SELECTORS)).toBe('action_blocked');
    mount(h('div', { role: 'dialog' }, 'Delete comment?'));
    expect(detectInstagramRateLimitBanner(document, BUNDLED_SELECTORS)).toBeNull();
  });

  it('refuses to click hidden or disabled elements', () => {
    let clicks = 0;
    const count = () => clicks++;
    const hidden = h('button', { hidden: true, onclick: count }, 'x');
    const disabled = h('button', { 'aria-disabled': 'true', onclick: count }, 'y');
    const ok = h('button', { onclick: count }, 'z');
    mount(hidden, disabled, ok);
    expect([safeClick(hidden), safeClick(disabled), safeClick(ok), safeClick(null)]).toEqual([false, false, true, false]);
    expect(clicks).toBe(1);
  });
});

function commentsPage(rows: Array<{ owner: string; text: string }>, options: { extraOnScroll?: Array<{ owner: string; text: string }> } = {}) {
  const list = h('div', { role: 'list' });
  const main = h('main', {}, h('button', { onclick: () => enterSelect() }, 'Select'), list, h('button', { onclick: () => askDelete() }, 'Delete'));
  let selecting = false;

  const addRow = (row: { owner: string; text: string }): void => {
    const item = h('div', { role: 'listitem' }, h('a', { href: `/${row.owner}/` }, row.owner), h('span', {}, row.text));
    if (selecting) item.prepend(checkbox());
    list.append(item);
  };
  const checkbox = (): HTMLElement => {
    const cb = h('div', { role: 'checkbox', 'aria-checked': 'false' });
    cb.addEventListener('click', () => cb.setAttribute('aria-checked', String(cb.getAttribute('aria-checked') !== 'true')));
    return cb;
  };
  const enterSelect = (): void => {
    selecting = true;
    for (const item of Array.from(list.children)) item.prepend(checkbox());
  };
  const askDelete = (): void => {
    document.body.append(
      dialog('Delete comments?', ['Delete', () => list.querySelectorAll('[aria-checked="true"]').forEach((cb) => cb.closest('[role="listitem"]')?.remove())], ['Cancel', () => undefined]),
    );
  };
  if (options.extraOnScroll) {
    const extra = options.extraOnScroll;
    main.addEventListener('scroll', () => extra.splice(0).forEach(addRow));
  }
  rows.forEach(addRow);
  mount(main);
  return { list };
}

describe('commentsCleaner', () => {
  const strategy = STRATEGIES.comments;

  it('asks for navigation when not on the comments activity page', async () => {
    expect(await strategy.execute(target(), 'live', context('/'))).toEqual({
      status: 'needs_navigation',
      url: 'https://www.instagram.com/your_activity/interactions/comments/',
    });
  });

  it('live mode batch-deletes up to 10 comments on the target and nothing else', async () => {
    const rows = [
      ...Array.from({ length: 12 }, (_, i) => ({ owner: TARGET, text: `comment ${i}` })),
      { owner: 'someone.else', text: 'keep me' },
      { owner: 'target.user2', text: 'similar handle, keep' },
    ];
    const { list } = commentsPage(rows);
    const outcome = await strategy.execute(target(), 'live', context('/your_activity/interactions/comments/'));
    expect(outcome).toEqual({ status: 'cleaned', count: 10 });
    const remaining = Array.from(list.querySelectorAll('[role="listitem"] span')).map((s) => s.textContent);
    expect(remaining).toEqual(['comment 10', 'comment 11', 'keep me', 'similar handle, keep']);
  });

  it('archive mode deletes only the comment matching the preview text', async () => {
    const { list } = commentsPage([
      { owner: TARGET, text: 'first' },
      { owner: TARGET, text: 'Zo‘r rasm! 🔥' },
    ]);
    const outcome = await strategy.execute(target({ previewText: "Zo'r rasm! 🔥" }), 'archive', context('/your_activity/interactions/comments'));
    expect(outcome).toEqual({ status: 'cleaned', count: 1 });
    expect(Array.from(list.querySelectorAll('span')).map((s) => s.textContent)).toEqual(['first']);
  });

  it('scrolls to load more rows before giving up', async () => {
    const { list } = commentsPage([{ owner: 'other', text: 'x' }], { extraOnScroll: [{ owner: TARGET, text: 'late' }] });
    expect(await strategy.execute(target(), 'live', context('/your_activity/interactions/comments/'))).toEqual({ status: 'cleaned', count: 1 });
    expect(list.textContent).not.toContain('late');
  });

  it('reports not_found when nothing matches', async () => {
    commentsPage([{ owner: 'other', text: 'x' }]);
    expect((await strategy.execute(target(), 'live', context('/your_activity/interactions/comments/'))).status).toBe('not_found');
  });

  it('stops immediately when a rate-limit dialog is on screen', async () => {
    commentsPage([{ owner: TARGET, text: 'x' }]);
    document.body.append(h('div', { role: 'dialog' }, 'Action Blocked'));
    expect(await strategy.execute(target(), 'live', context('/your_activity/interactions/comments/'))).toEqual({
      status: 'rate_limited',
      signal: 'action_blocked',
    });
    expect(document.querySelector('[role="checkbox"]')).toBeNull();
  });
});

interface Message {
  outgoing: boolean;
  text?: string;
  link?: string;
  time?: string;
  unavailable?: boolean;
}

function dmThread(title: string, messages: Message[], options: { rateLimitOnUnsend?: boolean; olderOnScroll?: Message[] } = {}) {
  const grid = h('div', { role: 'grid' });
  const menuLog: string[] = [];

  const row = (m: Message): HTMLElement => {
    const more = h('div', { role: 'button', hidden: true }, h('svg', { 'aria-label': 'More' }));
    const content = m.unavailable ? h('span', {}, 'Message unavailable') : m.link ? h('a', { href: m.link }, m.text ?? 'shared') : h('span', {}, m.text ?? '');
    const el = h('div', { role: 'row' }, m.time ? h('time', { datetime: m.time }) : null, content, more);
    el.addEventListener('mouseover', () => more.removeAttribute('hidden'));
    more.addEventListener('click', () => {
      const items = m.outgoing ? ['Unsend', 'Forward', 'Copy'] : ['Reply', 'Report', 'Copy'];
      menuLog.push(m.outgoing ? 'outgoing-menu' : 'incoming-menu');
      const menu = h('div', { role: 'dialog' });
      for (const label of items) {
        const item = h('div', { role: 'menuitem' }, label);
        item.addEventListener('click', () => {
          menu.remove();
          if (label === 'Report') menuLog.push('REPORT CLICKED');
          if (label !== 'Unsend') return;
          if (options.rateLimitOnUnsend) {
            document.body.append(h('div', { role: 'dialog' }, 'Try Again Later'));
            return;
          }
          document.body.append(dialog('Unsend message?', ['Unsend', () => el.remove()], ['Cancel', () => undefined]));
        });
        menu.append(item);
      }
      const onEscape = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') menu.remove();
      };
      document.addEventListener('keydown', onEscape, { once: true });
      document.body.append(menu);
    });
    return el;
  };

  messages.forEach((m) => grid.append(row(m)));
  if (options.olderOnScroll) {
    const older = options.olderOnScroll;
    grid.addEventListener('scroll', () => older.splice(0).reverse().forEach((m) => grid.prepend(row(m))));
  }
  mount(h('main', {}, h('header', {}, h('h2', {}, title)), grid));
  return { grid, menuLog };
}

describe('dmUnsender', () => {
  const strategy = STRATEGIES.dm;
  const reel = 'https://www.instagram.com/reel/DDD444/';

  it('unsends only the outgoing share and never touches incoming messages', async () => {
    const { grid, menuLog } = dmThread('Friend One', [
      { outgoing: true, link: '/reel/DDD444/', text: 'target.user reel' },
      { outgoing: false, link: '/reel/DDD444/', text: 'they sent it back' },
      { outgoing: true, text: 'unrelated' },
    ]);
    const outcome = await strategy.execute(
      target({ category: 'dm_share', sourceUrl: reel, threadTitle: 'Friend One' }),
      'archive',
      context('/direct/t/123/'),
    );
    expect(outcome).toEqual({ status: 'cleaned' });
    expect(menuLog).toEqual(['incoming-menu', 'outgoing-menu']);
    expect(menuLog).not.toContain('REPORT CLICKED');
    expect(Array.from(grid.children).map((r) => r.textContent)).toEqual(['they sent it back', 'unrelated']);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('reports not_found when only incoming messages match', async () => {
    const { grid } = dmThread('Friend One', [{ outgoing: false, link: '/stories/target.user/1/' }]);
    const outcome = await strategy.execute(target({ category: 'dm_share', threadTitle: 'Friend One' }), 'live', context('/direct/t/1/'));
    expect(outcome).toEqual({ status: 'not_found', reason: 'Only messages from other people matched' });
    expect(grid.children).toHaveLength(1);
  });

  it('matches unavailable content cards by archive timestamp', async () => {
    const at = Date.parse('2026-11-01T10:00:00Z');
    const { grid } = dmThread('Friend One', [
      { outgoing: true, unavailable: true, time: '2026-11-01T10:00:30Z' },
      { outgoing: true, unavailable: true, time: '2026-11-01T12:00:00Z' },
    ]);
    const outcome = await strategy.execute(
      target({ category: 'dm_share', threadTitle: 'Friend One', timestamp: at, sourceUrl: 'https://www.instagram.com/p/GONE/' }),
      'archive',
      context('/direct/t/1/'),
    );
    expect(outcome).toEqual({ status: 'cleaned' });
    expect(grid.querySelector('time')?.getAttribute('datetime')).toBe('2026-11-01T12:00:00Z');
  });

  it('scrolls up through history to find older messages', async () => {
    const { grid } = dmThread('Friend One', [{ outgoing: true, text: 'newest' }], {
      olderOnScroll: [{ outgoing: true, text: 'look @target.user' }],
    });
    expect(await strategy.execute(target({ category: 'dm_share', threadTitle: 'Friend One' }), 'live', context('/direct/t/1/'))).toEqual({
      status: 'cleaned',
    });
    expect(grid.textContent).toBe('newest');
  });

  it('opens the right thread from the inbox', async () => {
    const ctx = context('/direct/inbox/');
    const open = (e: Event): void => {
      e.preventDefault();
      ctx.location.go('/direct/t/42/');
      dmThread('Friend Two', [{ outgoing: true, link: '/target.user/' }]);
    };
    mount(h('main', {}, h('a', { href: '/direct/t/41/' }, 'Friend One'), h('a', { href: '/direct/t/42/', onclick: open }, 'Friend Two')));
    expect(await strategy.execute(target({ category: 'dm_share', threadTitle: 'Friend Two' }), 'live', ctx)).toEqual({ status: 'cleaned' });
  });

  it('asks to go to the inbox when the open thread is a different one', async () => {
    dmThread('Someone Else', [{ outgoing: true, link: '/target.user/' }]);
    expect(await strategy.execute(target({ category: 'dm_share', threadTitle: 'Friend One' }), 'live', context('/direct/t/9/'))).toEqual({
      status: 'needs_navigation',
      url: 'https://www.instagram.com/direct/inbox/',
    });
  });

  it('stops on a rate-limit dialog after unsend', async () => {
    dmThread('Friend One', [{ outgoing: true, link: '/target.user/' }], { rateLimitOnUnsend: true });
    expect(await strategy.execute(target({ category: 'dm_share' }), 'live', context('/direct/t/1/'))).toEqual({
      status: 'rate_limited',
      signal: 'try_again_later',
    });
  });

  it('returns aborted when the step is cancelled', async () => {
    dmThread('Friend One', [{ outgoing: true, link: '/target.user/' }]);
    const controller = new AbortController();
    controller.abort();
    expect(await strategy.execute(target({ category: 'dm_share' }), 'live', context('/direct/t/1/', { signal: controller.signal }))).toEqual({
      status: 'aborted',
    });
  });
});

function postPage(options: { liked?: boolean; unavailable?: boolean | string; repost?: 'on' | 'off' | null } = {}) {
  if (options.unavailable) {
    mount(h('main', {}, h('h2', {}, typeof options.unavailable === 'string' ? options.unavailable : "Sorry, this page isn't available.")));
    return;
  }
  const like = h('button', {}, h('svg', { 'aria-label': options.liked ? 'Unlike' : 'Like' }));
  like.addEventListener('click', () => like.replaceChildren(h('svg', { 'aria-label': 'Like' })));
  const repost =
    options.repost === undefined || options.repost === null
      ? null
      : h('button', { 'aria-label': 'Repost', 'aria-pressed': options.repost === 'on' ? 'true' : 'false' });
  repost?.addEventListener('click', () =>
    document.body.append(dialog('Remove repost?', ['Remove', () => repost.setAttribute('aria-pressed', 'false')], ['Cancel', () => undefined])),
  );
  const commentLike = h('button', {}, h('svg', { 'aria-label': 'Unlike' }));
  mount(h('main', {}, h('article', {}, like, repost, h('ul', {}, h('li', {}, 'nice', commentLike)))));
  return { like, repost, commentLike };
}

describe('likesCleaner', () => {
  const strategy = STRATEGIES.likes;
  const url = 'https://www.instagram.com/p/AAA111/';

  it('navigates to the liked post first', async () => {
    expect(await strategy.execute(target({ category: 'like', sourceUrl: url }), 'archive', context('/'))).toEqual({
      status: 'needs_navigation',
      url,
    });
  });

  it('unlikes the post itself, not a liked comment below it', async () => {
    const page = postPage({ liked: true });
    expect(await strategy.execute(target({ category: 'like', sourceUrl: url }), 'archive', context('/p/AAA111/'))).toEqual({ status: 'cleaned' });
    expect(page?.like.querySelector('svg')?.getAttribute('aria-label')).toBe('Like');
    expect(page?.commentLike.querySelector('svg')?.getAttribute('aria-label')).toBe('Unlike');
  });

  it('skips a post that stays unliked and treats deleted posts as already gone', async () => {
    postPage({ liked: false });
    expect(await strategy.execute(target({ category: 'like', sourceUrl: url }), 'archive', context('/p/AAA111/'))).toMatchObject({ status: 'not_found', reason: expect.stringContaining('not liked') });
    postPage({ unavailable: true });
    expect(await strategy.execute(target({ category: 'like', sourceUrl: url }), 'archive', context('/p/AAA111/'))).toEqual({ status: 'already_gone' });
    postPage({ unavailable: 'User not found' });
    expect(await strategy.execute(target({ category: 'like', sourceUrl: url }), 'archive', context('/p/AAA111/'))).toEqual({ status: 'already_gone' });
  });

  it('waits for an empty heart that fills once the page has loaded, then unlikes', async () => {
    const { like } = postPage({ liked: false })!;
    let pauses = 0;
    const ctx = context('/p/AAA111/', {
      pause: async () => {
        if (++pauses === 3) like.replaceChildren(h('svg', { 'aria-label': 'Unlike' }));
      },
    });
    expect(await strategy.execute(target({ category: 'like', sourceUrl: url }), 'archive', ctx)).toEqual({ status: 'cleaned' });
    expect(like.querySelector('svg')?.getAttribute('aria-label')).toBe('Like');
  });

  it('is not misled by "unavailable" text elsewhere on a liked post', async () => {
    const { like } = postPage({ liked: true })!;
    document.querySelector('main')?.append(h('p', {}, 'Post unavailable'));
    expect(await strategy.execute(target({ category: 'like', sourceUrl: url }), 'archive', context('/p/AAA111/'))).toEqual({ status: 'cleaned' });
    expect(like.querySelector('svg')?.getAttribute('aria-label')).toBe('Like');
  });

  it('uses the likes activity page in live mode', async () => {
    expect(await strategy.execute(target({ category: 'like' }), 'live', context('/'))).toEqual({
      status: 'needs_navigation',
      url: 'https://www.instagram.com/your_activity/interactions/likes/',
    });
  });
});

describe('repostCleaner', () => {
  const strategy = STRATEGIES.repost;
  const url = 'https://www.instagram.com/p/RRR/';

  it('turns an active repost off through the confirmation dialog', async () => {
    const page = postPage({ repost: 'on' });
    expect(await strategy.execute(target({ category: 'repost', sourceUrl: url }), 'archive', context('/p/RRR/'))).toEqual({ status: 'cleaned' });
    expect(page?.repost?.getAttribute('aria-pressed')).toBe('false');
  });

  it('leaves an inactive repost alone', async () => {
    let clicked = false;
    const page = postPage({ repost: 'off' });
    page?.repost?.addEventListener('click', () => (clicked = true));
    expect(await strategy.execute(target({ category: 'repost', sourceUrl: url }), 'archive', context('/p/RRR/'))).toEqual({ status: 'already_gone' });
    expect(clicked).toBe(false);
  });

  it('handles deleted posts and missing URLs', async () => {
    postPage({ unavailable: true });
    expect(await strategy.execute(target({ category: 'repost', sourceUrl: url }), 'archive', context('/p/RRR/'))).toEqual({ status: 'already_gone' });
    expect((await strategy.execute(target({ category: 'repost' }), 'archive', context('/p/RRR/'))).status).toBe('not_found');
  });
});

describe('StepExecutor', () => {
  it('runs one step at a time and can abort the active step', async () => {
    dmThread('Friend One', [{ outgoing: false, link: '/target.user/' }]);
    const loc = fakeLocation('/direct/t/1/');
    const executor = new StepExecutor({ location: loc, timeoutMs: 300, pause: () => new Promise((r) => setTimeout(r, 50)) });
    const first = executor.execute('dm', 'live', target({ category: 'dm_share' }));
    expect(await executor.execute('dm', 'live', target({ category: 'dm_share' }))).toMatchObject({ status: 'failed' });
    executor.abort();
    expect(await first).toEqual({ status: 'aborted' });
    expect(executor.busy).toBe(false);
  });
});
