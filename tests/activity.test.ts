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
  function likesGrid(count: number, perPage = count) {
    const opened: number[] = [];
    const grid = h('div', { 'data-bloks-name': 'bk.components.Collection' });
    const add = (from: number, to: number): void => {
      for (let i = from; i < to; i++) grid.append(h('div', { 'aria-label': 'Image with button', role: 'button', onclick: () => opened.push(i) }));
    };
    add(0, Math.min(count, perPage));
    const main = h('main', { role: 'main' }, grid);
    main.addEventListener('scroll', () => add(grid.children.length, Math.min(count, grid.children.length + perPage)));
    mount(main);
    return { opened };
  }

  it('opens the requested tile, scrolling until it has loaded', async () => {
    const { opened } = likesGrid(10, 4);
    const result = await runScan({ kind: 'likeTile', index: 6 }, context('/your_activity/interactions/likes/'));
    expect(result).toMatchObject({ status: 'likeTile', opened: true, tiles: 8 });
    expect(opened).toEqual([6]);
  });

  it('reports the end of the list without clicking', async () => {
    const { opened } = likesGrid(2);
    const result = await runScan({ kind: 'likeTile', index: 5 }, context('/your_activity/interactions/likes/'));
    expect(result).toMatchObject({ status: 'likeTile', opened: false, tiles: 2 });
    expect(opened).toEqual([]);
  });
});
