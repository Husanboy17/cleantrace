import { z } from 'zod';
import { SelectorConfigSchema } from '../selectors/schema';

// MV3 CSP forbids eval; jitless stops zod from probing `new Function`, which would log a CSP violation.
z.config({ jitless: true });

export const CHANNEL = 'cleantrace/v1';

const MessageIdSchema = z.string().min(1).max(64);
const TabIdSchema = z.number().int().nonnegative();
const InstagramUrlSchema = z
  .url()
  .max(2048)
  .refine((value) => new URL(value).origin === 'https://www.instagram.com', {
    message: 'URL must be on https://www.instagram.com',
  });

const EngineStateSchema = z.enum([
  'IDLE',
  'SCANNING',
  'READY',
  'RUNNING',
  'PAUSED',
  'COOLDOWN',
  'RATE_LIMITED',
  'COMPLETED',
  'ERROR',
]);
const Count = z.number().int().nonnegative();

export const TelemetrySchema = z
  .object({
    state: EngineStateSchema,
    jobId: z.string().nullable(),
    completed: Count,
    failed: Count,
    skipped: Count,
    remaining: Count,
    nextActionInMs: Count.nullable(),
    cooldownEndsAt: z.number().nullable(),
    hourlyUsed: Count,
    hourlyLimit: Count,
    autoPaused: z.boolean(),
  })
  .strict();

const UsernameSchema = z.string().regex(/^[a-z0-9._]{1,30}$/);
const PostPathSchema = z.string().regex(/^\/(?:p|reel|tv)\/[A-Za-z0-9_-]{1,64}\/$/);

export const DiagnosticsSchema = z
  .object({
    step: z.enum(['profile', 'post', 'activityComments', 'likeTile']),
    path: z.string().max(300),
    probes: z.record(z.string().max(40), Count),
    labels: z.array(z.string().max(80)).max(60),
    notes: z.array(z.string().max(200)).max(20),
  })
  .strict();
export type Diagnostics = z.infer<typeof DiagnosticsSchema>;

export const ScanRequestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('profile'), targetUsername: UsernameSchema, maxPosts: z.number().int().min(1).max(100) }).strict(),
  z.object({ kind: z.literal('post'), ownUsername: UsernameSchema.nullable(), wantLike: z.boolean(), wantComments: z.boolean() }).strict(),
  z.object({ kind: z.literal('activityComments'), targets: z.array(UsernameSchema).min(1).max(20), maxItems: z.number().int().min(1).max(500) }).strict(),
  z.object({ kind: z.literal('likeTile'), index: z.number().int().min(0).max(999) }).strict(),
]);
export type ScanRequest = z.infer<typeof ScanRequestSchema>;

const RateLimitSignalSchema = z.enum(['http_429', 'try_again_later', 'action_blocked']);

export const ScanResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('profile'), posts: z.array(PostPathSchema).max(100), diagnostics: DiagnosticsSchema }).strict(),
  z
    .object({
      status: z.literal('post'),
      liked: z.boolean().nullable(),
      owner: UsernameSchema.nullable(),
      comments: z.array(z.object({ text: z.string().max(500) }).strict()).max(50),
      diagnostics: DiagnosticsSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('activityComments'),
      comments: z.array(z.object({ target: UsernameSchema, text: z.string().max(500) }).strict()).max(500),
      diagnostics: DiagnosticsSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('likeTile'),
      opened: z.boolean(),
      tiles: Count,
      postPath: PostPathSchema.nullable(),
      owner: UsernameSchema.nullable(),
      liked: z.boolean().nullable(),
      returned: z.boolean(),
      diagnostics: DiagnosticsSchema,
    })
    .strict(),
  z.object({ status: z.literal('unavailable'), reason: z.enum(['private', 'not_found']), diagnostics: DiagnosticsSchema }).strict(),
  z.object({ status: z.literal('rate_limited'), signal: RateLimitSignalSchema }).strict(),
  z.object({ status: z.literal('failed'), reason: z.string().max(300) }).strict(),
  z.object({ status: z.literal('aborted') }).strict(),
]);
export type ScanResponse = z.infer<typeof ScanResponseSchema>;

export const ScanAreaSchema = z.enum(['comment', 'like']);
export type ScanArea = z.infer<typeof ScanAreaSchema>;

export const ScanProgressSchema = z
  .object({
    jobId: z.string().min(1).max(128),
    phase: z.enum(['profile', 'posts', 'activity', 'done', 'stopped', 'error']),
    visited: Count,
    total: Count,
    found: z.object({ comment: Count, like: Count }).strict(),
    error: z.string().max(300).nullable(),
  })
  .strict();
export type ScanProgress = z.infer<typeof ScanProgressSchema>;

export const STRATEGY_IDS = ['comments', 'dm', 'likes', 'repost'] as const;
export const StrategyIdSchema = z.enum(STRATEGY_IDS);

export const StepTargetSchema = z
  .object({
    itemId: z.string().min(1).max(128),
    category: z.enum(['comment', 'like', 'dm_share', 'saved', 'repost']),
    targetUsername: z.string().regex(/^[a-z0-9._]{1,30}$/),
    sourceUrl: InstagramUrlSchema.nullable(),
    threadTitle: z.string().max(200).nullable(),
    timestamp: z.number().int().nullable(),
    previewText: z.string().max(500),
    authorUsername: UsernameSchema.nullable().optional(),
  })
  .strict();

export const StepOutcomeSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('cleaned'), count: Count.optional() }).strict(),
  z.object({ status: z.literal('already_gone') }).strict(),
  z.object({ status: z.literal('not_found'), reason: z.string().max(300) }).strict(),
  z.object({ status: z.literal('failed'), reason: z.string().max(300) }).strict(),
  z.object({ status: z.literal('rate_limited'), signal: RateLimitSignalSchema }).strict(),
  z.object({ status: z.literal('needs_navigation'), url: InstagramUrlSchema }).strict(),
  z.object({ status: z.literal('aborted') }).strict(),
]);

export type StrategyId = z.infer<typeof StrategyIdSchema>;
export type StepTarget = z.infer<typeof StepTargetSchema>;
export type StepOutcome = z.infer<typeof StepOutcomeSchema>;

const JobControlResponse = z.object({ state: EngineStateSchema }).strict();

export const SettingsViewSchema = z
  .object({
    preset: z.enum(['ultraSafe', 'safe', 'balanced']),
    hourlyLimit: z.number().int().positive(),
    dailyLimit: z.number().int().positive(),
    riskAcknowledged: z.boolean(),
    selectorVersion: z.number().int().positive(),
    selectorSource: z.enum(['bundled', 'cache', 'remote']),
    selectorEndpointConfigured: z.boolean(),
  })
  .strict();
export type SettingsView = z.infer<typeof SettingsViewSchema>;

export const requestDefinitions = {
  ping: {
    request: z.object({}).strict(),
    response: z.object({ pong: z.literal(true), at: z.number().int() }).strict(),
  },
  getStatus: {
    request: z.object({}).strict(),
    response: z
      .object({
        version: z.string().min(1),
        connectedTabIds: z.array(TabIdSchema),
      })
      .strict(),
  },
  getTelemetry: {
    request: z.object({}).strict(),
    response: TelemetrySchema,
  },
  executeStep: {
    request: z.object({ strategy: StrategyIdSchema, mode: z.enum(['archive', 'live']), target: StepTargetSchema }).strict(),
    response: StepOutcomeSchema,
  },
  getSelectorConfig: {
    request: z.object({}).strict(),
    response: SelectorConfigSchema,
  },
  abortStep: {
    request: z.object({}).strict(),
    response: z.object({ aborted: z.literal(true) }).strict(),
  },
  startJob: {
    request: z.object({ jobId: z.string().min(1).max(128) }).strict(),
    response: JobControlResponse,
  },
  pauseJob: {
    request: z.object({}).strict(),
    response: JobControlResponse,
  },
  emergencyStop: {
    request: z.object({}).strict(),
    response: JobControlResponse,
  },
  getSettings: {
    request: z.object({}).strict(),
    response: SettingsViewSchema,
  },
  updateSettings: {
    request: z
      .object({
        preset: z.enum(['ultraSafe', 'safe', 'balanced']),
        hourlyLimit: z.number().int().positive().max(1000),
        dailyLimit: z.number().int().positive().max(5000),
        acknowledgeRisk: z.boolean(),
      })
      .strict(),
    response: SettingsViewSchema,
  },
  refreshSelectors: {
    request: z.object({}).strict(),
    response: z.object({ ok: z.boolean(), version: z.number().int().positive(), reason: z.string().max(1000).nullable() }).strict(),
  },
  wipeAllData: {
    request: z.object({}).strict(),
    response: z.object({ wiped: z.literal(true) }).strict(),
  },
  scanPage: {
    request: ScanRequestSchema,
    response: ScanResponseSchema,
  },
  startLiveScan: {
    request: z
      .object({
        jobId: z.string().min(1).max(128),
        ownUsername: UsernameSchema.nullable(),
        areas: z.array(ScanAreaSchema).min(1).max(2),
        maxPosts: z.number().int().min(1).max(100),
        maxItems: z.number().int().min(1).max(500),
        maxLikes: z.number().int().min(1).max(500),
        pace: z.enum(['fast', 'safe']),
        method: z.enum(['activity', 'profile']),
      })
      .strict(),
    response: z.object({ started: z.boolean() }).strict(),
  },
  stopLiveScan: {
    request: z.object({}).strict(),
    response: z.object({ stopped: z.boolean() }).strict(),
  },
  getScanProgress: {
    request: z.object({}).strict(),
    response: z.object({ progress: ScanProgressSchema.nullable() }).strict(),
  },
  contentReady: {
    request: z.object({ url: InstagramUrlSchema }).strict(),
    response: z.object({ acknowledged: z.literal(true) }).strict(),
  },
} as const;

export const eventDefinitions = {
  lifecycle: z
    .object({ phase: z.enum(['installed', 'updated', 'started']), version: z.string().min(1) })
    .strict(),
  tabConnected: z.object({ tabId: TabIdSchema, url: InstagramUrlSchema }).strict(),
  tabDisconnected: z.object({ tabId: TabIdSchema }).strict(),
  telemetry: TelemetrySchema,
  notice: z.object({ kind: z.enum(['tab_closed', 'navigated_away']), jobId: z.string().nullable() }).strict(),
  scanProgress: ScanProgressSchema,
} as const;

export type RequestType = keyof typeof requestDefinitions;
export type EventType = keyof typeof eventDefinitions;

export type RequestPayload<T extends RequestType> = z.infer<(typeof requestDefinitions)[T]['request']>;
export type ResponsePayload<T extends RequestType> = z.infer<(typeof requestDefinitions)[T]['response']>;
export type EventPayload<T extends EventType> = z.infer<(typeof eventDefinitions)[T]>;

export interface RequestEnvelope<T extends RequestType = RequestType> {
  channel: typeof CHANNEL;
  kind: 'request';
  id: string;
  type: T;
  payload: RequestPayload<T>;
}

export const ErrorCodeSchema = z.enum([
  'INVALID_REQUEST',
  'INVALID_RESPONSE',
  'UNAUTHORIZED_SENDER',
  'UNKNOWN_TYPE',
  'HANDLER_FAILED',
  'TRANSPORT_FAILED',
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export type ResponseEnvelope<T extends RequestType = RequestType> =
  | { channel: typeof CHANNEL; kind: 'response'; id: string; type: T; ok: true; payload: ResponsePayload<T> }
  | { channel: typeof CHANNEL; kind: 'response'; id: string; type: T; ok: false; error: { code: ErrorCode; message: string } };

export interface EventEnvelope<T extends EventType = EventType> {
  channel: typeof CHANNEL;
  kind: 'event';
  type: T;
  timestamp: number;
  payload: EventPayload<T>;
}

export type AnyEventEnvelope = { [K in EventType]: EventEnvelope<K> }[EventType];

const requestTypes = Object.keys(requestDefinitions) as [RequestType, ...RequestType[]];
const eventTypes = Object.keys(eventDefinitions) as [EventType, ...EventType[]];

const BaseRequestSchema = z
  .object({
    channel: z.literal(CHANNEL),
    kind: z.literal('request'),
    id: MessageIdSchema,
    type: z.enum(requestTypes),
    payload: z.unknown(),
  })
  .strict();

const BaseResponseSchema = z.discriminatedUnion('ok', [
  z
    .object({
      channel: z.literal(CHANNEL),
      kind: z.literal('response'),
      id: MessageIdSchema,
      type: z.enum(requestTypes),
      ok: z.literal(true),
      payload: z.unknown(),
    })
    .strict(),
  z
    .object({
      channel: z.literal(CHANNEL),
      kind: z.literal('response'),
      id: MessageIdSchema,
      type: z.enum(requestTypes),
      ok: z.literal(false),
      error: z.object({ code: ErrorCodeSchema, message: z.string().max(1000) }).strict(),
    })
    .strict(),
]);

const BaseEventSchema = z
  .object({
    channel: z.literal(CHANNEL),
    kind: z.literal('event'),
    type: z.enum(eventTypes),
    timestamp: z.number().int().nonnegative(),
    payload: z.unknown(),
  })
  .strict();

export type ParseResult<T> = { success: true; data: T } | { success: false; error: string };

function fail(error: z.ZodError | string): { success: false; error: string } {
  return { success: false, error: typeof error === 'string' ? error : z.prettifyError(error) };
}

export function isProtocolMessage(raw: unknown): boolean {
  return typeof raw === 'object' && raw !== null && (raw as { channel?: unknown }).channel === CHANNEL;
}

export function parseRequest(raw: unknown): ParseResult<RequestEnvelope> {
  const base = BaseRequestSchema.safeParse(raw);
  if (!base.success) return fail(base.error);
  const payload = requestDefinitions[base.data.type].request.safeParse(base.data.payload);
  if (!payload.success) return fail(payload.error);
  return { success: true, data: { ...base.data, payload: payload.data } as RequestEnvelope };
}

export function parseResponse<T extends RequestType>(expectedType: T, expectedId: string, raw: unknown): ParseResult<ResponseEnvelope<T>> {
  const base = BaseResponseSchema.safeParse(raw);
  if (!base.success) return fail(base.error);
  if (base.data.type !== expectedType) return fail(`Response type mismatch: expected ${expectedType}`);
  if (base.data.id !== expectedId) return fail('Response id mismatch');
  if (!base.data.ok) return { success: true, data: base.data as ResponseEnvelope<T> };
  const payload = requestDefinitions[expectedType].response.safeParse(base.data.payload);
  if (!payload.success) return fail(payload.error);
  return { success: true, data: { ...base.data, payload: payload.data } as ResponseEnvelope<T> };
}

export function parseEvent(raw: unknown): ParseResult<AnyEventEnvelope> {
  const base = BaseEventSchema.safeParse(raw);
  if (!base.success) return fail(base.error);
  const payload = eventDefinitions[base.data.type].safeParse(base.data.payload);
  if (!payload.success) return fail(payload.error);
  return { success: true, data: { ...base.data, payload: payload.data } as AnyEventEnvelope };
}

export function createRequest<T extends RequestType>(type: T, payload: RequestPayload<T>, id: string): RequestEnvelope<T> {
  return { channel: CHANNEL, kind: 'request', id, type, payload };
}

export function createSuccessResponse<T extends RequestType>(request: RequestEnvelope<T>, payload: ResponsePayload<T>): ResponseEnvelope<T> {
  return { channel: CHANNEL, kind: 'response', id: request.id, type: request.type, ok: true, payload };
}

export function createErrorResponse<T extends RequestType>(
  id: string,
  type: T,
  code: ErrorCode,
  message: string,
): ResponseEnvelope<T> {
  return { channel: CHANNEL, kind: 'response', id, type, ok: false, error: { code, message: message.slice(0, 1000) } };
}

export function createEvent<T extends EventType>(type: T, payload: EventPayload<T>, timestamp = Date.now()): EventEnvelope<T> {
  return { channel: CHANNEL, kind: 'event', type, timestamp, payload };
}
