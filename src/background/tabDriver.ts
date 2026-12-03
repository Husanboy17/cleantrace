import { sendRequest } from '@/shared/messaging/client';
import type { ScanResponse, StepOutcome } from '@/shared/messaging/protocol';
import type { StepRequest, TabActivity, TabDriver } from './orchestrator';

const INSTAGRAM_HOME = 'https://www.instagram.com/';
const LOAD_TIMEOUT_MS = 30_000;
const STEP_TIMEOUT_MS = 120_000;

function waitForTabComplete(tabId: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('Tab load timed out'));
    }, LOAD_TIMEOUT_MS);
    const listener = (updatedId: number, info: { status?: string }): void => {
      if (updatedId === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function waitForContentScript(tabId: number): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      await sendRequest('ping', {}, { tabId });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error('Content script did not respond');
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

export function createChromeTabDriver(): TabDriver {
  let dedicatedTabId: number | null = null;
  const activity = new Map<number, TabActivity>();
  const during = async <T>(tabId: number, kind: TabActivity, task: () => Promise<T>): Promise<T> => {
    activity.set(tabId, kind);
    try {
      return await task();
    } finally {
      activity.delete(tabId);
    }
  };
  return {
    activity: (tabId) => activity.get(tabId) ?? 'idle',
    async ensureTab() {
      if (dedicatedTabId !== null) {
        const existing = await chrome.tabs.get(dedicatedTabId).catch(() => null);
        if (existing?.id !== undefined) return existing.id;
      }
      const tab = await chrome.tabs.create({ url: INSTAGRAM_HOME, active: true });
      const tabId = tab.id;
      if (tabId === undefined) throw new Error('Could not open an Instagram tab');
      dedicatedTabId = tabId;
      await during(tabId, 'navigating', async () => {
        await waitForTabComplete(tabId);
        await waitForContentScript(tabId);
      });
      return tabId;
    },
    async currentUrl(tabId) {
      return (await chrome.tabs.get(tabId)).url ?? null;
    },
    navigate(tabId, url) {
      return during(tabId, 'navigating', async () => {
        const done = waitForTabComplete(tabId);
        await chrome.tabs.update(tabId, { url });
        await done;
        await waitForContentScript(tabId);
      });
    },
    execute(tabId, request: StepRequest): Promise<StepOutcome> {
      return during(tabId, 'executing', async () => {
        try {
          return await withTimeout(sendRequest('executeStep', request, { tabId }), STEP_TIMEOUT_MS, {
            status: 'failed',
            reason: 'Step timed out',
          } as StepOutcome);
        } catch (error) {
          return { status: 'failed', reason: error instanceof Error ? error.message.slice(0, 300) : 'Messaging failed' };
        }
      });
    },
    scan(tabId, request): Promise<ScanResponse> {
      return during(tabId, 'executing', async () => {
        try {
          return await withTimeout(sendRequest('scanPage', request, { tabId }), STEP_TIMEOUT_MS, {
            status: 'failed',
            reason: 'Scan step timed out',
          } as ScanResponse);
        } catch (error) {
          return { status: 'failed', reason: error instanceof Error ? error.message.slice(0, 300) : 'Messaging failed' };
        }
      });
    },
    async abort(tabId) {
      await sendRequest('abortStep', {}, { tabId });
    },
  };
}
