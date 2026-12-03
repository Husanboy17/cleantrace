export const COMMENTS_ACTIVITY_URL = 'https://www.instagram.com/your_activity/interactions/comments/';
export const LIKES_ACTIVITY_URL = 'https://www.instagram.com/your_activity/interactions/likes/';

const POST_PATH_RE = /\/(p|reel|tv)\/([A-Za-z0-9_-]{1,64})(?:\/|$)/;

export function canonicalPostPath(href: string): string | null {
  const match = POST_PATH_RE.exec(href);
  return match ? `/${match[1]}/${match[2]}/` : null;
}
