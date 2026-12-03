<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { sendRequest, type SettingsView } from '@/shared/messaging';
import type { TraceCategory, TraceItem, TraceAuditSummary } from '@/core/parser/types';
import { TRACE_CATEGORIES } from '@/core/parser/types';
import { estimateDurationMs } from '@/core/report/estimate';
import { EXCLUDED_BY_USER_REASON } from '@/core/report/exporter';
import { isLiveItem } from '@/core/engine/liveItems';
import { parseDiagnosticNotes } from '@/core/report/debugReport';
import DiagnosticsPanel from './DiagnosticsPanel.vue';
import type { MessageKey } from '@/shared/i18n';
import { useI18n } from '../composables/useI18n';
import { getStore } from '../composables/useStore';

const props = defineProps<{ jobId: string }>();
const emit = defineEmits<{ back: []; start: [] }>();
const { t, duration } = useI18n();

const items = ref<TraceItem[]>([]);
const summary = ref<TraceAuditSummary | null>(null);
const excluded = ref(new Set<string>());
const expanded = ref(false);
const settings = ref<SettingsView | null>(null);
const busy = ref(false);
const scanJob = ref(false);

onMounted(async () => {
  const store = await getStore();
  const [job, all, view, logs] = await Promise.all([
    store.getJob(props.jobId),
    store.getItemsByJob(props.jobId),
    sendRequest('getSettings', {}),
    store.getAuditLogs(props.jobId),
  ]);
  items.value = all.filter((i) => i.status === 'pending').sort((a, b) => a.seq - b.seq);
  summary.value = job?.summary ?? null;
  settings.value = view;
  scanJob.value = all.some((i) => i.sourcePath === 'live_scan') || parseDiagnosticNotes(logs).length > 0;
  if (scanJob.value) {
    excluded.value = new Set(items.value.map((i) => i.id));
    expanded.value = true;
  }
});

const counts = computed(() => {
  const result = Object.fromEntries(TRACE_CATEGORIES.map((c) => [c, 0])) as Record<TraceCategory, number>;
  for (const item of items.value) result[item.category]++;
  return result;
});
const liveOnly = computed(() => items.value.length > 0 && items.value.every(isLiveItem));
const visibleCategories = computed(() =>
  TRACE_CATEGORIES.filter(
    (c) => counts.value[c] > 0 || (!liveOnly.value && (scanJob.value ? ['comment', 'like'] : ['comment', 'dm_share', 'like']).includes(c)),
  ),
);
const selectedCount = computed(() => items.value.length - excluded.value.size);
const estimate = computed(() =>
  settings.value
    ? duration(estimateDurationMs({ items: selectedCount.value, preset: settings.value.preset, hourlyLimit: settings.value.hourlyLimit, dailyLimit: settings.value.dailyLimit }))
    : '…',
);
const presetLabel = computed(() => (settings.value ? t(`settings.preset.${settings.value.preset}` as MessageKey).split(' (')[0] ?? '' : ''));

function toggle(id: string): void {
  const next = new Set(excluded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  excluded.value = next;
}

function toggleAll(): void {
  excluded.value = excluded.value.size === 0 ? new Set(items.value.map((i) => i.id)) : new Set();
}

function describe(item: TraceItem): string {
  if (isLiveItem(item)) return t('review.liveRow');
  if (item.sourcePath === 'live_scan' && item.category === 'like') return item.thumbnailKey ? t('review.likeTile', { target: item.targetUsername }) : t('review.likeRow');
  return item.previewText || item.sourceUrl || item.threadTitle || `@${item.targetUsername}`;
}

async function start(): Promise<void> {
  busy.value = true;
  const store = await getStore();
  for (const id of excluded.value) await store.updateTraceItemStatus(id, 'skipped', EXCLUDED_BY_USER_REASON);
  emit('start');
}
</script>

<template>
  <section class="space-y-4">
    <h2 class="text-base font-semibold">{{ t('review.title') }}</h2>

    <div class="grid grid-cols-2 gap-2">
      <div v-for="category in visibleCategories" :key="category" class="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
        <p class="text-xs text-slate-500">{{ t(`category.${category}` as MessageKey) }}</p>
        <p v-if="liveOnly" class="mt-1 text-sm font-medium text-teal-700 dark:text-teal-300">{{ t('review.liveCard') }}</p>
        <p v-else class="text-2xl font-semibold tabular-nums">{{ counts[category] }}</p>
      </div>
    </div>

    <p v-if="scanJob && items.length > 0" class="text-sm text-slate-600 dark:text-slate-300">{{ t('review.scanIntro') }}</p>

    <p v-if="liveOnly" class="rounded-lg bg-slate-100 px-3 py-2 text-sm dark:bg-slate-800">{{ t('review.liveNote') }}</p>

    <p v-if="items.length === 0" class="rounded-lg bg-slate-100 px-3 py-2 text-sm dark:bg-slate-800">{{ t(scanJob ? 'review.scanEmpty' : 'review.empty') }}</p>

    <div v-else class="rounded-xl border border-slate-200 dark:border-slate-800">
      <button type="button" class="flex w-full items-center justify-between px-3 py-2 text-sm font-medium" :aria-expanded="expanded" @click="expanded = !expanded">
        <span>{{ expanded ? t('review.hideItems') : t(liveOnly ? 'review.showAreas' : 'review.showItems', { count: items.length }) }}</span>
        <span class="text-xs text-slate-500">{{ t('review.selected', { selected: selectedCount, total: items.length }) }}</span>
      </button>
      <div v-if="expanded" class="border-t border-slate-200 dark:border-slate-800">
        <label class="flex items-center gap-2 px-3 py-2 text-xs font-medium">
          <input type="checkbox" class="accent-teal-600" :checked="excluded.size === 0" @change="toggleAll" /> {{ t('review.selectAll') }}
        </label>
        <ul class="max-h-72 overflow-y-auto">
          <li v-for="item in items" :key="item.id" class="border-t border-slate-100 dark:border-slate-800/60">
            <label class="flex items-start gap-2 px-3 py-2 text-xs">
              <input type="checkbox" class="mt-0.5 accent-teal-600" :checked="!excluded.has(item.id)" @change="toggle(item.id)" />
              <img v-if="item.thumbnailUrl" :src="item.thumbnailUrl" alt="" referrerpolicy="no-referrer" loading="lazy" class="h-14 w-14 shrink-0 rounded-md object-cover" />
              <span class="min-w-0 flex-1">
                <span class="block font-medium text-slate-500">{{ t(`category.${item.category}` as MessageKey) }} · @{{ item.targetUsername }}<template v-if="item.threadTitle"> · {{ item.threadTitle }}</template></span>
                <span class="block" :class="scanJob ? 'break-words' : 'truncate'">{{ describe(item) }}</span>
                <a
                  v-if="scanJob && item.sourceUrl"
                  :href="item.sourceUrl"
                  target="_blank"
                  rel="noreferrer noopener"
                  class="text-teal-700 underline dark:text-teal-300"
                  @click.stop
                  >{{ t('review.openPost') }}</a
                >
              </span>
            </label>
          </li>
        </ul>
      </div>
    </div>

    <DiagnosticsPanel v-if="scanJob" :job-id="jobId" :open="items.length === 0" />

    <div v-if="summary?.warnings.length || summary?.filesSkipped.length" class="rounded-lg bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
      <p class="font-semibold">{{ t('review.warnings') }}</p>
      <ul class="mt-1 list-disc pl-4">
        <li v-for="w in summary?.warnings" :key="w">{{ w }}</li>
        <li v-for="f in summary?.filesSkipped" :key="f.path">{{ f.path }}: {{ f.reason }}</li>
      </ul>
    </div>

    <div class="rounded-xl bg-sky-50 p-3 text-sm text-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
      <p class="font-semibold">{{ t('review.safetyTitle') }}</p>
      <p class="mt-1">{{ liveOnly ? t('review.safetyBodyLive', { preset: presetLabel }) : t('review.safetyBody', { preset: presetLabel, duration: estimate }) }}</p>
    </div>

    <div class="flex gap-2">
      <button type="button" class="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium dark:border-slate-700" @click="emit('back')">{{ t('review.back') }}</button>
      <button type="button" :disabled="busy || selectedCount === 0" class="flex-1 rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-50" @click="start">
        {{ t('review.start') }}
      </button>
    </div>
  </section>
</template>
