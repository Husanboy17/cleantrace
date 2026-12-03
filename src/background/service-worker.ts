import { broadcastEvent, createRequestListener } from '@/shared/messaging';

const version = chrome.runtime.getManifest().version;
const connectedTabs = new Map<number, string>();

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

chrome.tabs.onRemoved.addListener((tabId) => {
  if (connectedTabs.delete(tabId)) void broadcastEvent('tabDisconnected', { tabId });
});

chrome.runtime.onMessage.addListener(
  createRequestListener(
    {
      ping: () => ({ pong: true, at: Date.now() }),
      getStatus: () => ({ version, connectedTabIds: [...connectedTabs.keys()] }),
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
