<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { sendRequest, type SettingsView } from '@/shared/messaging';
import { SAFE_HOURLY_CEILING, SAFE_DAILY_CEILING, type SafetyPreset } from '@/core/safety/rateLimiter';
import type { MessageKey } from '@/shared/i18n';
import { useI18n } from '../composables/useI18n';

const emit = defineEmits<{ close: []; wiped: [] }>();
const { t } = useI18n();

const view = ref<SettingsView | null>(null);
const preset = ref<SafetyPreset>('safe');
const hourly = ref(45);
const daily = ref(150);
const acknowledged = ref(false);
const message = ref<string | null>(null);
const busy = ref(false);
const presets: SafetyPreset[] = ['ultraSafe', 'safe', 'balanced'];

const aboveCeiling = computed(() => hourly.value > SAFE_HOURLY_CEILING || daily.value > SAFE_DAILY_CEILING);

function load(next: SettingsView): void {
  view.value = next;
  preset.value = next.preset;
  hourly.value = next.hourlyLimit;
  daily.value = next.dailyLimit;
  acknowledged.value = next.riskAcknowledged;
}

onMounted(async () => load(await sendRequest('getSettings', {})));

async function run(task: () => Promise<string>): Promise<void> {
  busy.value = true;
  try {
    message.value = await task();
  } catch (e) {
    message.value = t('error.generic', { error: e instanceof Error ? e.message : String(e) });
  } finally {
    busy.value = false;
  }
}

const save = () =>
  run(async () => {
    load(await sendRequest('updateSettings', { preset: preset.value, hourlyLimit: hourly.value, dailyLimit: daily.value, acknowledgeRisk: acknowledged.value }));
    return t('settings.saved');
  });

const refreshSelectors = () =>
  run(async () => {
    const result = await sendRequest('refreshSelectors', {});
    load(await sendRequest('getSettings', {}));
    return result.ok ? t('settings.selectorsVersion', { version: result.version, source: 'remote' }) : (result.reason ?? '');
  });

const wipe = () =>
  run(async () => {
    if (!window.confirm(t('settings.wipeConfirm'))) return '';
    await sendRequest('wipeAllData', {});
    emit('wiped');
    load(await sendRequest('getSettings', {}));
    return t('settings.wipeDone');
  });
</script>

<template>
  <div class="fixed inset-0 z-10 flex items-end justify-center bg-slate-900/40 p-3 sm:items-center" @click.self="emit('close')">
    <section role="dialog" aria-modal="true" aria-labelledby="settings-title" class="max-h-full w-full max-w-md space-y-4 overflow-y-auto rounded-xl bg-white p-4 shadow-xl dark:bg-slate-900">
      <div class="flex items-center justify-between">
        <h2 id="settings-title" class="text-base font-semibold">{{ t('settings.title') }}</h2>
        <button type="button" class="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" @click="emit('close')">{{ t('settings.close') }}</button>
      </div>

      <fieldset class="space-y-2">
        <legend class="mb-1 text-sm font-medium">{{ t('settings.preset') }}</legend>
        <label v-for="p in presets" :key="p" class="flex items-center gap-2 text-sm">
          <input v-model="preset" type="radio" name="preset" :value="p" class="accent-teal-600" />
          {{ t(`settings.preset.${p}` as MessageKey) }}
        </label>
      </fieldset>

      <div class="grid grid-cols-2 gap-3 text-sm">
        <label class="space-y-1">
          <span class="font-medium">{{ t('settings.hourlyCap') }}</span>
          <input v-model.number="hourly" type="number" min="1" max="90" class="w-full rounded-lg border border-slate-300 bg-transparent px-2 py-1.5 dark:border-slate-700" />
        </label>
        <label class="space-y-1">
          <span class="font-medium">{{ t('settings.dailyCap') }}</span>
          <input v-model.number="daily" type="number" min="1" max="300" class="w-full rounded-lg border border-slate-300 bg-transparent px-2 py-1.5 dark:border-slate-700" />
        </label>
      </div>
      <div v-if="aboveCeiling" class="space-y-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        <p>{{ t('settings.capWarning', { limit: SAFE_HOURLY_CEILING }) }}</p>
        <label class="flex items-center gap-2 font-medium"><input v-model="acknowledged" type="checkbox" class="accent-amber-600" /> {{ t('settings.capAcknowledge') }}</label>
      </div>
      <button type="button" :disabled="busy || (aboveCeiling && !acknowledged)" class="w-full rounded-lg bg-teal-600 py-2 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-50" @click="save">
        {{ t('settings.save') }}
      </button>

      <div class="space-y-2 border-t border-slate-200 pt-3 text-sm dark:border-slate-800">
        <p class="font-medium">{{ t('settings.selectors') }}</p>
        <p v-if="view" class="text-xs text-slate-500">{{ t('settings.selectorsVersion', { version: view.selectorVersion, source: view.selectorSource }) }}</p>
        <p v-if="view && !view.selectorEndpointConfigured" class="text-xs text-slate-500">{{ t('settings.selectorsNoEndpoint') }}</p>
        <button type="button" :disabled="busy || !view?.selectorEndpointConfigured" class="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800" @click="refreshSelectors">
          {{ t('settings.selectorsRefresh') }}
        </button>
      </div>

      <div class="space-y-2 border-t border-slate-200 pt-3 text-sm dark:border-slate-800">
        <p class="text-xs text-slate-500">{{ t('settings.wipeHint') }}</p>
        <button type="button" :disabled="busy" class="w-full rounded-lg border border-red-300 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/40" @click="wipe">
          {{ t('settings.wipe') }}
        </button>
      </div>

      <p v-if="message" role="status" class="text-center text-xs text-slate-600 dark:text-slate-300">{{ message }}</p>
    </section>
  </div>
</template>
