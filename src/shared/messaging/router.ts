import {
  createErrorResponse,
  createSuccessResponse,
  isProtocolMessage,
  parseRequest,
  requestDefinitions,
  type RequestPayload,
  type RequestType,
  type ResponseEnvelope,
  type ResponsePayload,
} from './protocol';
import { toErrorMessage } from '../utils/errors';

export type MessageSender = Pick<chrome.runtime.MessageSender, 'id' | 'tab' | 'url'>;

export type RequestHandler<T extends RequestType> = (
  payload: RequestPayload<T>,
  sender: MessageSender,
) => ResponsePayload<T> | Promise<ResponsePayload<T>>;

export type RequestHandlers = { [K in RequestType]?: RequestHandler<K> };

export interface RouterOptions {
  extensionId: string;
  /** Requests that only extension pages (side panel) may send; content scripts are refused. */
  extensionPagesOnly?: ReadonlySet<RequestType>;
}

export function isExtensionPageSender(sender: MessageSender, extensionId: string): boolean {
  return sender.tab === undefined && typeof sender.url === 'string' && sender.url.startsWith(`chrome-extension://${extensionId}/`);
}

export async function handleRequest(
  raw: unknown,
  sender: MessageSender,
  handlers: RequestHandlers,
  options: RouterOptions,
): Promise<ResponseEnvelope | null> {
  if (!isProtocolMessage(raw)) return null;

  const parsed = parseRequest(raw);
  if (!parsed.success) {
    const { id, type } = raw as { id?: unknown; type?: unknown };
    if (typeof id !== 'string' || typeof type !== 'string' || !(type in requestDefinitions)) return null;
    return createErrorResponse(id, type as RequestType, 'INVALID_REQUEST', parsed.error);
  }

  const request = parsed.data;
  if (sender.id !== options.extensionId) {
    return createErrorResponse(request.id, request.type, 'UNAUTHORIZED_SENDER', 'Sender is not this extension');
  }

  if (options.extensionPagesOnly?.has(request.type) && !isExtensionPageSender(sender, options.extensionId)) {
    return createErrorResponse(request.id, request.type, 'UNAUTHORIZED_SENDER', 'Only extension pages may send this request');
  }

  const handler = handlers[request.type] as RequestHandler<RequestType> | undefined;
  if (!handler) return null;

  try {
    const result = await handler(request.payload, sender);
    const validated = requestDefinitions[request.type].response.safeParse(result);
    if (!validated.success) {
      return createErrorResponse(request.id, request.type, 'INVALID_RESPONSE', 'Handler returned an invalid payload');
    }
    return createSuccessResponse(request, validated.data as ResponsePayload<RequestType>);
  } catch (error) {
    return createErrorResponse(request.id, request.type, 'HANDLER_FAILED', toErrorMessage(error));
  }
}

export function createRequestListener(handlers: RequestHandlers, options: RouterOptions) {
  return (raw: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response: unknown) => void): boolean => {
    if (!isProtocolMessage(raw) || (raw as { kind?: unknown }).kind !== 'request') return false;
    const type = (raw as { type?: unknown }).type;
    if (typeof type !== 'string' || !(type in handlers)) return false;

    void handleRequest(raw, sender, handlers, options).then((response) => {
      if (response) sendResponse(response);
    });
    return true;
  };
}
