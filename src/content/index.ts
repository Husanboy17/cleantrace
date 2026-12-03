import { onEvent, sendRequest } from '@/shared/messaging';
import { mountShadowRoot } from './mount';

mountShadowRoot();

onEvent(() => {
  // Event handling (status pill, job control) is added in later phases.
});

sendRequest('contentReady', { url: location.href }).catch(() => {
  // The service worker may be restarting; the next navigation re-announces this tab.
});
