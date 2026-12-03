import JSZip from 'jszip';

/** Re-encodes text the way Meta exports do: each UTF-8 byte becomes one \u00XX code point. */
export function toMojibake(text: string): string {
  return String.fromCharCode(...new TextEncoder().encode(text));
}

const OWNER = 'Xusan Test';
const OWNER_DISPLAY = toMojibake(OWNER);

export const fixtures = {
  owner: OWNER,
  personalInfo: {
    profile_user: [
      {
        string_map_data: {
          Name: { href: '', value: OWNER_DISPLAY, timestamp: 0 },
          Username: { href: '', value: 'xusan.test', timestamp: 0 },
        },
      },
    ],
  },
  postComments: [
    {
      media_list_data: [{ uri: '' }],
      string_map_data: {
        Comment: { value: toMojibake('Zo‘r rasm! 🔥'), href: '', timestamp: 0 },
        'Media Owner': { value: 'Target.User', href: '', timestamp: 0 },
        Time: { value: '', href: '', timestamp: 1_700_000_000 },
      },
    },
    {
      media_list_data: [{ uri: '' }],
      string_map_data: {
        Comment: { value: toMojibake('Привет, @target.user 👋'), href: '', timestamp: 0 },
        'Media Owner': { value: 'someone_else', href: '', timestamp: 0 },
        Time: { value: '', href: '', timestamp: 1_700_000_100 },
      },
    },
    {
      media_list_data: [{ uri: '' }],
      string_map_data: {
        Comment: { value: 'unrelated', href: '', timestamp: 0 },
        'Media Owner': { value: 'random_person', href: '', timestamp: 0 },
        Time: { value: '', href: '', timestamp: 1_700_000_200 },
      },
    },
  ],
  reelsComments: {
    comments_reels_comments: [
      {
        string_map_data: {
          Comment: { value: toMojibake('Ажойиб!'), href: '', timestamp: 0 },
          'Media Owner': { value: 'target.user', href: '', timestamp: 0 },
          Time: { value: '', href: '', timestamp: 1_700_000_300 },
        },
      },
    ],
  },
  likes: {
    likes_media_likes: [
      {
        title: 'target.user',
        string_list_data: [{ href: 'https://www.instagram.com/p/AAA111/', value: '👍', timestamp: 1_700_001_000 }],
      },
      {
        title: 'other.account',
        string_list_data: [{ href: 'https://www.instagram.com/p/BBB222/', value: '👍', timestamp: 1_700_001_100 }],
      },
    ],
  },
  saved: {
    saved_saved_media: [
      {
        title: 'target.user',
        string_map_data: { 'Saved on': { href: 'https://www.instagram.com/reel/CCC333/', timestamp: 1_700_002_000 } },
      },
    ],
  },
  dmThread: {
    participants: [{ name: 'Friend One' }, { name: OWNER_DISPLAY }],
    title: 'Friend One',
    thread_path: 'inbox/friendone_123456',
    messages: [
      {
        sender_name: OWNER_DISPLAY,
        timestamp_ms: 1_700_003_000_000,
        content: toMojibake('Qara 😂'),
        share: { link: 'https://www.instagram.com/reel/DDD444/', share_text: 'reel caption', original_content_owner: 'target.user' },
      },
      {
        sender_name: OWNER_DISPLAY,
        timestamp_ms: 1_700_003_100_000,
        share: { link: 'https://www.instagram.com/stories/target.user/3300000000000000000/' },
      },
      {
        sender_name: 'Friend One',
        timestamp_ms: 1_700_003_200_000,
        share: { link: 'https://www.instagram.com/reel/EEE555/', original_content_owner: 'target.user' },
      },
      { sender_name: OWNER_DISPLAY, timestamp_ms: 1_700_003_300_000, content: 'salom' },
      { sender_name: OWNER_DISPLAY, timestamp_ms: 1_700_003_400_000, content: 'https://www.instagram.com/target.user/ profiliga qara' },
    ],
  },
  dmThread2: {
    participants: [{ name: 'Friend Two' }, { name: OWNER_DISPLAY }],
    title: toMojibake('Дўстим'),
    thread_path: 'inbox/friendtwo_987',
    messages: [
      {
        sender_name: OWNER_DISPLAY,
        timestamp_ms: 1_700_004_000_000,
        share: { link: 'https://www.instagram.com/p/FFF666/', original_content_owner: 'second_target' },
      },
    ],
  },
};

export async function buildArchiveZip(options: { brokenFile?: boolean; withPersonalInfo?: boolean; prefix?: string } = {}): Promise<Uint8Array> {
  const zip = new JSZip();
  const root = options.prefix ?? 'instagram-xusan.test-2026-12-01/';
  const put = (path: string, data: unknown): void => {
    zip.file(root + path, JSON.stringify(data));
  };
  if (options.withPersonalInfo !== false) put('personal_information/personal_information/personal_information.json', fixtures.personalInfo);
  put('your_instagram_activity/comments/post_comments_1.json', fixtures.postComments);
  put('your_instagram_activity/comments/reels_comments.json', fixtures.reelsComments);
  put('your_instagram_activity/likes/liked_posts.json', fixtures.likes);
  put('your_instagram_activity/saved/saved_posts.json', fixtures.saved);
  put('your_instagram_activity/messages/inbox/friendone_123456/message_1.json', fixtures.dmThread);
  put('your_instagram_activity/messages/inbox/friendtwo_987/message_1.json', fixtures.dmThread2);
  zip.file(root + 'your_instagram_activity/media/photo.jpg', new Uint8Array([0xff, 0xd8, 0xff]));
  if (options.brokenFile) zip.file(root + 'your_instagram_activity/messages/inbox/broken_1/message_1.json', '{"messages": [');
  return zip.generateAsync({ type: 'uint8array' });
}
