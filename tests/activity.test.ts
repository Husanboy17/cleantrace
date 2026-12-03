import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLED_SELECTORS } from '@/shared/selectors';
import { runScan } from '@/content/scanner';
import { STRATEGIES, type StepTarget, type StrategyContext } from '@/content/strategies';
import { rowCommentText } from '@/content/activity';
import { fakeLocation, h, mount } from './fixtures/dom';

const TARGET = 'target.user';

function context(path: string): StrategyContext {
  return {
    doc: document,
    location: fakeLocation(path),
    config: BUNDLED_SELECTORS,
    signal: new AbortController().signal,
    timeoutMs: 200,
    pause: async () => undefined,
  };
}

/** Bloks-like control: a plain div with a text span, no role, handler on the div. */
function textButton(label: string, onClick: () => void): HTMLElement {
  return h('div', { onclick: onClick }, h('span', {}, label));
}

function commentsActivity(rows: Array<{ author: string; text: string }>) {
  const list = h('div', { 'data-bloks-name': 'bk.components.Collection' });
  let selecting = false;
  const checkbox = (): HTMLElement => h('div', { 'aria-label': 'Toggle checkbox', onclick: (e) => (e.currentTarget as HTMLElement).toggleAttribute('data-on') });
  for (const row of rows) {
    list.append(h('div', { 'data-row': '' }, h('div', {}, h('span', {}, row.author), h('span', {}, row.text), h('span', {}, '3w'))));
  }
  const confirm = (): void => {
    const box = h('div', { role: 'dialog' }, h('button', { onclick: () => {
      list.querySelectorAll('[data-on]').forEach((cb) => cb.closest('[data-row]')?.remove());
      box.remove();
    } }, h('div', {}, 'Delete')), h('button', { onclick: () => box.remove() }, h('div', {}, 'Cancel')));
    document.body.append(box);
  };
  const main = h(
    'main',
    { role: 'main' },
    textButton('Select', () => {
      if (selecting) return;
      selecting = true;
      list.querySelectorAll('[data-row]').forEach((r) => r.prepend(checkbox()));
    }),
    list,
    textButton('Delete', confirm),
  );
  mount(main);
  return { list };
}

afterEach(() => document.body.replaceChildren());

describe('activity comments scan', () => {
  it('enters selection mode and keeps only rows on the target’s posts', async () => {
    commentsActivity([
      { author: 'someone.else', text: 'not this' },
      { author: TARGET, text: 'zo‘r video 🔥' },
      { author: 'other', text: 'skip' },
      { author: TARGET, text: 'wow' },
    ]);
    const result = await runScan({ kind: 'activityComments', targets: [TARGET], maxItems: 100 }, context('/your_activity/interactions/comments/'));
    expect(result).toMatchObject({ status: 'activityComments', comments: [{ target: TARGET, text: 'zo‘r video 🔥' }, { target: TARGET, text: 'wow' }] });
    if (result.status === 'activityComments') {
      expect(result.diagnostics.probes).toMatchObject({ checkboxes: 4, rowsSeen: 4, matched: 2 });
      expect(result.diagnostics.labels).toEqual(expect.arrayContaining(['Toggle checkbox']));
      expect(result.diagnostics.notes).toContain('row 1: H,X13*,T');
      expect(JSON.stringify(result.diagnostics)).not.toContain('wow');
    }
    expect(document.querySelector('[data-on]')).toBeNull();
  });

  it('notes when selection mode never opens', async () => {
    mount(h('main', { role: 'main' }, h('p', {}, 'nothing here')));
    const result = await runScan({ kind: 'activityComments', targets: [TARGET], maxItems: 100 }, context('/your_activity/interactions/comments/'));
    expect(result).toMatchObject({ status: 'activityComments', comments: [] });
    if (result.status === 'activityComments') expect(result.diagnostics.notes[0]).toContain('select mode not entered');
  });

  it('picks the comment text over handles and relative times', () => {
    const row = h('div', {}, h('span', {}, TARGET), h('span', {}, 'nice'), h('span', {}, '12w'));
    expect(rowCommentText(row, [TARGET])).toBe('nice');
  });

  const CAPTION = 'Priorities ✅ ........... #aventadorsvj #huracanevo #italy #racing #porsche #urus #lifestyle #race';

  it('takes the user’s comment, not the longer post caption shown first in the row', () => {
    const row = h('div', {}, h('span', {}, TARGET), h('span', {}, CAPTION), h('span', {}, '2d'), h('span', {}, 'me.user42'), h('span', {}, '🔥'), h('span', {}, '0h'));
    expect(rowCommentText(row, [TARGET])).toBe('🔥');
    const word = h('div', {}, h('span', {}, TARGET), h('span', {}, CAPTION), h('span', {}, '2d'), h('span', {}, 'me.user42'), h('span', {}, 'nice'), h('span', {}, '0h'));
    expect(rowCommentText(word, [TARGET])).toBe('nice');
  });

  it('prefers the "commented" label when Instagram provides it', () => {
    const row = h('div', { 'aria-label': 'me.user42 commented 8h, 😍 zo‘r' }, h('span', {}, TARGET), h('span', {}, CAPTION));
    expect(rowCommentText(row, [TARGET])).toBe('😍 zo‘r');
  });

  it('keeps real rows’ comment text and keeps handles and comments out of the debug labels', async () => {
    const list = h('div', { 'data-bloks-name': 'bk.components.Collection' });
    for (const [text, time] of [['🔥', '0h'], ['😍', '8h']] as const) {
      list.append(h('div', { 'data-row': '' },
        h('div', { 'aria-label': 'Toggle checkbox' }),
        h('div', { 'aria-label': `me.user42 commented ${time}, ${text}` },
          h('span', {}, TARGET), h('span', {}, CAPTION), h('span', {}, '2d'), h('span', {}, 'me.user42'), h('span', {}, text), h('span', {}, time))));
    }
    mount(h('main', { role: 'main' }, list));
    const result = await runScan({ kind: 'activityComments', targets: [TARGET], maxItems: 100 }, context('/your_activity/interactions/comments/'));
    expect(result).toMatchObject({ status: 'activityComments', comments: [{ target: TARGET, text: '🔥' }, { target: TARGET, text: '😍' }] });
    const json = JSON.stringify(result);
    expect(json).not.toContain('me.user42');
    expect(json).not.toContain('commented');
  });
});

describe('cleaning from the activity pages', () => {
  const base: StepTarget = { itemId: 'i', category: 'comment', targetUsername: TARGET, sourceUrl: null, threadTitle: null, timestamp: null, previewText: '' };

  it('deletes only the selected comment on the target’s post', async () => {
    const { list } = commentsActivity([
      { author: 'other', text: 'wow' },
      { author: TARGET, text: 'wow' },
      { author: TARGET, text: 'keep me' },
    ]);
    const outcome = await STRATEGIES.comments.execute({ ...base, previewText: 'wow' }, 'archive', context('/your_activity/interactions/comments/'));
    expect(outcome).toEqual({ status: 'cleaned', count: 1 });
    expect(Array.from(list.querySelectorAll('[data-row]')).map((r) => r.textContent?.replace('3w', ''))).toEqual(['otherwow', `${TARGET}keep me`]);
  });
});

describe('likes activity tiles', () => {
  const GRID = '/your_activity/interactions/likes/';
  const owners = ['target.user', 'other.person', 'target.user', 'x', 'y', 'z', 'target.user', 'q', 'r', 's'];

  /** Tile i opens a post modal (URL changes client-side); Escape closes it and restores the grid URL. */
  function likesGrid(ctx: StrategyContext, count: number, perPage = count, closable = true) {
    const loc = ctx.location as ReturnType<typeof fakeLocation>;
    const opened: number[] = [];
    const grid = h('div', { 'data-bloks-name': 'bk.components.Collection' });
    const open = (i: number): void => {
      opened.push(i);
      loc.go(`/p/POST${i}/`);
      const modal = h('div', { role: 'dialog' }, h('article', {},
        h('header', {}, h('a', { href: `/${owners[i]}/` }, owners[i]!)),
        h('section', {}, h('button', {}, h('svg', { 'aria-label': i === 2 ? 'Like' : 'Unlike', height: '24', width: '24' }))),
      ));
      document.body.append(modal);
    };
    const add = (from: number, to: number): void => {
      for (let i = from; i < to; i++) grid.append(h('div', { 'aria-label': 'Image with button', role: 'button', onclick: () => open(i) }));
    };
    add(0, Math.min(count, perPage));
    const main = h('main', { role: 'main' }, grid);
    main.addEventListener('scroll', () => add(grid.children.length, Math.min(count, grid.children.length + perPage)));
    document.addEventListener('keydown', (e) => {
      if (!closable || e.key !== 'Escape') return;
      document.querySelector('[role="dialog"]')?.remove();
      loc.go(GRID);
    });
    mount(main);
    return { opened };
  }

  it('opens the requested tile, reads the owner from the modal and returns to the grid', async () => {
    const ctx = context(GRID);
    const { opened } = likesGrid(ctx, 10, 4);
    const result = await runScan({ kind: 'likeTile', index: 6 }, ctx);
    expect(result).toMatchObject({ status: 'likeTile', opened: true, tiles: 8, postPath: '/p/POST6/', owner: 'target.user', liked: true, returned: true });
    expect(opened).toEqual([6]);
    expect(ctx.location.pathname).toBe(GRID);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('reports a post no longer liked and a grid it could not return to', async () => {
    const ctx = context(GRID);
    likesGrid(ctx, 3, 3, false);
    const result = await runScan({ kind: 'likeTile', index: 2 }, ctx);
    expect(result).toMatchObject({ status: 'likeTile', opened: true, owner: 'target.user', liked: false, returned: false });
  });

  it('falls back to large thumbnails when tiles carry no label, ignoring small avatars', async () => {
    const ctx = context(GRID);
    const loc = ctx.location as ReturnType<typeof fakeLocation>;
    const sized = (el: HTMLElement, px: number): HTMLElement => {
      el.getBoundingClientRect = () => ({ width: px, height: px, top: 0, left: 0, right: px, bottom: px, x: 0, y: 0, toJSON: () => ({}) });
      return el;
    };
    const opened: string[] = [];
    const tile = (code: string): HTMLElement => h('div', { role: 'button', onclick: () => {
      opened.push(code);
      loc.go(`/reel/${code}/`);
      document.body.append(h('div', { role: 'dialog' }, h('header', {}, h('a', { href: `/${TARGET}/` }, TARGET))));
    } }, sized(h('img', { src: 'https://scontent.cdninstagram.com/a.jpg', alt: '' }), 260));
    mount(h('main', { role: 'main' }, sized(h('img', { src: 'https://scontent.cdninstagram.com/avatar.jpg', alt: '' }), 32), h('div', {}, tile('R1'), tile('R2'))));
    const result = await runScan({ kind: 'likeTile', index: 1 }, ctx);
    expect(result).toMatchObject({ status: 'likeTile', opened: true, tiles: 2, postPath: '/reel/R2/', owner: TARGET });
    expect(opened).toEqual(['R2']);
  });

  it('reports the end of the list without clicking', async () => {
    const ctx = context(GRID);
    const { opened } = likesGrid(ctx, 2);
    const result = await runScan({ kind: 'likeTile', index: 5 }, ctx);
    expect(result).toMatchObject({ status: 'likeTile', opened: false, tiles: 2 });
    expect(opened).toEqual([]);
  });
});
