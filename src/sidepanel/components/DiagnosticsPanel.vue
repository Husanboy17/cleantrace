<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { sendRequest } from '@/shared/messaging';
import { buildDebugReport, parseDiagnosticNotes, type DiagnosticEntry } from '@/core/report/debugReport';
import { useI18n } from '../composables/useI18n';
import { getStore } from '../composables/useStore';
import { downloadText } from '../download';

const props = defineProps<{ jobId: string; open?: boolean }>();
const { t, locale } = useI18n();

const entries = ref<DiagnosticEntry[]>([]);
const loaded = ref(false);

onMounted(async () => {
  const store = await getStore();
  entries.value = parseDiagnosticNotes(await store.getAuditLogs(props.jobId));
  loaded.value = true;
});

const KEY_PROBES = ['postLinks', 'likeActive', 'likeInactive', 'ownProfileLinks', 'ownComments', 'commentOptions'];
const rows = computed(() =>
  entries.value.map((entry) => ({
    path: entry.diagnostics?.path ?? '',
    status: entry.status + (entry.reason ? ` (${entry.reason})` : ''),
    probes: Object.entries(entry.diagnostics?.probes ?? {})
      .filter(([key]) => KEY_PROBES.includes(key))
      .map(([key, value]) => `${key}: ${value}`)
      .join(', '),
    notes: entry.diagnostics?.notes.join('; ') ?? '',
  })),
);

async function exportReport(): Promise<void> {
  const store = await getStore();
  const [items, logs, settings] = await Promise.all([
    store.getItemsByJob(props.jobId),
    store.getAuditLogs(props.jobId),
    sendRequest('getSettings', {}).catch(() => null),
  ]);
  const json = buildDebugReport({
    appVersion: chrome.runtime.getManifest().version,
    selectorVersion: settings?.selectorVersion ?? 0,
    uiLanguage: locale.value,
    userAgent: navigator.userAgent,
    generatedAt: Date.now(),
    items,
    logs,
  });
  downloadText(`cleantrace-debug-${new Date().toISOString().slice(0, 10)}.json`, json, 'application/json');
}
</script>

<template>
  <details v-if="loaded" class="rounded-xl border border-slate-200 text-sm dark:border-slate-800" :open="open">
    <summary class="cursor-pointer px-3 py-2 font-medium">{{ t('diag.title') }} ({{ entries.length }})</summary>
    <div class="space-y-2 border-t border-slate-200 p-3 dark:border-slate-800">
      <p class="text-xs text-slate-500">{{ t('diag.intro') }}</p>
      <p v-if="entries.length === 0" class="text-xs">{{ t('diag.empty') }}</p>
      <ul v-else class="max-h-56 space-y-1.5 overflow-y-auto text-xs">
        <li v-for="(row, i) in rows" :key="i" class="rounded-md bg-slate-50 px-2 py-1.5 dark:bg-slate-900">
          <span class="block font-mono">{{ row.path }} · {{ row.status }}</span>
          <span v-if="row.probes" class="block text-slate-500">{{ row.probes }}</span>
          <span v-if="row.notes" class="block text-amber-700 dark:text-amber-300">{{ row.notes }}</span>
        </li>
      </ul>
      <button type="button" class="w-full rounded-lg border border-slate-300 py-2 text-xs font-semibold hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" @click="exportReport">
        {{ t('diag.export') }}
      </button>
      <p class="text-[11px] text-slate-500">{{ t('diag.privacy') }}</p>
    </div>
  </details>
</template>
