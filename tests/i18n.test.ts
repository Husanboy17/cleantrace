import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  UI_LOCALES,
  dictionaries,
  formatDuration,
  loadLocale,
  placeholdersOf,
  saveLocale,
  translate,
} from '@/shared/i18n';
import { createMemoryStorage } from '@/shared/utils/storage';

const reference = Object.keys(dictionaries.en).sort();

describe('dictionaries', () => {
  it.each(UI_LOCALES)('%s has exactly the same keys as en', (locale) => {
    expect(Object.keys(dictionaries[locale]).sort()).toEqual(reference);
  });

  it.each(UI_LOCALES)('%s has no empty strings', (locale) => {
    const empty = Object.entries(dictionaries[locale]).filter(([, value]) => value.trim() === '');
    expect(empty).toEqual([]);
  });

  it.each(UI_LOCALES)('%s keeps the same placeholders as en', (locale) => {
    const mismatched = reference.filter((key) => {
      const k = key as keyof typeof dictionaries.en;
      return placeholdersOf(dictionaries[locale][k]).join() !== placeholdersOf(dictionaries.en[k]).join();
    });
    expect(mismatched).toEqual([]);
  });

  it('actually translates uz and ru (not English copies) for user-facing text', () => {
    const same = (locale: 'uz' | 'ru') =>
      reference.filter((key) => {
        const k = key as keyof typeof dictionaries.en;
        return dictionaries[locale][k] === dictionaries.en[k] && !/^(app\.name|pill\.label|steps\.setup)$/.test(key);
      });
    expect(same('uz')).toEqual([]);
    expect(same('ru')).toEqual([]);
  });

  it('uses Uzbek Latin as the default locale', () => {
    expect(DEFAULT_LOCALE).toBe('uz');
    expect(dictionaries.uz['app.privacyBadge']).toMatch(/parolsiz/);
    expect(/[А-Яа-я]/.test(Object.values(dictionaries.uz).join(' '))).toBe(false);
  });
});

describe('translate', () => {
  it('fills placeholders and leaves unknown ones visible', () => {
    expect(translate('en', 'run.progress', { done: 3, total: 10 })).toBe('3 of 10 done');
    expect(translate('uz', 'run.progress', { done: 3, total: 10 })).toBe('10 tadan 3 tasi bajarildi');
    expect(translate('ru', 'run.quota', { used: 18 })).toBe('18 / {limit} за этот час');
  });

  it('formats durations', () => {
    expect(formatDuration('en', 30_000)).toBe('1 min');
    expect(formatDuration('uz', 95 * 60_000)).toBe('1 soat 35 daqiqa');
    expect(formatDuration('ru', 45 * 60_000)).toBe('45 мин');
  });
});

describe('locale persistence', () => {
  it('saves and loads the chosen locale, ignoring junk', async () => {
    const storage = createMemoryStorage();
    expect(await loadLocale(storage)).toBe('uz');
    await saveLocale(storage, 'ru');
    expect(await loadLocale(storage)).toBe('ru');
    storage.data.set(LOCALE_STORAGE_KEY, 'de');
    expect(await loadLocale(storage)).toBe('uz');
  });
});
