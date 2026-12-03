import { onUnmounted, ref } from 'vue';
import { onEvent, sendRequest, type EventPayload } from '@/shared/messaging';

export type Telemetry = EventPayload<'telemetry'>;

export function useEngine() {
  const telemetry = ref<Telemetry | null>(null);
  const receivedAt = ref(Date.now());
  const error = ref<string | null>(null);
  const notice = ref<EventPayload<'notice'>['kind'] | null>(null);

  const apply = (next: Telemetry): void => {
    telemetry.value = next;
    receivedAt.value = Date.now();
  };

  async function refresh(): Promise<void> {
    try {
      apply(await sendRequest('getTelemetry', {}));
      error.value = null;
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    }
  }

  const stop = onEvent((event) => {
    if (event.type === 'telemetry') apply(event.payload);
    if (event.type === 'notice') notice.value = event.payload.kind;
  });
  onUnmounted(stop);
  void refresh();

  return {
    telemetry,
    receivedAt,
    error,
    notice,
    refresh,
    start: (jobId: string) => {
      notice.value = null;
      return sendRequest('startJob', { jobId });
    },
    pause: () => sendRequest('pauseJob', {}),
    emergencyStop: () => sendRequest('emergencyStop', {}),
  };
}
