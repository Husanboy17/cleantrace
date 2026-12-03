<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { onEvent, sendRequest, type ScanProgress } from '@/shared/messaging';
import { useI18n } from '../composables/useI18n';

const props = defineProps<{ jobId: string }>();
const emit = defineEmits<{ finished: [] }>();
const { t } = useI18n();

const progress = ref<ScanProgress | null>(null);
const stopping = ref(false);

const finished = computed(() => progress.value !== null && ['done', 'stopped', 'error'].includes(progress.value.phase));
const rateLimited = computed(() => progress.value?.error?.startsWith('rate_limited') ?? false);
const percent = computed(() => (progress.value && progress.value.total ? Math.round((progress.value.visited / progress.value.total) * 100) : 5));

function apply(next: ScanProgress | null): void {
  if (!next || next.jobId !== props.jobId) return;
  progress.value = next;
  if (next.phase === 'done') emit('finished');
}

const off = onEvent((event) => {
  if (event.type === 'scanProgress') apply(event.payload);
});
onUnmounted(off);
onMounted(async () => {
  const { progress: current } = await sendRequest('getScanProgress', {});
  apply(current);
});

async function stop(): Promise<void> {
  stopping.value = true;
  await sendRequest('stopLiveScan', {}).catch(() => undefined);
}
</script>

<template>
  <section class="space-y-4">
    <h2 class="text-base font-semibold">{{ finished ? t(progress?.phase === 'done' ? 'scan.done' : 'scan.stopped') : t('scan.title') }}</h2>

    <div class="space-y-1">
      <div class="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
        <div class="h-full bg-teal-600 transition-all" :style="{ width: `${finished ? 100 : percent}%` }" />
      </div>
      <p class="text-sm" role="status">
        {{
          !progress || progress.phase === 'profile'
            ? t('scan.profile')
            : progress.phase === 'activity'
              ? t('scan.activity', { visited: progress.visited, total: progress.total })
              : t('scan.posts', { visited: progress.visited, total: progress.total })
        }}
      </p>
      <p class="text-sm font-medium">{{ t('scan.found', { comment: progress?.found.comment ?? 0, like: progress?.found.like ?? 0 }) }}</p>
    </div>

    <p v-if="rateLimited" role="alert" class="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">{{ t('scan.rateLimited') }}</p>
    <p v-else-if="progress?.phase === 'error'" role="alert" class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
      {{ t('scan.error', { error: progress.error ?? '' }) }}
    </p>
    <p v-if="!finished" class="rounded-xl bg-sky-50 p-3 text-sm text-sky-900 dark:bg-sky-950/40 dark:text-sky-100">{{ t('scan.slowNote') }}</p>

    <button
      v-if="!finished"
      type="button"
      :disabled="stopping"
      class="w-full rounded-lg border border-slate-300 py-2.5 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
      @click="stop"
    >
      {{ t('scan.stop') }}
    </button>
    <button v-else type="button" class="w-full rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-700" @click="emit('finished')">
      {{ t('scan.review') }}
    </button>
  </section>
</template>
