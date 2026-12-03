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

function likesActivity(tiles: Array<{ owner: string; img: string }>, options: { filterLabel?: string } = {}) {
  const grid = h('div', { 'data-bloks-name': 'bk.components.Collection' });
  let selecting = false;
  let filtered: string | null = null;
  const render = (): void => {
    grid.replaceChildren(
      ...tiles
        .filter((t) => !filtered || t.owner === filtered)
        .map((t) => {
          const tile = h('div', { 'aria-label': 'Image with button', 'data-owner': t.owner }, h('img', { src: `https://scontent.cdninstagram.com/v/t51/${t.img}?sig=${Math.random()}` }));
          tile.addEventListener('click', () => selecting && tile.toggleAttribute('data-on'));
          return tile;
        }),
    );
  };
  render();
  const openFilter = (): void => {
    const sheet = h('div', { role: 'dialog' }, textButton(options.filterLabel ?? 'All authors', () => {
      let chosen: string | null = null;
      const input = h('input', { type: 'search' }) as HTMLInputElement;
      const rows = h('div', {});
      const drawRows = (): void => {
        rows.replaceChildren(...[...new Set(tiles.map((t) => t.owner))].filter((o) => o.includes(input.value)).map((o) => textButton(o, () => (chosen = o))));
      };
      input.addEventListener('input', drawRows);
      drawRows();
      const authors = h('div', { role: 'dialog' }, input, rows, textButton('Apply', () => {
        filtered = chosen;
        authors.remove();
        sheet.remove();
        render();
      }));
      document.body.append(authors);
    }));
    document.body.append(sheet);
  };
  const unlike = (): void => {
    const box = h('div', { role: 'dialog' }, h('button', { onclick: () => {
      for (const tile of Array.from(grid.querySelectorAll('[data-on]'))) {
        const img = tile.querySelector('img')?.getAttribute('src') ?? '';
        const index = tiles.findIndex((t) => img.includes(t.img));
        if (index >= 0) tiles.splice(index, 1);
      }
      box.remove();
      render();
    } }, h('div', {}, 'Unlike')));
    document.body.append(box);
  };
  mount(h('main', { role: 'main' }, textButton('Sort & filter', openFilter), textButton('Select', () => (selecting = true)), grid, textButton('Unlike', unlike)));
  return { grid, tiles };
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
});

describe('activity likes scan', () => {
  it('filters by author and returns the target’s liked tiles with stable picture keys', async () => {
    likesActivity([
      { owner: TARGET, img: 'AAA_n.jpg' },
      { owner: 'other', img: 'BBB_n.jpg' },
      { owner: TARGET, img: 'CCC_n.jpg' },
    ]);
    const result = await runScan({ kind: 'activityLikes', targetUsername: TARGET, maxItems: 100 }, context('/your_activity/interactions/likes/'));
    expect(result).toMatchObject({ status: 'activityLikes', likes: [{ key: 'AAA_n.jpg' }, { key: 'CCC_n.jpg' }] });
    if (result.status === 'activityLikes') expect(result.likes[0]?.thumbnailUrl).toMatch(/^https:\/\/scontent\.cdninstagram\.com\//);
  });

  it('reports where the author filter failed', async () => {
    likesActivity([{ owner: TARGET, img: 'AAA_n.jpg' }], { filterLabel: 'Something unknown' });
    expect(await runScan({ kind: 'activityLikes', targetUsername: TARGET, maxItems: 100 }, context('/your_activity/interactions/likes/'))).toMatchObject({
      status: 'unavailable',
      reason: 'filter_failed',
      diagnostics: { notes: ['author filter failed at authors_option'] },
    });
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

  it('asks to open the likes page first, then unlikes exactly the chosen tile', async () => {
    const likeTarget: StepTarget = { ...base, category: 'like', thumbnailKey: 'CCC_n.jpg' };
    expect(await STRATEGIES.likes.execute(likeTarget, 'archive', context('/'))).toEqual({
      status: 'needs_navigation',
      url: 'https://www.instagram.com/your_activity/interactions/likes/',
    });
    const { tiles } = likesActivity([
      { owner: TARGET, img: 'AAA_n.jpg' },
      { owner: TARGET, img: 'CCC_n.jpg' },
      { owner: 'other', img: 'DDD_n.jpg' },
    ]);
    expect(await STRATEGIES.likes.execute(likeTarget, 'archive', context('/your_activity/interactions/likes/'))).toEqual({ status: 'cleaned' });
    expect(tiles.map((t) => t.img)).toEqual(['AAA_n.jpg', 'DDD_n.jpg']);
  });

  it('treats a tile that is no longer there as already gone', async () => {
    likesActivity([{ owner: TARGET, img: 'AAA_n.jpg' }]);
    expect(await STRATEGIES.likes.execute({ ...base, category: 'like', thumbnailKey: 'ZZZ_n.jpg' }, 'archive', context('/your_activity/interactions/likes/'))).toEqual({
      status: 'already_gone',
    });
  });
});
