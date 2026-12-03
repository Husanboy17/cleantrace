import { TraceStore } from '@/storage/db';
import { chromeLocalStorage } from '@/shared/utils/storage';

let storePromise: Promise<TraceStore> | null = null;
export const CURRENT_JOB_KEY = 'ui.currentJobId';

export function getStore(): Promise<TraceStore> {
  storePromise ??= TraceStore.open();
  return storePromise;
}

export async function rememberJob(jobId: string | null): Promise<void> {
  if (jobId) await chromeLocalStorage.set(CURRENT_JOB_KEY, jobId);
  else await chromeLocalStorage.remove(CURRENT_JOB_KEY);
}

export async function recallJob(): Promise<string | null> {
  const value = await chromeLocalStorage.get(CURRENT_JOB_KEY);
  return typeof value === 'string' ? value : null;
}

/** Drops the cached connection after a privacy wipe so the next call reopens a clean database. */
export function forgetStore(): void {
  storePromise = null;
}
