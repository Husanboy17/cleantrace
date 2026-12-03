import { broadcastEvent, createRequestListener, type EventPayload, type SettingsView } from '@/shared/messaging';
import { SelectorRegistry } from '@/shared/selectors';
import { chromeLocalStorage } from '@/shared/utils/storage';
import { chromeAlarmScheduler } from '@/shared/utils/alarms';
import { BACKOFF_ALARM_NAME, RateLimiter } from '@/core/safety/rateLimiter';
import { EngineStateMachine } from '@/core/engine/stateMachine';
import { TraceStore } from '@/storage/db';
import { Orchestrator, RESUME_ALARM_NAME, isInstagramUrl } from './orchestrator';
import { createChromeTabDriver } from './tabDriver';

const version = chrome.runtime.getManifest().version;
const connectedTabs = new Map<number, string>();

const selectors = new SelectorRegistry({ storage: chromeLocalStorage, endpoint: null });
const rateLimiter = new RateLimiter({ storage: chromeLocalStorage, alarms: chromeAlarmScheduler });
const engine = new EngineStateMachine(chromeLocalStorage);

function telemetry(): EventPayload<'telemetry'> {
  return engine.telemetry(rateLimiter.snapshot());
}

function settingsView(): SettingsView {
  const settings = rateLimiter.settings;
  return {
    preset: settings.preset,
    hourlyLimit: settings.hourlyLimit,
    dailyLimit: settings.dailyLimit,
    riskAcknowledged: settings.riskAcknowledged,
    selectorVersion: selectors.current.version,
    selectorSource: selectors.currentSource,
    selectorEndpointConfigured: selectors.isEndpointConfigured,
  };
}

let storePromise: Promise<TraceStore> | null = null;

const ready = (async () => {
  await Promise.all([selectors.loadCached(), rateLimiter.load()]);
  await engine.restore();
  engine.subscribe(() => void broadcastEvent('telemetry', telemetry(), [...connectedTabs.keys()]));
  storePromise = TraceStore.open();
  const store = await storePromise;
  return new Orchestrator({
    store,
    limiter: rateLimiter,
    machine: engine,
    tabs: createChromeTabDriver(),
    alarms: chromeAlarmScheduler,
    onNotice: (kind, jobId) => void broadcastEvent('notice', { kind, jobId }),
  });
})();

function runInBackground(task: Promise<void>): void {
  task.catch((error: unknown) => console.error('[CleanTrace] job run failed', error));
}

async function enableActionSidePanel(): Promise<void> {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

chrome.runtime.onInstalled.addListener((details) => {
  void enableActionSidePanel();
  const phase = details.reason === 'install' ? 'installed' : 'updated';
  void broadcastEvent('lifecycle', { phase, version });
});

chrome.runtime.onStartup.addListener(() => {
  void enableActionSidePanel();
  void broadcastEvent('lifecycle', { phase: 'started', version });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== BACKOFF_ALARM_NAME && alarm.name !== RESUME_ALARM_NAME) return;
  void (async () => {
    const orchestrator = await ready;
    if (alarm.name === BACKOFF_ALARM_NAME && !(await rateLimiter.handleCooldownAlarm())) return;
    runInBackground(orchestrator.resume());
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (connectedTabs.delete(tabId)) void broadcastEvent('tabDisconnected', { tabId });
  void ready.then((orchestrator) => orchestrator.handleTabClosed(tabId));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url === undefined && changeInfo.status !== 'loading') return;
  void ready.then((orchestrator) => orchestrator.handleTabNavigation(tabId, changeInfo.url ?? tab.url, changeInfo.status === 'loading'));
});

chrome.runtime.onMessage.addListener(
  createRequestListener(
    {
      ping: () => ({ pong: true, at: Date.now() }),
      getStatus: () => ({ version, connectedTabIds: [...connectedTabs.keys()] }),
      getTelemetry: async () => {
        await ready;
        return telemetry();
      },
      getSelectorConfig: () => selectors.current,
      startJob: async ({ jobId }) => {
        const orchestrator = await ready;
        if (rateLimiter.snapshot().autoPaused) await rateLimiter.resumeFromAutoPause();
        runInBackground(orchestrator.start(jobId));
        return { state: engine.state };
      },
      pauseJob: async () => {
        await (await ready).pause();
        return { state: engine.state };
      },
      emergencyStop: async () => {
        await (await ready).emergencyStop();
        return { state: engine.state };
      },
      getSettings: async () => {
        await ready;
        return settingsView();
      },
      updateSettings: async ({ acknowledgeRisk, ...patch }) => {
        await ready;
        await rateLimiter.updateSettings(patch, acknowledgeRisk);
        void broadcastEvent('telemetry', telemetry(), [...connectedTabs.keys()]);
        return settingsView();
      },
      refreshSelectors: async () => {
        await ready;
        const result = await selectors.refresh();
        return { ok: result.ok, version: selectors.current.version, reason: result.ok ? null : result.reason };
      },
      wipeAllData: async () => {
        const orchestrator = await ready;
        await orchestrator.emergencyStop();
        await (await storePromise)?.purgeAllData();
        await chrome.storage.local.clear();
        await chrome.alarms.clearAll();
        await Promise.all([rateLimiter.reset(), engine.reset(), selectors.resetToBundled()]);
        return { wiped: true };
      },
      contentReady: ({ url }, sender) => {
        const tabId = sender.tab?.id;
        if (tabId !== undefined && isInstagramUrl(sender.url)) {
          connectedTabs.set(tabId, url);
          void broadcastEvent('tabConnected', { tabId, url });
        }
        return { acknowledged: true };
      },
    },
    {
      extensionId: chrome.runtime.id,
      extensionPagesOnly: new Set(['updateSettings', 'refreshSelectors', 'wipeAllData', 'getSettings']),
    },
  ),
);
