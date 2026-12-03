import { z } from 'zod';

export const KEYWORD_KEYS = [
  'select',
  'delete',
  'unlike',
  'more',
  'unsend',
  'repost',
  'confirm',
  'tryAgainLater',
  'actionBlocked',
  'unavailable',
  'privateAccount',
  'sortFilter',
  'authors',
  'apply',
] as const;

export const QUERY_KEYS = [
  'dialog',
  'interactive',
  'menuItem',
  'checkbox',
  'moreOptions',
  'likeActive',
  'likeInactive',
  'messageList',
  'messageRow',
  'profileLink',
  'toast',
  'threadLink',
  'timestamp',
  'mainContent',
  'postLink',
  'commentOptions',
  'loadMoreComments',
  'activityItem',
  'searchInput',
] as const;

export type KeywordKey = (typeof KEYWORD_KEYS)[number];
export type QueryKey = (typeof QUERY_KEYS)[number];
export const LOCALES = ['en', 'ru', 'uz'] as const;
export type Locale = (typeof LOCALES)[number];

// Class selectors are rejected outright: Instagram's class names are obfuscated and rotate.
// Quoted strings and attribute brackets are stripped first so `[href*="a.b"]` is still allowed.
export function isSemanticSelector(selector: string): boolean {
  if (/\[\s*(class|style)\b/i.test(selector)) return false;
  const withoutStrings = selector.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  const withoutAttributes = withoutStrings.replace(/\[[^\]]*\]/g, '[]');
  return !withoutAttributes.includes('.') && !withoutAttributes.includes('#');
}

const Keyword = z.string().trim().min(1).max(120);
const KeywordBank = z
  .object({
    en: z.array(Keyword).min(1).max(20),
    ru: z.array(Keyword).max(20),
    uz: z.array(Keyword).max(20),
  })
  .strict();

const CssSelector = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine(isSemanticSelector, { message: 'Selector must not use class or id selectors' });

const keywordShape = Object.fromEntries(KEYWORD_KEYS.map((k) => [k, KeywordBank])) as Record<KeywordKey, typeof KeywordBank>;
const queryShape = Object.fromEntries(QUERY_KEYS.map((k) => [k, z.array(CssSelector).min(1).max(20)])) as Record<
  QueryKey,
  z.ZodArray<typeof CssSelector>
>;

export const SelectorConfigSchema = z
  .object({
    version: z.number().int().positive(),
    updatedAt: z.string().min(1).max(40),
    keywords: z.object(keywordShape).strict(),
    queries: z.object(queryShape).strict(),
  })
  .strict();

export type SelectorConfig = z.infer<typeof SelectorConfigSchema>;

export function keywordsFor(config: SelectorConfig, key: KeywordKey, locales: readonly Locale[] = LOCALES): string[] {
  return [...new Set(locales.flatMap((locale) => config.keywords[key][locale]))];
}
