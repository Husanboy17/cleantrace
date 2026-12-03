<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import type { AuditLogEntry } from '@/storage/db';
import type { MessageKey } from '@/shared/i18n';
import type { Telemetry } from '../composables/useEngine';
import { useI18n } from '../composables/useI18n';
import { getStore } from '../composables/useStore';

const props = defineProps<{ jobId: string; telemetry: Telemetry | null; receivedAt: number }>();
const emit = defineEmits<{ pause: []; resume: []; stop: [] }>();
const { t, locale } = useI18n();

const now = ref(Date.now());
const logs = ref<AuditLogEntry[]>([]);
const showLog = ref(false);
let timer: number | undefined;

async function loadLogs(): Promise<void> {
  const all = await (await getStore()).getAuditLogs(props.jobId);
  logs.value = all.slice(-50).reverse();
}

onMounted(() => {
  void loadLogs();
  timer = window.setInterval(() => {
    now.value = Date.now();
    if (showLog.value) void loadLogs();
  }, 1000);
});
onUnmounted(() => window.clearInterval(timer));

const done = computed(() => (props.telemetry ? props.telemetry.completed + props.telemetry.failed + props.telemetry.skipped : 0));
const total = computed(() => done.value + (props.telemetry?.remaining ?? 0));
const ratio = computed(() => (total.value ? done.value / total.value : 0));
const circumference = 2 * Math.PI * 42;
const countdown = computed(() => {
  const next = props.telemetry?.nextActionInMs;
  if (next === null || next === undefined) return null;
  return Math.max(0, Math.ceil((next - (now.value - props.receivedAt)) / 1000));
});
const running = computed(() => props.telemetry?.state === 'RUNNING');
const resumeTime = computed(() =>
  props.telemetry?.cooldownEndsAt ? new Date(props.telemetry.cooldownEndsAt).toLocaleTimeString(locale.value === 'uz' ? 'uz-Latn' : locale.value, { hour: '2-digit', minute: '2-digit' }) : '',
);
const quotaRatio = computed(() => (props.telemetry ? Math.min(1, props.telemetry.hourlyUsed / Math.max(1, props.telemetry.hourlyLimit)) : 0));

function logLine(entry: AuditLogEntry): string {
  if (entry.action === 'status_changed' && entry.toStatus) return `${t(`status.${entry.toStatus}` as MessageKey)}${entry.message ? ` · ${entry.message}` : ''}`;
  return entry.message ? `${entry.action} · ${entry.message}` : entry.action;
}
</script>

<template>
  <section class="space-y-4">
    <h2 class="text-base font-semibold">{{ t('run.title') }}</h2>

    <div v-if="telemetry?.autoPaused" role="alert" class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{{ t('run.autoPaused') }}</div>
    <div v-else-if="telemetry?.state === 'RATE_LIMITED' || telemetry?.state === 'COOLDOWN'" role="status" class="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
      {{ t('run.rateLimited', { time: resumeTime }) }}
    </div>

    <div class="flex items-center gap-4">
      <svg viewBox="0 0 100 100" class="h-28 w-28 shrink-0 -rotate-90" role="img" :aria-label="t('run.progress', { done, total })">
        <circle cx="50" cy="50" r="42" fill="none" stroke-width="10" class="stroke-slate-200 dark:stroke-slate-800" />
        <circle cx="50" cy="50" r="42" fill="none" stroke-width="10" stroke-linecap="round" class="stroke-teal-600 transition-all" :stroke-dasharray="circumference" :stroke-dashoffset="circumference * (1 - ratio)" />
        <text x="50" y="50" text-anchor="middle" dominant-baseline="central" class="rotate-90 fill-current text-[18px] font-semibold" transform-origin="50 50">{{ Math.round(ratio * 100) }}%</text>
      </svg>
      <div class="min-w-0 space-y-1 text-sm">
        <p class="font-semibold tabular-nums">{{ t('run.progress', { done, total }) }}</p>
        <p class="text-slate-600 dark:text-slate-300">{{ t('run.activeTask', { state: t(`state.${telemetry?.state ?? 'IDLE'}` as MessageKey) }) }}</p>
        <p v-if="running && countdown !== null" class="tabular-nums text-slate-500" role="timer">{{ t('run.nextAction', { seconds: countdown }) }}</p>
      </div>
    </div>

    <div class="space-y-1">
      <div class="flex justify-between text-xs text-slate-500">
        <span>{{ t('settings.hourlyCap') }}</span>
        <span class="tabular-nums">{{ t('run.quota', { used: telemetry?.hourlyUsed ?? 0, limit: telemetry?.hourlyLimit ?? 0 }) }}</span>
      </div>
      <div class="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
        <div class="h-full transition-all" :class="quotaRatio > 0.85 ? 'bg-amber-500' : 'bg-teal-600'" :style="{ width: `${quotaRatio * 100}%` }" />
      </div>
    </div>

    <div class="flex gap-2">
      <button v-if="running" type="button" class="flex-1 rounded-lg border border-slate-300 py-2.5 text-sm font-semibold hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800" @click="emit('pause')">{{ t('run.pause') }}</button>
      <button v-else type="button" class="flex-1 rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-700" @click="emit('resume')">{{ t('run.resume') }}</button>
      <button type="button" class="flex-1 rounded-lg bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700" @click="emit('stop')">{{ t('run.stop') }}</button>
    </div>
    <p class="text-xs text-slate-500">{{ t('run.keepTabOpen') }}</p>

    <details class="rounded-xl border border-slate-200 text-xs dark:border-slate-800" @toggle="showLog = ($event.target as HTMLDetailsElement).open">
      <summary class="cursor-pointer px-3 py-2 text-sm font-medium">{{ t('run.log') }}</summary>
      <ul class="max-h-56 overflow-y-auto border-t border-slate-200 font-mono dark:border-slate-800">
        <li v-for="entry in logs" :key="entry.id" class="flex gap-2 border-b border-slate-100 px-3 py-1 last:border-0 dark:border-slate-800/60">
          <span class="shrink-0 text-slate-400">{{ new Date(entry.timestamp).toLocaleTimeString() }}</span>
          <span class="min-w-0 break-words">{{ logLine(entry) }}</span>
        </li>
      </ul>
    </details>
  </section>
</template>
