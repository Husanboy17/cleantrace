import { createRequestListener, onEvent, sendRequest } from '@/shared/messaging';
import { LOCALE_STORAGE_KEY, isUiLocale, loadLocale, translate, type UiLocale } from '@/shared/i18n';
import { chromeLocalStorage } from '@/shared/utils/storage';
import { mountShadowRoot } from './mount';
import { StepExecutor } from './executor';
import { StatusPill } from './ui/StatusPill';

const mount = mountShadowRoot();
const executor = new StepExecutor();
let locale: UiLocale = 'uz';

const pill = new StatusPill(mount.container, {
  translate: (key, params) => translate(locale, key, params),
  onPause: () => void sendRequest('pauseJob', {}).catch(() => undefined),
  onResume: (jobId) => void sendRequest('startJob', { jobId }).catch(() => undefined),
  onStop: () => void sendRequest('emergencyStop', {}).catch(() => undefined),
});

void loadLocale(chromeLocalStorage).then((value) => {
  locale = value;
});
chrome.storage.onChanged.addListener((changes, area) => {
  const next = changes[LOCALE_STORAGE_KEY]?.newValue;
  if (area === 'local' && isUiLocale(next)) locale = next;
});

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
      scanPage: (request) => executor.scan(request),
      abortStep: () => {
        executor.abort();
        return { aborted: true };
      },
    },
    { extensionId: chrome.runtime.id },
  ),
);

onEvent((event) => {
  if (event.type === 'telemetry') pill.update(event.payload);
});

sendRequest('contentReady', { url: location.href }).catch(() => {
  // The service worker may be restarting; the next navigation re-announces this tab.
});
sendRequest('getTelemetry', {})
  .then((telemetry) => pill.update(telemetry))
  .catch(() => undefined);
