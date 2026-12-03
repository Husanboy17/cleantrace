import { broadcastEvent, createRequestListener, type EventPayload } from '@/shared/messaging';
import { SelectorRegistry } from '@/shared/selectors';
import { chromeLocalStorage } from '@/shared/utils/storage';
import { chromeAlarmScheduler } from '@/shared/utils/alarms';
import { BACKOFF_ALARM_NAME, RateLimiter } from '@/core/safety/rateLimiter';
import { EngineStateMachine } from '@/core/engine/stateMachine';

const version = chrome.runtime.getManifest().version;
const connectedTabs = new Map<number, string>();

const selectors = new SelectorRegistry({ storage: chromeLocalStorage, endpoint: null });
const rateLimiter = new RateLimiter({ storage: chromeLocalStorage, alarms: chromeAlarmScheduler });
const engine = new EngineStateMachine(chromeLocalStorage);

function telemetry(): EventPayload<'telemetry'> {
  return engine.telemetry(rateLimiter.snapshot());
}

const ready = (async () => {
  await Promise.all([selectors.loadCached(), rateLimiter.load()]);
  await engine.restore();
  engine.subscribe(() => void broadcastEvent('telemetry', telemetry(), [...connectedTabs.keys()]));
})();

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
  if (alarm.name !== BACKOFF_ALARM_NAME) return;
  void (async () => {
    await ready;
    const ended = await rateLimiter.handleCooldownAlarm();
    if (ended && engine.state === 'RATE_LIMITED') await engine.transition('RUNNING');
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (connectedTabs.delete(tabId)) void broadcastEvent('tabDisconnected', { tabId });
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
      contentReady: ({ url }, sender) => {
        const tabId = sender.tab?.id;
        if (tabId !== undefined) {
          connectedTabs.set(tabId, url);
          void broadcastEvent('tabConnected', { tabId, url });
        }
        return { acknowledged: true };
      },
    },
    { extensionId: chrome.runtime.id },
  ),
);
