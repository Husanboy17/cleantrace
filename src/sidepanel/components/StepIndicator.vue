<script setup lang="ts">
import { useI18n } from '../composables/useI18n';
import type { MessageKey } from '@/shared/i18n';

defineProps<{ current: number }>();
const { t } = useI18n();
const steps: MessageKey[] = ['steps.setup', 'steps.review', 'steps.run', 'steps.done'];
</script>

<template>
  <ol class="grid grid-cols-4 gap-1 text-[11px] font-medium">
    <li v-for="(key, index) in steps" :key="key" class="flex flex-col gap-1" :aria-current="index === current ? 'step' : undefined">
      <span class="h-1 rounded-full" :class="index <= current ? 'bg-teal-600' : 'bg-slate-200 dark:bg-slate-700'" />
      <span :class="index === current ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400'">{{ index + 1 }}. {{ t(key) }}</span>
    </li>
  </ol>
</template>
