<script setup lang="ts">
import { UI_LOCALES, type UiLocale } from '@/shared/i18n';
import { useI18n } from '../composables/useI18n';

defineEmits<{ settings: [] }>();
const { t, locale, setLocale } = useI18n();
const labels: Record<UiLocale, string> = { uz: 'UZ', ru: 'RU', en: 'EN' };
</script>

<template>
  <header class="space-y-3">
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <img src="/icons/icon-48.png" alt="" class="h-7 w-7" />
        <h1 class="text-lg font-semibold tracking-tight">{{ t('app.name') }}</h1>
      </div>
      <div class="flex items-center gap-2">
        <div role="group" :aria-label="t('lang.label')" class="flex overflow-hidden rounded-lg border border-slate-200 text-xs font-semibold dark:border-slate-700">
          <button
            v-for="code in UI_LOCALES"
            :key="code"
            type="button"
            class="px-2 py-1 transition-colors"
            :class="locale === code ? 'bg-teal-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'"
            :aria-pressed="locale === code"
            @click="setLocale(code)"
          >
            {{ labels[code] }}
          </button>
        </div>
        <button
          type="button"
          class="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          :aria-label="t('settings.open')"
          :title="t('settings.open')"
          @click="$emit('settings')"
        >
          <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
          </svg>
        </button>
      </div>
    </div>
    <p class="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
      <svg viewBox="0 0 24 24" class="mt-0.5 h-4 w-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      </svg>
      <span><strong class="font-semibold">{{ t('app.privacyBadge') }}.</strong> {{ t('app.privacyNote') }}</span>
    </p>
  </header>
</template>
