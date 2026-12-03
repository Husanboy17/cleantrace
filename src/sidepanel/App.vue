<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import AppHeader from './components/AppHeader.vue';
import StepIndicator from './components/StepIndicator.vue';
import SettingsModal from './components/SettingsModal.vue';
import SetupStep from './components/SetupStep.vue';
import ReviewStep from './components/ReviewStep.vue';
import RunStep from './components/RunStep.vue';
import DoneStep from './components/DoneStep.vue';
import ScanStep from './components/ScanStep.vue';
import { useEngine } from './composables/useEngine';
import { useI18n } from './composables/useI18n';
import { recallJob, rememberJob } from './composables/useStore';
import { sendRequest } from '@/shared/messaging';

type Step = 'setup' | 'scan' | 'review' | 'run' | 'done';
const STEP_INDEX: Record<Step, number> = { setup: 0, scan: 0, review: 1, run: 2, done: 3 };
const ACTIVE_STATES = new Set(['RUNNING', 'PAUSED', 'COOLDOWN', 'RATE_LIMITED']);

const { t } = useI18n();
const engine = useEngine();
const jobId = ref<string | null>(null);
const step = ref<Step>('setup');
const showSettings = ref(false);
const error = ref<string | null>(null);

function stepFor(state: string | undefined, engineJob: string | null | undefined): Step | null {
  if (!state || !jobId.value || engineJob !== jobId.value) return null;
  if (ACTIVE_STATES.has(state) || state === 'ERROR') return 'run';
  if (state === 'COMPLETED') return 'done';
  return null;
}

onMounted(async () => {
  await engine.refresh();
  const remembered = engine.telemetry.value?.jobId ?? (await recallJob());
  if (!remembered) return;
  jobId.value = remembered;
  const { progress } = await sendRequest('getScanProgress', {}).catch(() => ({ progress: null }));
  const scanning = progress?.jobId === remembered && (progress.phase === 'profile' || progress.phase === 'posts');
  step.value = scanning ? 'scan' : (stepFor(engine.telemetry.value?.state, engine.telemetry.value?.jobId) ?? 'review');
});

watch(
  () => [engine.telemetry.value?.state, engine.telemetry.value?.jobId] as const,
  ([state, engineJob]) => {
    const next = stepFor(state, engineJob);
    if (next && step.value !== 'setup') step.value = next;
  },
);

async function guard(task: () => Promise<unknown>): Promise<void> {
  try {
    error.value = null;
    await task();
  } catch (e) {
    error.value = t('error.generic', { error: e instanceof Error ? e.message : String(e) });
  }
}

async function onScanning(id: string): Promise<void> {
  jobId.value = id;
  await rememberJob(id);
  step.value = 'scan';
}

async function onReady(id: string): Promise<void> {
  jobId.value = id;
  await rememberJob(id);
  step.value = 'review';
}

const start = () =>
  guard(async () => {
    if (!jobId.value) return;
    step.value = 'run';
    await engine.start(jobId.value);
  });

async function reset(): Promise<void> {
  jobId.value = null;
  await rememberJob(null);
  step.value = 'setup';
}

const currentIndex = computed(() => STEP_INDEX[step.value]);
</script>

<template>
  <main class="mx-auto min-h-screen max-w-xl space-y-5 bg-white p-4 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
    <AppHeader @settings="showSettings = true" />
    <StepIndicator :current="currentIndex" />

    <p v-if="error || engine.error.value" role="alert" class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
      {{ error ?? t('error.generic', { error: engine.error.value ?? '' }) }}
    </p>

    <p v-if="step === 'run' && engine.notice.value" role="alert" class="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
      {{ t(`notice.${engine.notice.value}`) }}
    </p>

    <SetupStep v-if="step === 'setup'" @ready="onReady" @scanning="onScanning" />
    <ScanStep v-else-if="step === 'scan' && jobId" :key="`${jobId}-scan`" :job-id="jobId" @finished="step = 'review'" />
    <ReviewStep v-else-if="step === 'review' && jobId" :key="jobId" :job-id="jobId" @back="reset" @start="start" />
    <RunStep
      v-else-if="step === 'run' && jobId"
      :job-id="jobId"
      :telemetry="engine.telemetry.value"
      :received-at="engine.receivedAt.value"
      @pause="guard(engine.pause)"
      @resume="start"
      @stop="guard(engine.emergencyStop)"
    />
    <DoneStep v-else-if="step === 'done' && jobId" :key="`${jobId}-done`" :job-id="jobId" @retry="start" @reset="reset" />

    <SettingsModal v-if="showSettings" @close="showSettings = false" @wiped="reset" />
  </main>
</template>
