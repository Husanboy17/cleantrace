<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { onEvent, sendRequest } from '@/shared/messaging';
import type { ExtensionStatus } from '@/shared/types';

const status = ref<ExtensionStatus | null>(null);
const error = ref<string | null>(null);
let stopListening: (() => void) | null = null;

async function refreshStatus(): Promise<void> {
  try {
    status.value = await sendRequest('getStatus', {});
    error.value = null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}

onMounted(() => {
  void refreshStatus();
  stopListening = onEvent((event) => {
    if (event.type === 'tabConnected' || event.type === 'tabDisconnected') void refreshStatus();
  });
});

onUnmounted(() => stopListening?.());
</script>

<template>
  <main class="min-h-screen bg-white p-4 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
    <header class="flex items-center justify-between gap-2">
      <h1 class="text-lg font-semibold tracking-tight">CleanTrace</h1>
      <span class="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
        100% Local — Zero Password
      </span>
    </header>

    <section class="mt-6 rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-800">
      <p v-if="error" class="text-red-600 dark:text-red-400">{{ error }}</p>
      <template v-else-if="status">
        <p>Version: {{ status.version }}</p>
        <p>Instagram tabs connected: {{ status.connectedTabIds.length }}</p>
      </template>
      <p v-else class="text-slate-500">Connecting…</p>
    </section>
  </main>
</template>
