import { createRequestListener, onEvent, sendRequest } from '@/shared/messaging';
import { mountShadowRoot } from './mount';
import { StepExecutor } from './executor';

mountShadowRoot();

const executor = new StepExecutor();

sendRequest('getSelectorConfig', {})
  .then((config) => executor.setConfig(config))
  .catch(() => {
    // Bundled selectors stay active.
  });

chrome.runtime.onMessage.addListener(
  createRequestListener(
    {
      ping: () => ({ pong: true, at: Date.now() }),
      executeStep: ({ strategy, mode, target }) => executor.execute(strategy, mode, target),
      abortStep: () => {
        executor.abort();
        return { aborted: true };
      },
    },
    { extensionId: chrome.runtime.id },
  ),
);

onEvent(() => {
  // The in-page status pill is added in phase 5.
});

sendRequest('contentReady', { url: location.href }).catch(() => {
  // The service worker may be restarting; the next navigation re-announces this tab.
});
