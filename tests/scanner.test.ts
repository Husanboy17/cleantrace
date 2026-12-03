import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLED_SELECTORS } from '@/shared/selectors';
import { canonicalPostPath, findPostLike, postOwner, runScan } from '@/content/scanner';
import { STRATEGIES, type StepTarget, type StrategyContext } from '@/content/strategies';
import { dialog, fakeLocation, h, mount } from './fixtures/dom';

const ME = 'me.user';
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

function heart(label: 'Like' | 'Unlike', size: number): HTMLElement {
  return h('svg', { 'aria-label': label, height: String(size), width: String(size) });
}

function comment(author: string, text: string, options: { liked?: boolean; deletable?: boolean } = {}): HTMLElement {
  const li = h(
    'li',
    {},
    h('a', { href: `/${author}/`, role: 'link' }, h('span', { dir: 'auto' }, author)),
    h('span', { dir: 'auto' }, text),
    h('time', { datetime: '2026-12-01T10:00:00Z' }, '2d'),
    h('button', {}, heart(options.liked ? 'Unlike' : 'Like', 12)),
  );
  const optionsButton = h('div', { role: 'button' }, h('svg', { 'aria-label': 'Comment Options' }));
  optionsButton.addEventListener('click', () => {
    const buttons: Array<[string, () => void]> = options.deletable ? [['Delete', () => li.remove()], ['Cancel', () => undefined]] : [['Report', () => undefined], ['Cancel', () => undefined]];
    document.body.append(dialog('', ...buttons));
  });
  li.append(optionsButton);
  return li;
}

function postPage(options: { liked: boolean; comments: HTMLElement[]; later?: HTMLElement[] }) {
  const list = h('ul', {}, ...options.comments);
  const likeButton = h('button', {}, heart(options.liked ? 'Unlike' : 'Like', 24));
  likeButton.addEventListener('click', () => likeButton.replaceChildren(heart('Like', 24)));
  const more = h('button', {}, h('svg', { 'aria-label': 'Load more comments' }));
  more.addEventListener('click', () => {
    for (const li of options.later ?? []) list.append(li);
    more.remove();
  });
  mount(
    h(
      'main',
      { role: 'main' },
      h('header', {}, h('a', { href: `/${TARGET}/` }, TARGET)),
      list,
      options.later ? more : null,
      h('section', {}, likeButton, h('svg', { 'aria-label': 'Comment' })),
    ),
  );
  return { list, likeButton };
}

afterEach(() => document.body.replaceChildren());

describe('canonicalPostPath', () => {
  it('normalises profile-scoped and reel links', () => {
    expect(canonicalPostPath('/target.user/p/AbC_1-2/')).toBe('/p/AbC_1-2/');
    expect(canonicalPostPath('https://www.instagram.com/reel/XYZ/?igsh=1')).toBe('/reel/XYZ/');
    expect(canonicalPostPath('/target.user/')).toBeNull();
  });
});

describe('profile scan', () => {
  it('collects unique post links and scrolls for more until the limit', async () => {
    const grid = h('div', {}, h('a', { href: `/${TARGET}/p/AAA/` }), h('a', { href: '/reel/BBB/' }), h('a', { href: `/${TARGET}/p/AAA/` }));
    mount(h('main', { role: 'main' }, grid));
    let scrolled = 0;
    window.addEventListener('scroll', () => {
      scrolled++;
      if (scrolled === 1) grid.append(h('a', { href: '/p/CCC/' }), h('a', { href: '/p/DDD/' }));
    });
    const result = await runScan({ kind: 'profile', targetUsername: TARGET, maxPosts: 3 }, context(`/${TARGET}/`));
    expect(result).toMatchObject({ status: 'profile', posts: ['/p/AAA/', '/reel/BBB/', '/p/CCC/'] });
    if (result.status === 'profile') expect(result.diagnostics.probes.postLinks).toBe(4);
  });

  it('reports a private account without posts', async () => {
    mount(h('main', { role: 'main' }, h('h2', {}, 'This account is private')));
    expect(await runScan({ kind: 'profile', targetUsername: TARGET, maxPosts: 12 }, context(`/${TARGET}/`))).toMatchObject({
      status: 'unavailable',
      reason: 'private',
    });
  });
});

describe('post scan', () => {
  it('uses the large post heart, not a liked comment heart that comes first', () => {
    postPage({ liked: false, comments: [comment('someone', 'hi', { liked: true })] });
    expect(findPostLike(document, context('/p/AAA/'))?.liked).toBe(false);
    postPage({ liked: true, comments: [comment('someone', 'hi')] });
    expect(findPostLike(document, context('/p/AAA/'))?.liked).toBe(true);
  });

  it('finds the like and only the user’s own comments, including ones behind "load more"', async () => {
    postPage({
      liked: true,
      comments: [comment('someone', 'not mine'), comment(ME, 'first from me 🔥'), comment('me.user2', 'similar handle')],
      later: [comment(ME, 'second from me')],
    });
    const result = await runScan({ kind: 'post', ownUsername: ME, wantLike: true, wantComments: true }, context('/p/AAA/'));
    expect(result).toMatchObject({ status: 'post', liked: true, comments: [{ text: 'first from me 🔥' }, { text: 'second from me' }] });
    if (result.status === 'post') {
      expect(result.diagnostics.probes).toMatchObject({ ownComments: 2, loadMoreClicks: 1 });
      expect(result.diagnostics.labels).toEqual(expect.arrayContaining(['Like', 'Unlike', 'Comment Options']));
      expect(JSON.stringify(result.diagnostics)).not.toContain('first from me');
    }
  });

  it('reads without clicking any like or delete control', async () => {
    const { likeButton } = postPage({ liked: true, comments: [comment(ME, 'mine', { deletable: true })] });
    await runScan({ kind: 'post', ownUsername: ME, wantLike: true, wantComments: true }, context('/p/AAA/'));
    expect(likeButton.querySelector('svg')?.getAttribute('aria-label')).toBe('Unlike');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelectorAll('li')).toHaveLength(1);
  });
});

describe('post heart without size hints', () => {
  function livePost(postLiked: boolean, commentLiked: boolean) {
    const bare = (label: string): HTMLElement => h('svg', { 'aria-label': label });
    const comments = h('ul', {}, ...Array.from({ length: 5 }, (_, i) => h('li', {}, h('span', {}, `c${i}`), h('button', {}, bare(i === 0 && commentLiked ? 'Unlike' : 'Like')))));
    const like = h('button', {}, bare(postLiked ? 'Unlike' : 'Like'));
    mount(h('main', {}, h('header', {}, h('a', { href: `/${TARGET}/` }, TARGET)), comments, h('section', {}, h('span', {}, like), h('span', {}, h('button', {}, bare('Comment'))), h('button', {}, bare('Share')), h('button', {}, bare('Save')))));
    return like;
  }

  it('picks the heart next to Comment/Share/Save even when comment hearts come first', () => {
    const like = livePost(true, false);
    expect(findPostLike(document, context('/p/AAA/'))?.svg).toBe(like.querySelector('svg'));
    expect(findPostLike(document, context('/p/AAA/'))?.liked).toBe(true);
  });

  it('does not mistake a liked comment for a liked post', () => {
    livePost(false, true);
    expect(findPostLike(document, context('/p/AAA/'))?.liked).toBe(false);
  });
});

describe('post owner', () => {
  it('reads the author from the post header, not from commenters', async () => {
    postPage({ liked: true, comments: [comment('someone', 'hi')] });
    expect(postOwner(document)).toBe(TARGET);
    const result = await runScan({ kind: 'post', ownUsername: null, wantLike: true, wantComments: false }, context('/p/AAA/'));
    expect(result).toMatchObject({ status: 'post', liked: true, owner: TARGET, comments: [] });
  });

  it('falls back to a handle link without a header and skips non-profile links', () => {
    mount(h('main', {}, h('a', { href: '/explore/' }, 'explore'), h('a', { href: '/p/AAA/' }, 'post'), h('a', { href: '/Target.User/' }, 'target.user')));
    expect(postOwner(document)).toBe('target.user');
    document.body.replaceChildren(h('main', {}, h('a', { href: '/reels/' }, 'Reels')));
    expect(postOwner(document)).toBeNull();
  });
});

describe('deleting a scanned comment on the post page', () => {
  const strategy = STRATEGIES.comments;
  const target = (overrides: Partial<StepTarget> = {}): StepTarget => ({
    itemId: 'scan-1',
    category: 'comment',
    targetUsername: TARGET,
    sourceUrl: 'https://www.instagram.com/p/AAA/',
    threadTitle: null,
    timestamp: null,
    previewText: 'mine',
    authorUsername: ME,
    ...overrides,
  });

  it('asks to navigate to the post first', async () => {
    expect(await strategy.execute(target(), 'archive', context('/'))).toEqual({ status: 'needs_navigation', url: 'https://www.instagram.com/p/AAA/' });
  });

  it('deletes only the matching own comment', async () => {
    const { list } = postPage({ liked: false, comments: [comment('someone', 'mine'), comment(ME, 'other text', { deletable: true }), comment(ME, 'mine', { deletable: true })] });
    expect(await strategy.execute(target(), 'archive', context('/p/AAA/'))).toEqual({ status: 'cleaned' });
    expect(Array.from(list.querySelectorAll('li')).map((li) => li.querySelectorAll('[dir="auto"]')[1]?.textContent)).toEqual(['mine', 'other text']);
  });

  it('fails safely when Instagram does not offer Delete', async () => {
    postPage({ liked: false, comments: [comment(ME, 'mine', { deletable: false })] });
    expect(await strategy.execute(target(), 'archive', context('/p/AAA/'))).toEqual({ status: 'failed', reason: 'Delete option not offered for this comment' });
  });

  it('reports not_found when the comment is gone from the post', async () => {
    postPage({ liked: false, comments: [comment(ME, 'something else', { deletable: true })] });
    expect((await strategy.execute(target(), 'archive', context('/p/AAA/'))).status).toBe('not_found');
  });
});

describe('unliking a scanned like', () => {
  it('unlikes the post heart even when a comment heart comes first', async () => {
    const { likeButton } = postPage({ liked: true, comments: [comment('someone', 'hi')] });
    const outcome = await STRATEGIES.likes.execute(
      { itemId: 'l', category: 'like', targetUsername: TARGET, sourceUrl: 'https://www.instagram.com/p/AAA/', threadTitle: null, timestamp: null, previewText: '' },
      'archive',
      context('/p/AAA/'),
    );
    expect(outcome).toEqual({ status: 'cleaned' });
    expect(likeButton.querySelector('svg')?.getAttribute('aria-label')).toBe('Like');
  });
});
