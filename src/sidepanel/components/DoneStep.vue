<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { TraceItem } from '@/core/parser/types';
import { buildCsv, buildHtmlReport, summarize } from '@/core/report/exporter';
import { countLiveRemovals } from '@/core/engine/liveItems';
import { useI18n } from '../composables/useI18n';
import { getStore } from '../composables/useStore';
import { downloadText, openPrintView } from '../download';
import DiagnosticsPanel from './DiagnosticsPanel.vue';

const props = defineProps<{ jobId: string }>();
const emit = defineEmits<{ retry: []; reset: [] }>();
const { t, locale } = useI18n();

const items = ref<TraceItem[]>([]);
const targets = ref<string[]>([]);
const liveRemoved = ref(0);

onMounted(async () => {
  const store = await getStore();
  const [job, all, logs] = await Promise.all([store.getJob(props.jobId), store.getItemsByJob(props.jobId), store.getAuditLogs(props.jobId)]);
  items.value = all.sort((a, b) => a.seq - b.seq);
  liveRemoved.value = countLiveRemovals(logs);
  targets.value = job?.targetUsernames ?? [];
});

const summary = computed(() => summarize(items.value, liveRemoved.value));
const stamp = (): string => new Date().toISOString().slice(0, 10);

function exportCsv(): void {
  downloadText(`cleantrace-${stamp()}.csv`, buildCsv(items.value, locale.value), 'text/csv;charset=utf-8');
}

async function exportReport(): Promise<void> {
  await openPrintView(buildHtmlReport({ jobId: props.jobId, targetUsernames: targets.value, items: items.value, generatedAt: Date.now(), liveRemoved: liveRemoved.value }, locale.value));
}

async function retry(): Promise<void> {
  await (await getStore()).requeueFailed(props.jobId);
  emit('retry');
}
</script>

<template>
  <section class="space-y-4">
    <h2 class="text-base font-semibold">{{ t('done.title') }}</h2>
    <div class="grid grid-cols-3 gap-2 text-center">
      <div class="rounded-xl bg-emerald-50 p-3 dark:bg-emerald-950/40">
        <p class="text-2xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">{{ summary.cleaned }}</p>
        <p class="text-[11px] text-emerald-900 dark:text-emerald-200">{{ t('done.cleaned') }}</p>
      </div>
      <div class="rounded-xl bg-slate-100 p-3 dark:bg-slate-800">
        <p class="text-2xl font-semibold tabular-nums">{{ summary.unavailable }}</p>
        <p class="text-[11px] text-slate-600 dark:text-slate-300">{{ t('done.unavailable') }}</p>
      </div>
      <div class="rounded-xl bg-amber-50 p-3 dark:bg-amber-950/40">
        <p class="text-2xl font-semibold tabular-nums text-amber-700 dark:text-amber-300">{{ summary.failedOrSkipped }}</p>
        <p class="text-[11px] text-amber-900 dark:text-amber-200">{{ t('done.failed') }}</p>
      </div>
    </div>

    <button v-if="items.some((i) => i.status === 'failed')" type="button" class="w-full rounded-lg border border-slate-300 py-2.5 text-sm font-semibold hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" @click="retry">
      {{ t('done.retry') }}
    </button>
    <div class="grid grid-cols-2 gap-2">
      <button type="button" class="rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-700" @click="exportCsv">{{ t('done.exportCsv') }}</button>
      <button type="button" class="rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-700" @click="exportReport">{{ t('done.exportReport') }}</button>
    </div>
    <DiagnosticsPanel :job-id="jobId" :open="summary.failedOrSkipped > 0 && summary.cleaned === 0" />
    <button type="button" class="w-full rounded-lg px-3 py-2 text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" @click="emit('reset')">{{ t('done.newJob') }}</button>
  </section>
</template>
