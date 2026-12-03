import { ref } from 'vue';
import { DEFAULT_LOCALE, formatDuration, loadLocale, saveLocale, translate, type MessageKey, type MessageParams, type UiLocale } from '@/shared/i18n';
import { chromeLocalStorage } from '@/shared/utils/storage';

const locale = ref<UiLocale>(DEFAULT_LOCALE);
let loaded = false;

export function useI18n() {
  if (!loaded) {
    loaded = true;
    void loadLocale(chromeLocalStorage).then((value) => {
      locale.value = value;
      document.documentElement.lang = value;
    });
  }
  return {
    locale,
    t: (key: MessageKey, params?: MessageParams): string => translate(locale.value, key, params),
    duration: (ms: number): string => formatDuration(locale.value, ms),
    async setLocale(next: UiLocale): Promise<void> {
      locale.value = next;
      document.documentElement.lang = next;
      await saveLocale(chromeLocalStorage, next);
    },
  };
}
