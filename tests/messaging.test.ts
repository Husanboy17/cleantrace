import { describe, expect, it } from 'vitest';
import {
  CHANNEL,
  createEvent,
  createRequest,
  handleRequest,
  parseEvent,
  parseRequest,
  parseResponse,
  type RequestHandlers,
} from '@/shared/messaging';
import { mountShadowRoot, HOST_ELEMENT_TAG } from '@/content/mount';

const EXTENSION_ID = 'test-extension-id';
const sender = { id: EXTENSION_ID };

describe('request parsing', () => {
  it('accepts a well-formed request', () => {
    const request = createRequest('contentReady', { url: 'https://www.instagram.com/direct/inbox/' }, 'req-1');
    const parsed = parseRequest(request);
    expect(parsed.success).toBe(true);
  });

  it.each([
    ['null', null],
    ['string', 'ping'],
    ['wrong channel', { channel: 'other', kind: 'request', id: '1', type: 'ping', payload: {} }],
    ['unknown type', { channel: CHANNEL, kind: 'request', id: '1', type: 'deleteEverything', payload: {} }],
    ['missing id', { channel: CHANNEL, kind: 'request', type: 'ping', payload: {} }],
    ['empty id', { channel: CHANNEL, kind: 'request', id: '', type: 'ping', payload: {} }],
    ['extra envelope key', { channel: CHANNEL, kind: 'request', id: '1', type: 'ping', payload: {}, extra: true }],
    ['extra payload key', { channel: CHANNEL, kind: 'request', id: '1', type: 'ping', payload: { x: 1 } }],
    ['non-instagram url', { channel: CHANNEL, kind: 'request', id: '1', type: 'contentReady', payload: { url: 'https://evil.example/' } }],
    ['lookalike origin', { channel: CHANNEL, kind: 'request', id: '1', type: 'contentReady', payload: { url: 'https://www.instagram.com.evil.example/' } }],
    ['not a url', { channel: CHANNEL, kind: 'request', id: '1', type: 'contentReady', payload: { url: 'javascript:alert(1)' } }],
  ])('rejects malformed request: %s', (_label, raw) => {
    expect(parseRequest(raw).success).toBe(false);
  });
});

describe('response parsing', () => {
  it('validates payload against the request type', () => {
    const good = { channel: CHANNEL, kind: 'response', id: 'r1', type: 'ping', ok: true, payload: { pong: true, at: 1 } };
    expect(parseResponse('ping', 'r1', good).success).toBe(true);

    const badPayload = { ...good, payload: { pong: 'yes' } };
    expect(parseResponse('ping', 'r1', badPayload).success).toBe(false);
  });

  it('rejects mismatched id or type', () => {
    const response = { channel: CHANNEL, kind: 'response', id: 'r1', type: 'ping', ok: true, payload: { pong: true, at: 1 } };
    expect(parseResponse('ping', 'other', response).success).toBe(false);
    expect(parseResponse('getStatus', 'r1', response).success).toBe(false);
  });

  it('accepts structured error responses', () => {
    const response = {
      channel: CHANNEL,
      kind: 'response',
      id: 'r1',
      type: 'ping',
      ok: false,
      error: { code: 'HANDLER_FAILED', message: 'boom' },
    };
    const parsed = parseResponse('ping', 'r1', response);
    expect(parsed.success && !parsed.data.ok && parsed.data.error.code).toBe('HANDLER_FAILED');
  });
});

describe('event parsing', () => {
  it('accepts valid events and rejects invalid payloads', () => {
    expect(parseEvent(createEvent('tabDisconnected', { tabId: 3 })).success).toBe(true);
    expect(parseEvent({ ...createEvent('tabDisconnected', { tabId: 3 }), payload: { tabId: -1 } }).success).toBe(false);
    expect(parseEvent({ ...createEvent('lifecycle', { phase: 'started', version: '0.1.0' }), payload: { phase: 'hacked', version: '1' } }).success).toBe(false);
  });
});

describe('request router', () => {
  const handlers: RequestHandlers = {
    ping: () => ({ pong: true, at: 42 }),
    getStatus: () => ({ version: '0.1.0', connectedTabIds: [] }),
    contentReady: () => {
      throw new Error('handler exploded');
    },
  };

  it('dispatches valid requests to the handler', async () => {
    const response = await handleRequest(createRequest('ping', {}, 'a'), sender, handlers, { extensionId: EXTENSION_ID });
    expect(response).toMatchObject({ ok: true, id: 'a', payload: { pong: true, at: 42 } });
  });

  it('rejects requests from other senders', async () => {
    const response = await handleRequest(createRequest('ping', {}, 'a'), { id: 'intruder' }, handlers, { extensionId: EXTENSION_ID });
    expect(response).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED_SENDER' } });
  });

  it('returns INVALID_REQUEST for malformed payloads', async () => {
    const raw = { channel: CHANNEL, kind: 'request', id: 'b', type: 'ping', payload: { injected: '<img>' } };
    const response = await handleRequest(raw, sender, handlers, { extensionId: EXTENSION_ID });
    expect(response).toMatchObject({ ok: false, id: 'b', error: { code: 'INVALID_REQUEST' } });
  });

  it('ignores messages outside the protocol channel', async () => {
    expect(await handleRequest({ hello: 'world' }, sender, handlers, { extensionId: EXTENSION_ID })).toBeNull();
  });

  it('wraps handler exceptions as HANDLER_FAILED', async () => {
    const request = createRequest('contentReady', { url: 'https://www.instagram.com/' }, 'c');
    const response = await handleRequest(request, sender, handlers, { extensionId: EXTENSION_ID });
    expect(response).toMatchObject({ ok: false, error: { code: 'HANDLER_FAILED', message: 'handler exploded' } });
  });

  it('restricts privileged requests to extension pages', async () => {
    const options = { extensionId: EXTENSION_ID, extensionPagesOnly: new Set(['getStatus'] as const) };
    const fromContent = { id: EXTENSION_ID, tab: { id: 3 } as chrome.tabs.Tab, url: 'https://www.instagram.com/' };
    const denied = await handleRequest(createRequest('getStatus', {}, 'e'), fromContent, handlers, options);
    expect(denied).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED_SENDER' } });
    const fromPanel = { id: EXTENSION_ID, url: `chrome-extension://${EXTENSION_ID}/src/sidepanel/index.html` };
    expect(await handleRequest(createRequest('getStatus', {}, 'f'), fromPanel, handlers, options)).toMatchObject({ ok: true });
    expect(await handleRequest(createRequest('ping', {}, 'g'), fromContent, handlers, options)).toMatchObject({ ok: true });
    const panelInTab = { ...fromPanel, tab: { id: 4 } as chrome.tabs.Tab };
    expect(await handleRequest(createRequest('getStatus', {}, 'h'), panelInTab, handlers, options)).toMatchObject({ ok: true });
  });

  it('refuses to send handler output that breaks the response schema', async () => {
    const broken = { ping: () => ({ pong: false }) } as unknown as RequestHandlers;
    const response = await handleRequest(createRequest('ping', {}, 'd'), sender, broken, { extensionId: EXTENSION_ID });
    expect(response).toMatchObject({ ok: false, error: { code: 'INVALID_RESPONSE' } });
  });
});

describe('content shadow mount', () => {
  it('mounts a single isolated host element', () => {
    mountShadowRoot(document);
    const mount = mountShadowRoot(document);
    expect(document.querySelectorAll(HOST_ELEMENT_TAG)).toHaveLength(1);
    expect(mount.root.contains(mount.container)).toBe(true);
    expect(mount.host.shadowRoot).toBeNull();
    mount.destroy();
    expect(document.querySelector(HOST_ELEMENT_TAG)).toBeNull();
  });
});
