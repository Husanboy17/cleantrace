import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  decodeMojibake,
  decodeMojibakeDeep,
  normalizeTargets,
  parseMetaArchive,
  usernamesInText,
  usernamesInUrl,
  type ParseProgress,
} from '@/core/parser';
import { buildArchiveZip, fixtures, toMojibake } from './fixtures/metaArchive';

describe('decodeMojibake', () => {
  it.each([
    ['Uzbek Latin', 'O‘zbekiston, g‘alaba, Sho‘rchi'],
    ['Uzbek Cyrillic', 'Ўзбекистон, Ғалаба, Қўқон, ҳа'],
    ['Russian', 'Привет, как дела? Ёлка'],
    ['Emoji', '🔥😂👍🏽 👨‍👩‍👧 ❤️'],
    ['Mixed', 'Salom 👋 Привет — ok'],
  ])('restores %s text', (_label, original) => {
    const corrupted = toMojibake(original);
    expect(corrupted).not.toBe(original);
    expect(decodeMojibake(corrupted)).toBe(original);
  });

  it('leaves ASCII and already-valid Unicode untouched', () => {
    for (const value of ['hello world', '', 'Привет', 'O‘zbek', '🔥', 'Ўзбек']) expect(decodeMojibake(value)).toBe(value);
  });

  it('leaves genuine Latin-1 text that is not valid UTF-8 untouched', () => {
    expect(decodeMojibake('café naïve')).toBe('café naïve');
  });

  it('is idempotent', () => {
    const once = decodeMojibake(toMojibake('Ўзбек 🔥'));
    expect(decodeMojibake(once)).toBe(once);
  });

  it('decodes nested structures and keys without touching non-strings', () => {
    const input = { [toMojibake('ключ')]: [toMojibake('Ўзбек'), 42, null, { deep: toMojibake('😂') }], flag: true };
    expect(decodeMojibakeDeep(input)).toEqual({ ключ: ['Ўзбек', 42, null, { deep: '😂' }], flag: true });
  });
});

describe('username helpers', () => {
  it('normalizes and de-duplicates targets', () => {
    expect(normalizeTargets(' @Target.User , target.user,@Second_Target  bad name!! ')).toEqual(['target.user', 'second_target', 'bad']);
    expect(normalizeTargets(['https://www.instagram.com/Some.One/', '@@x'])).toEqual(['some.one', 'x']);
    expect(normalizeTargets(['', '   ', '!!!'])).toEqual([]);
  });

  it('extracts usernames from profile and story URLs only', () => {
    expect(usernamesInUrl('https://www.instagram.com/target.user/')).toEqual(['target.user']);
    expect(usernamesInUrl('https://instagram.com/stories/target.user/123/')).toEqual(['target.user']);
    expect(usernamesInUrl('https://www.instagram.com/p/AAA/')).toEqual([]);
    expect(usernamesInUrl('https://www.instagram.com/reel/AAA/')).toEqual([]);
    expect(usernamesInUrl('https://evil.example/target.user/')).toEqual([]);
    expect(usernamesInUrl('not a url')).toEqual([]);
  });

  it('finds mentions and profile links in text', () => {
    expect(usernamesInText('salom @Target.User. va instagram.com/other_one/ ok, email a@b.c')).toEqual(['target.user', 'other_one']);
  });
});

describe('parseMetaArchive (zip)', () => {
  it('builds a trace map across comments, likes, saved posts and DM shares', async () => {
    const progress: ParseProgress[] = [];
    const { items, summary } = await parseMetaArchive(
      { type: 'zip', data: await buildArchiveZip() },
      { jobId: 'job-1', targets: '@Target.User, second_target', onProgress: (p) => progress.push(p), now: () => 1000 },
    );

    expect(summary.targetUsernames).toEqual(['target.user', 'second_target']);
    expect(summary.ownerName).toBe(fixtures.owner);
    expect(summary.totals).toEqual({ comment: 3, like: 1, saved: 1, dm_share: 4, repost: 0 });
    expect(summary.byTarget['target.user']).toEqual({ comment: 3, like: 1, saved: 1, dm_share: 3, repost: 0 });
    expect(summary.byTarget['second_target']).toEqual({ comment: 0, like: 0, saved: 0, dm_share: 1, repost: 0 });
    expect(summary.totalItems).toBe(items.length);
    expect(summary.filesScanned).toBe(7);
    expect(summary.filesSkipped).toEqual([]);

    const comments = items.filter((i) => i.category === 'comment');
    expect(comments.map((c) => c.previewText)).toEqual(['Zo‘r rasm! 🔥', 'Привет, @target.user 👋', 'Ажойиб!']);
    expect(comments.map((c) => c.matchedBy)).toEqual(['media_owner', 'mention', 'media_owner']);
    expect(comments[0]?.timestamp).toBe(1_700_000_000_000);

    const like = items.find((i) => i.category === 'like');
    expect(like).toMatchObject({ sourceUrl: 'https://www.instagram.com/p/AAA111/', timestamp: 1_700_001_000_000, matchedBy: 'title' });

    const saved = items.find((i) => i.category === 'saved');
    expect(saved?.sourceUrl).toBe('https://www.instagram.com/reel/CCC333/');

    const dms = items.filter((i) => i.category === 'dm_share');
    expect(dms.map((d) => [d.matchedBy, d.threadId, d.sourceUrl])).toEqual([
      ['share_owner', 'friendone_123456', 'https://www.instagram.com/reel/DDD444/'],
      ['url', 'friendone_123456', 'https://www.instagram.com/stories/target.user/3300000000000000000/'],
      ['mention', 'friendone_123456', null],
      ['share_owner', 'friendtwo_987', 'https://www.instagram.com/p/FFF666/'],
    ]);
    expect(dms[3]?.threadTitle).toBe('Дўстим');
    expect(dms.some((d) => d.sourceUrl?.includes('EEE555'))).toBe(false);

    expect(items.every((i) => i.status === 'pending' && i.jobId === 'job-1' && i.errorReason === null)).toBe(true);
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    expect(items.map((i) => i.seq)).toEqual(items.map((_, index) => index));

    expect(progress[0]?.phase).toBe('loading');
    expect(progress.at(-1)).toMatchObject({ phase: 'done', processedFiles: 7, totalFiles: 7 });
    expect(progress.filter((p) => p.phase === 'scanning')).toHaveLength(7);
  });

  it('produces stable ids across re-imports', async () => {
    const data = await buildArchiveZip();
    const a = await parseMetaArchive({ type: 'zip', data }, { jobId: 'j', targets: 'target.user' });
    const b = await parseMetaArchive({ type: 'zip', data }, { jobId: 'j', targets: 'target.user' });
    expect(a.items.map((i) => i.id)).toEqual(b.items.map((i) => i.id));
  });

  it('skips malformed JSON files and keeps going', async () => {
    const { summary } = await parseMetaArchive(
      { type: 'zip', data: await buildArchiveZip({ brokenFile: true }) },
      { jobId: 'j', targets: 'target.user' },
    );
    expect(summary.filesSkipped).toEqual([
      { path: 'instagram-xusan.test-2026-12-01/your_instagram_activity/messages/inbox/broken_1/message_1.json', reason: 'Malformed JSON' },
    ]);
    expect(summary.totals.comment).toBe(3);
  });

  it('detects the owner from thread participants when personal info is missing', async () => {
    const { summary } = await parseMetaArchive(
      { type: 'zip', data: await buildArchiveZip({ withPersonalInfo: false, prefix: '' }) },
      { jobId: 'j', targets: 'target.user' },
    );
    expect(summary.ownerName).toBe(fixtures.owner);
    expect(summary.totals.dm_share).toBe(3);
  });

  it('includes incoming DM shares only when dmSender is "any"', async () => {
    const { summary } = await parseMetaArchive(
      { type: 'zip', data: await buildArchiveZip() },
      { jobId: 'j', targets: 'target.user', dmSender: 'any' },
    );
    expect(summary.totals.dm_share).toBe(4);
  });

  it('warns about HTML exports and empty archives', async () => {
    const zip = new JSZip();
    zip.file('your_instagram_activity/comments/post_comments_1.html', '<html></html>');
    const html = await parseMetaArchive({ type: 'zip', data: await zip.generateAsync({ type: 'uint8array' }) }, { jobId: 'j', targets: 'x' });
    expect(html.summary.warnings[0]).toMatch(/JSON format/);
    expect(html.items).toEqual([]);

    const empty = await parseMetaArchive({ type: 'files', files: [] }, { jobId: 'j', targets: 'x' });
    expect(empty.summary.warnings[0]).toMatch(/No supported/);
  });

  it('rejects input without valid targets', async () => {
    await expect(parseMetaArchive({ type: 'files', files: [] }, { jobId: 'j', targets: ' , !! ' })).rejects.toThrow(/target/);
  });

  it('rejects a corrupt zip', async () => {
    await expect(
      parseMetaArchive({ type: 'zip', data: new Uint8Array([1, 2, 3, 4]) }, { jobId: 'j', targets: 'x' }),
    ).rejects.toThrow();
  });
});

describe('parseMetaArchive (loose JSON files)', () => {
  it('accepts individual JSON files as strings and Blobs, tolerating shape variations', async () => {
    const newStyleLikes = [
      {
        timestamp: 1_710_000_000,
        label_values: [
          { label: 'URL', value: 'https://www.instagram.com/p/NEW111/', href: 'https://www.instagram.com/p/NEW111/' },
          { title: 'Owner', dict: [{ dict: [{ label: 'Username', value: 'target.user' }, { label: 'Name', value: 'T' }] }] },
        ],
      },
    ];
    const { items } = await parseMetaArchive(
      {
        type: 'files',
        files: [
          { path: 'likes/liked_posts.json', content: JSON.stringify(newStyleLikes) },
          { path: 'comments\\reels_comments.json', content: new Blob([JSON.stringify(fixtures.reelsComments)]) },
          { path: 'notes.txt', content: 'ignored' },
          { path: 'likes/liked_comments.json', content: '{}' },
        ],
      },
      { jobId: 'j', targets: 'target.user' },
    );
    expect(items.map((i) => [i.category, i.sourceUrl ?? i.previewText, i.timestamp])).toEqual([
      ['comment', 'Ажойиб!', 1_700_000_300_000],
      ['like', 'https://www.instagram.com/p/NEW111/', 1_710_000_000_000],
    ]);
  });
});

describe('parseMetaArchive (many files)', () => {
  it('yields between files and reports progress for large inboxes', async () => {
    const zip = new JSZip();
    const owner = toMojibake('Xusan Test');
    for (let t = 0; t < 200; t++) {
      const messages = Array.from({ length: 50 }, (_, m) => ({
        sender_name: m % 2 === 0 ? owner : `Friend ${t}`,
        timestamp_ms: 1_700_000_000_000 + t * 1000 + m,
        share: m % 10 === 0 ? { link: `https://www.instagram.com/reel/R${t}_${m}/`, original_content_owner: 'target.user' } : undefined,
        content: 'x'.repeat(200),
      }));
      zip.file(`messages/inbox/thread${t}_1/message_1.json`, JSON.stringify({ participants: [{ name: `Friend ${t}` }, { name: owner }], messages }));
    }
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    const scanning: number[] = [];
    const { summary } = await parseMetaArchive(
      { type: 'zip', data: await zip.generateAsync({ type: 'uint8array' }) },
      { jobId: 'j', targets: 'target.user', onProgress: (p) => p.phase === 'scanning' && scanning.push(p.processedFiles) },
    );
    clearInterval(timer);
    expect(summary.totals.dm_share).toBe(200 * 5);
    expect(scanning).toHaveLength(200);
    expect(ticks).toBeGreaterThan(10);
  });
});

describe('normalizeLoosePath', () => {
  it('restores folders for individually picked files', async () => {
    const { normalizeLoosePath } = await import('@/core/parser');
    expect(normalizeLoosePath('liked_posts.json', 0)).toBe('likes/liked_posts.json');
    expect(normalizeLoosePath('post_comments_1.json', 0)).toBe('comments/post_comments_1.json');
    expect(normalizeLoosePath('message_1.json', 3)).toBe('messages/inbox/thread_3/message_1.json');
    expect(normalizeLoosePath('a/b/liked_posts.json', 0)).toBe('a/b/liked_posts.json');
    expect(normalizeLoosePath('notes.txt', 0)).toBe('notes.txt');
  });
});
