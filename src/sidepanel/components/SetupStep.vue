<script setup lang="ts">
import { computed, ref } from 'vue';
import { normalizeLoosePath, normalizeTargets, parseMetaArchive, type ArchiveSource } from '@/core/parser';
import { sendRequest, type ScanArea } from '@/shared/messaging';
import { createId } from '@/shared/utils/ids';
import type { MessageKey } from '@/shared/i18n';
import { useI18n } from '../composables/useI18n';
import { getStore } from '../composables/useStore';

const emit = defineEmits<{ ready: [jobId: string]; scanning: [jobId: string] }>();
const { t } = useI18n();

const targetsInput = ref('');
const mode = ref<'archive' | 'live'>('archive');
const files = ref<File[]>([]);
const ownerName = ref('');
const dragging = ref(false);
const progress = ref<{ done: number; total: number } | null>(null);
const error = ref<string | null>(null);
const liveAreas = ref<ScanArea[]>(['comment', 'like']);
const ownInput = ref('');
const maxPosts = ref(12);
const maxItems = ref(200);
const maxLikes = ref(50);
const pace = ref<'fast' | 'safe'>('fast');
const LIKE_LIMITS = [25, 50, 100, 200, 500] as const;
const method = ref<'activity' | 'profile'>('activity');
const ITEM_LIMITS = [100, 200, 500] as const;
const starting = ref(false);
const SCAN_AREAS: readonly ScanArea[] = ['comment', 'like'];
const POST_LIMITS = [6, 12, 24, 48] as const;
const fileInput = ref<HTMLInputElement | null>(null);

const targets = computed(() => normalizeTargets(targetsInput.value));
const liveLabels: Record<ScanArea, MessageKey> = { comment: 'setup.liveComments', like: 'setup.liveLikes' };
const ownUsername = computed(() => normalizeTargets(ownInput.value)[0] ?? null);

function pick(list: FileList | null | undefined): void {
  files.value = list ? Array.from(list).filter((f) => /\.(zip|json)$/i.test(f.name)) : [];
  error.value = null;
}

function onDrop(event: DragEvent): void {
  dragging.value = false;
  pick(event.dataTransfer?.files);
}

function toSource(selected: File[]): ArchiveSource {
  const zip = selected.find((f) => /\.zip$/i.test(f.name));
  if (zip) return { type: 'zip', data: zip };
  return {
    type: 'files',
    files: selected.map((file, index) => ({ path: normalizeLoosePath(file.webkitRelativePath || file.name, index), content: file })),
  };
}

async function buildFromArchive(): Promise<void> {
  if (targets.value.length === 0) return void (error.value = t('setup.targetInvalid'));
  error.value = null;
  progress.value = { done: 0, total: 0 };
  try {
    const jobId = createId();
    const { items, summary } = await parseMetaArchive(toSource(files.value), {
      jobId,
      targets: targets.value,
      ...(ownerName.value.trim() ? { ownerName: ownerName.value.trim() } : {}),
      onProgress: (p) => (progress.value = { done: p.processedFiles, total: p.totalFiles }),
    });
    const store = await getStore();
    await store.createJob(jobId, summary.targetUsernames);
    await store.insertTraceItems(jobId, items, summary);
    // Drop the File handles once everything is committed to IndexedDB.
    files.value = [];
    if (fileInput.value) fileInput.value.value = '';
    emit('ready', jobId);
  } catch (e) {
    error.value = t('setup.parseFailed', { error: e instanceof Error ? e.message : String(e) });
  } finally {
    progress.value = null;
  }
}

async function buildLive(): Promise<void> {
  if (targets.value.length === 0) return void (error.value = t('setup.targetInvalid'));
  if (method.value === 'profile' && liveAreas.value.includes('comment') && !ownUsername.value) return void (error.value = t('setup.ownUsernameInvalid'));
  if (liveAreas.value.length === 0) return void (error.value = t('setup.liveNone'));
  starting.value = true;
  try {
    error.value = null;
    const jobId = createId();
    const store = await getStore();
    await store.createJob(jobId, targets.value);
    const { started } = await sendRequest('startLiveScan', {
      jobId,
      ownUsername: ownUsername.value,
      areas: [...liveAreas.value],
      maxPosts: maxPosts.value,
      maxItems: maxItems.value,
      maxLikes: maxLikes.value,
      pace: pace.value,
      method: method.value,
    });
    if (!started) throw new Error('busy');
    emit('scanning', jobId);
  } catch (e) {
    error.value = t('error.generic', { error: e instanceof Error ? e.message : String(e) });
  } finally {
    starting.value = false;
  }
}
</script>

<template>
  <section class="space-y-4">
    <h2 class="text-base font-semibold">{{ t('setup.title') }}</h2>

    <label class="block space-y-1 text-sm">
      <span class="font-medium">{{ t('setup.targetLabel') }}</span>
      <input
        v-model="targetsInput"
        type="text"
        autocomplete="off"
        spellcheck="false"
        :placeholder="t('setup.targetPlaceholder')"
        class="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 focus:border-teal-600 focus:outline-none dark:border-slate-700"
      />
      <span class="block text-xs text-slate-500">{{ t('setup.targetHint') }}</span>
    </label>
    <div v-if="targets.length" class="flex flex-wrap gap-1.5">
      <span v-for="name in targets" :key="name" class="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium dark:bg-slate-800">@{{ name }}</span>
    </div>

    <div role="tablist" class="grid grid-cols-2 rounded-lg bg-slate-100 p-1 text-sm font-medium dark:bg-slate-800">
      <button
        v-for="m in (['archive', 'live'] as const)"
        :key="m"
        role="tab"
        type="button"
        :aria-selected="mode === m"
        class="rounded-md px-2 py-1.5 transition-colors"
        :class="mode === m ? 'bg-white shadow-sm dark:bg-slate-900' : 'text-slate-500'"
        @click="mode = m"
      >
        {{ t(m === 'archive' ? 'setup.modeArchive' : 'setup.modeLive') }}
      </button>
    </div>

    <div v-if="mode === 'archive'" class="space-y-3">
      <p class="text-sm text-slate-600 dark:text-slate-300">{{ t('setup.archiveIntro') }}</p>
      <details class="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
        <summary class="cursor-pointer font-medium">{{ t('setup.guideTitle') }}</summary>
        <ol class="mt-2 list-decimal space-y-1 pl-4 text-slate-600 dark:text-slate-300">
          <li>{{ t('setup.guide1') }}</li>
          <li>{{ t('setup.guide2') }}</li>
          <li>{{ t('setup.guide3') }}</li>
        </ol>
      </details>
      <button
        type="button"
        class="flex w-full flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-6 text-center text-sm transition-colors"
        :class="dragging ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/30' : 'border-slate-300 hover:border-teal-500 dark:border-slate-700'"
        @click="fileInput?.click()"
        @dragover.prevent="dragging = true"
        @dragleave="dragging = false"
        @drop.prevent="onDrop"
      >
        <svg viewBox="0 0 24 24" class="h-6 w-6 text-slate-400" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 16V4m0 0-4 4m4-4 4 4M4 20h16" /></svg>
        <span>{{ files.length ? t('setup.dropzoneSelected', { count: files.length }) : t('setup.dropzone') }}</span>
      </button>
      <input ref="fileInput" type="file" accept=".zip,.json,application/zip,application/json" multiple class="hidden" @change="pick(($event.target as HTMLInputElement).files)" />
      <label class="block space-y-1 text-sm">
        <span class="text-xs text-slate-500">{{ t('setup.ownerName') }}</span>
        <input v-model="ownerName" type="text" autocomplete="off" class="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-1.5 dark:border-slate-700" />
      </label>
      <div v-if="progress" class="space-y-1">
        <div class="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
          <div class="h-full bg-teal-600 transition-all" :style="{ width: progress.total ? `${(progress.done / progress.total) * 100}%` : '5%' }" />
        </div>
        <p class="text-xs text-slate-500" role="status">{{ t('setup.parsing', { done: progress.done, total: progress.total }) }}</p>
      </div>
      <button
        type="button"
        :disabled="!files.length || !targets.length || progress !== null"
        class="w-full rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
        @click="buildFromArchive"
      >
        {{ t('setup.parse') }}
      </button>
    </div>

    <div v-else class="space-y-3">
      <fieldset class="space-y-1.5 text-sm">
        <label v-for="m in (['activity', 'profile'] as const)" :key="m" class="flex items-start gap-2">
          <input v-model="method" type="radio" :value="m" class="mt-1 accent-teal-600" />
          <span>
            <span class="block font-medium">{{ t(m === 'activity' ? 'setup.methodActivity' : 'setup.methodProfile') }}</span>
            <span class="block text-xs text-slate-500">{{ t(m === 'activity' ? 'setup.methodActivityHint' : 'setup.liveIntro') }}</span>
          </span>
        </label>
      </fieldset>
      <label v-if="method === 'profile' && liveAreas.includes('comment')" class="block space-y-1 text-sm">
        <span class="font-medium">{{ t('setup.ownUsername') }}</span>
        <input
          v-model="ownInput"
          type="text"
          autocomplete="off"
          spellcheck="false"
          placeholder="@username"
          class="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 focus:border-teal-600 focus:outline-none dark:border-slate-700"
        />
        <span class="block text-xs text-slate-500">{{ t('setup.ownUsernameHint') }}</span>
      </label>
      <label v-for="area in SCAN_AREAS" :key="area" class="flex items-center gap-2 text-sm">
        <input v-model="liveAreas" type="checkbox" :value="area" class="accent-teal-600" />
        {{ t(liveLabels[area]) }}
      </label>
      <label v-if="method === 'activity' && liveAreas.includes('comment')" class="flex items-center justify-between gap-2 text-sm">
        <span>{{ t('setup.maxItems') }}</span>
        <select v-model.number="maxItems" class="rounded-lg border border-slate-300 bg-transparent px-2 py-1 dark:border-slate-700">
          <option v-for="n in ITEM_LIMITS" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <div v-if="method === 'activity' && liveAreas.includes('like')" class="space-y-1 text-sm">
        <label class="flex items-center justify-between gap-2">
          <span>{{ t('setup.maxLikes') }}</span>
          <select v-model.number="maxLikes" class="rounded-lg border border-slate-300 bg-transparent px-2 py-1 dark:border-slate-700">
            <option v-for="n in LIKE_LIMITS" :key="n" :value="n">{{ n }}</option>
          </select>
        </label>
        <fieldset class="space-y-1 pt-1">
          <label v-for="p in (['fast', 'safe'] as const)" :key="p" class="flex items-start gap-2">
            <input v-model="pace" type="radio" :value="p" class="mt-1 accent-teal-600" />
            <span>
              <span class="block font-medium">{{ t(p === 'fast' ? 'setup.paceFast' : 'setup.paceSafe') }}</span>
              <span class="block text-xs text-slate-500">{{ t(p === 'fast' ? 'setup.paceFastHint' : 'setup.paceSafeHint') }}</span>
            </span>
          </label>
        </fieldset>
      </div>
      <label v-if="method === 'profile'" class="flex items-center justify-between gap-2 text-sm">
        <span>{{ t('setup.maxPosts') }}</span>
        <select v-model.number="maxPosts" class="rounded-lg border border-slate-300 bg-transparent px-2 py-1 dark:border-slate-700">
          <option v-for="n in POST_LIMITS" :key="n" :value="n">{{ n }}</option>
        </select>
      </label>
      <button
        type="button"
        :disabled="!targets.length || (method === 'profile' && liveAreas.includes('comment') && !ownUsername) || starting"
        class="w-full rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
        @click="buildLive"
      >
        {{ t('setup.liveScanStart') }}
      </button>
    </div>

    <p v-if="error" role="alert" class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">{{ error }}</p>
  </section>
</template>
