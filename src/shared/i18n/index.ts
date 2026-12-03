import { en, type MessageKey } from './en';
import { ru } from './ru';
import { uz } from './uz';
import type { KeyValueStorage } from '../utils/storage';

export type { MessageKey };
export const UI_LOCALES = ['uz', 'ru', 'en'] as const;
export type UiLocale = (typeof UI_LOCALES)[number];
export const DEFAULT_LOCALE: UiLocale = 'uz';
export const LOCALE_STORAGE_KEY = 'ui.locale';

export const dictionaries: Readonly<Record<UiLocale, Record<MessageKey, string>>> = { uz, ru, en };

export type MessageParams = Record<string, string | number>;

export function isUiLocale(value: unknown): value is UiLocale {
  return typeof value === 'string' && (UI_LOCALES as readonly string[]).includes(value);
}

export function translate(locale: UiLocale, key: MessageKey, params: MessageParams = {}): string {
  const template = dictionaries[locale][key] ?? en[key];
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

export function placeholdersOf(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '').sort();
}

export async function loadLocale(storage: KeyValueStorage): Promise<UiLocale> {
  try {
    const stored = await storage.get(LOCALE_STORAGE_KEY);
    return isUiLocale(stored) ? stored : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function saveLocale(storage: KeyValueStorage, locale: UiLocale): Promise<void> {
  return storage.set(LOCALE_STORAGE_KEY, locale);
}

export function formatDuration(locale: UiLocale, ms: number): string {
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? translate(locale, 'duration.hours', { hours, minutes }) : translate(locale, 'duration.minutes', { minutes: totalMinutes });
}
