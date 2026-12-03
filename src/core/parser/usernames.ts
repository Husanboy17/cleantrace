const USERNAME_RE = /^[a-z0-9._]{1,30}$/;
const MENTION_RE = /(?:^|[^a-z0-9._])@([a-z0-9._]{1,30})/gi;
const INSTAGRAM_URL_RE = /(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/[^\s"'<>]*/gi;

const RESERVED_PATH_SEGMENTS = new Set([
  'p',
  'reel',
  'reels',
  'tv',
  'stories',
  'explore',
  'direct',
  'accounts',
  'about',
  'legal',
  'developer',
  'your_activity',
  's',
]);

export function normalizeUsername(raw: string): string | null {
  let value = raw.trim();
  const fromUrl = value.includes('instagram.com') ? usernamesInUrl(value)[0] : undefined;
  if (fromUrl) return fromUrl;
  value = value.replace(/^@+/, '').replace(/\/+$/, '').toLowerCase();
  return USERNAME_RE.test(value) ? value : null;
}

export function normalizeTargets(input: string | readonly string[]): string[] {
  const parts = (typeof input === 'string' ? [input] : input).flatMap((entry) => entry.split(/[,\s]+/));
  const result: string[] = [];
  for (const part of parts) {
    const name = normalizeUsername(part);
    if (name && !result.includes(name)) result.push(name);
  }
  return result;
}

export function usernamesInUrl(raw: string): string[] {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return [];
  }
  if (!/(^|\.)instagram\.com$/i.test(url.hostname)) return [];

  const segments = url.pathname.split('/').filter(Boolean).map((s) => s.toLowerCase());
  const [first, second] = segments;
  if (!first) return [];
  if (first === 'stories' && second && USERNAME_RE.test(second) && second !== 'highlights') return [second];
  if (!RESERVED_PATH_SEGMENTS.has(first) && USERNAME_RE.test(first)) return [first];
  return [];
}

export function usernamesInText(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(MENTION_RE)) {
    const name = match[1]?.toLowerCase().replace(/\.+$/, '');
    if (name && USERNAME_RE.test(name)) found.add(name);
  }
  for (const match of text.matchAll(INSTAGRAM_URL_RE)) {
    for (const name of usernamesInUrl(match[0])) found.add(name);
  }
  return [...found];
}
