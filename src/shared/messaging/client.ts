import {
  createEvent,
  createRequest,
  parseEvent,
  parseResponse,
  type AnyEventEnvelope,
  type EventPayload,
  type EventType,
  type RequestPayload,
  type RequestType,
  type ResponsePayload,
} from './protocol';
import { createId } from '../utils/ids';
import { toErrorMessage } from '../utils/errors';

export class MessagingError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MessagingError';
  }
}

export interface RequestTarget {
  tabId?: number;
}

export async function sendRequest<T extends RequestType>(
  type: T,
  payload: RequestPayload<T>,
  target: RequestTarget = {},
): Promise<ResponsePayload<T>> {
  const request = createRequest(type, payload, createId());
  let raw: unknown;
  try {
    raw =
      target.tabId === undefined
        ? await chrome.runtime.sendMessage(request)
        : await chrome.tabs.sendMessage(target.tabId, request);
  } catch (error) {
    throw new MessagingError('TRANSPORT_FAILED', toErrorMessage(error));
  }

  const parsed = parseResponse(type, request.id, raw);
  if (!parsed.success) throw new MessagingError('INVALID_RESPONSE', parsed.error);
  if (!parsed.data.ok) throw new MessagingError(parsed.data.error.code, parsed.data.error.message);
  return parsed.data.payload;
}

export async function broadcastEvent<T extends EventType>(type: T, payload: EventPayload<T>, tabIds: number[] = []): Promise<void> {
  const event = createEvent(type, payload);
  const deliveries = [chrome.runtime.sendMessage(event), ...tabIds.map((tabId) => chrome.tabs.sendMessage(tabId, event))];
  // A missing receiver (e.g. closed side panel) rejects the promise; that is expected for broadcasts.
  await Promise.allSettled(deliveries);
}

export function onEvent(handler: (event: AnyEventEnvelope) => void, extensionId: string = chrome.runtime.id): () => void {
  const listener = (raw: unknown, sender: chrome.runtime.MessageSender): false => {
    if (sender.id !== extensionId) return false;
    const parsed = parseEvent(raw);
    if (parsed.success) handler(parsed.data);
    return false;
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
