import { z } from 'zod';
import type { KeyValueStorage } from '@/shared/utils/storage';

export const ENGINE_STATES = [
  'IDLE',
  'SCANNING',
  'READY',
  'RUNNING',
  'PAUSED',
  'COOLDOWN',
  'RATE_LIMITED',
  'COMPLETED',
  'ERROR',
] as const;
export type EngineState = (typeof ENGINE_STATES)[number];

export const TRANSITIONS: Readonly<Record<EngineState, readonly EngineState[]>> = {
  IDLE: ['SCANNING', 'READY'],
  SCANNING: ['READY', 'ERROR', 'IDLE'],
  READY: ['RUNNING', 'SCANNING', 'IDLE'],
  RUNNING: ['PAUSED', 'COOLDOWN', 'RATE_LIMITED', 'COMPLETED', 'ERROR', 'IDLE'],
  PAUSED: ['RUNNING', 'IDLE', 'ERROR'],
  COOLDOWN: ['RUNNING', 'PAUSED', 'RATE_LIMITED', 'IDLE', 'ERROR'],
  RATE_LIMITED: ['RUNNING', 'PAUSED', 'IDLE', 'ERROR'],
  COMPLETED: ['IDLE', 'READY'],
  ERROR: ['IDLE', 'READY', 'PAUSED'],
};

export const ENGINE_CHECKPOINT_KEY = 'engine.checkpoint';

const CountersSchema = z
  .object({
    total: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  })
  .strict();
export type EngineCounters = z.infer<typeof CountersSchema>;

const CheckpointSchema = z
  .object({
    state: z.enum(ENGINE_STATES),
    jobId: z.string().nullable(),
    currentItemId: z.string().nullable(),
    cooldownEndsAt: z.number().nullable(),
    nextActionAt: z.number().nullable(),
    counters: CountersSchema,
    lastError: z.string().nullable(),
    updatedAt: z.number(),
  })
  .strict();
export type EngineCheckpoint = z.infer<typeof CheckpointSchema>;

export type ItemOutcome = 'cleaned' | 'failed' | 'skipped';

export class InvalidTransitionError extends Error {
  override name = 'InvalidTransitionError';
  constructor(
    readonly from: EngineState,
    readonly to: EngineState,
  ) {
    super(`Invalid engine transition ${from} -> ${to}`);
  }
}

export interface TransitionOptions {
  jobId?: string | null;
  cooldownEndsAt?: number | null;
  nextActionAt?: number | null;
  error?: string | null;
  totalItems?: number;
}

export interface TelemetrySnapshot {
  state: EngineState;
  jobId: string | null;
  completed: number;
  failed: number;
  skipped: number;
  remaining: number;
  nextActionInMs: number | null;
  cooldownEndsAt: number | null;
  hourlyUsed: number;
  hourlyLimit: number;
  autoPaused: boolean;
}

export interface RateUsage {
  hourlyUsed: number;
  hourlyLimit: number;
  autoPaused?: boolean;
}

export type TelemetryListener = (snapshot: EngineCheckpoint) => void;

function emptyCheckpoint(now: number): EngineCheckpoint {
  return {
    state: 'IDLE',
    jobId: null,
    currentItemId: null,
    cooldownEndsAt: null,
    nextActionAt: null,
    counters: { total: 0, completed: 0, failed: 0, skipped: 0 },
    lastError: null,
    updatedAt: now,
  };
}

export function canTransition(from: EngineState, to: EngineState): boolean {
  return TRANSITIONS[from].includes(to);
}

export class EngineStateMachine {
  private checkpoint: EngineCheckpoint;
  private readonly listeners = new Set<TelemetryListener>();
  private readonly now: () => number;

  constructor(
    private readonly storage: KeyValueStorage,
    now: () => number = Date.now,
  ) {
    this.now = now;
    this.checkpoint = emptyCheckpoint(now());
  }

  get state(): EngineState {
    return this.checkpoint.state;
  }

  get current(): Readonly<EngineCheckpoint> {
    return structuredClone(this.checkpoint);
  }

  /**
   * Restores the persisted checkpoint after a service worker restart or reload. A job that was RUNNING
   * is restored as PAUSED with its in-flight item kept, so the orchestrator re-verifies that item instead
   * of blindly repeating the action. Expired cooldowns are left for the alarm handler to resume.
   */
  async restore(): Promise<EngineCheckpoint> {
    const parsed = CheckpointSchema.safeParse(await this.storage.get(ENGINE_CHECKPOINT_KEY));
    if (!parsed.success) {
      this.checkpoint = emptyCheckpoint(this.now());
      return this.current;
    }
    this.checkpoint = parsed.data;
    if (this.checkpoint.state === 'RUNNING') {
      this.checkpoint = { ...this.checkpoint, state: 'PAUSED', nextActionAt: null, updatedAt: this.now() };
      await this.persist();
    } else if (this.checkpoint.state === 'SCANNING') {
      this.checkpoint = { ...emptyCheckpoint(this.now()), lastError: 'Scan interrupted' };
      await this.persist();
    }
    this.emit();
    return this.current;
  }

  async transition(to: EngineState, options: TransitionOptions = {}): Promise<EngineCheckpoint> {
    const from = this.checkpoint.state;
    if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);

    const next: EngineCheckpoint = { ...this.checkpoint, state: to, updatedAt: this.now() };
    if (options.jobId !== undefined) next.jobId = options.jobId;
    if (options.totalItems !== undefined) next.counters = { total: options.totalItems, completed: 0, failed: 0, skipped: 0 };
    next.cooldownEndsAt = to === 'COOLDOWN' || to === 'RATE_LIMITED' ? (options.cooldownEndsAt ?? null) : null;
    next.nextActionAt = to === 'RUNNING' ? (options.nextActionAt ?? null) : null;
    next.lastError = to === 'ERROR' ? (options.error ?? 'Unknown error') : null;

    if (to === 'IDLE') Object.assign(next, emptyCheckpoint(next.updatedAt));
    if (to === 'COMPLETED') next.currentItemId = null;

    this.checkpoint = next;
    await this.persist();
    this.emit();
    return this.current;
  }

  /** Persists the in-flight item before any DOM action so a crash can be detected and verified on restore. */
  async beginItem(itemId: string): Promise<void> {
    if (this.checkpoint.state !== 'RUNNING') throw new Error(`Cannot begin an item while ${this.checkpoint.state}`);
    if (this.checkpoint.currentItemId !== null && this.checkpoint.currentItemId !== itemId) {
      throw new Error(`Item ${this.checkpoint.currentItemId} is still in flight`);
    }
    this.checkpoint = { ...this.checkpoint, currentItemId: itemId, updatedAt: this.now() };
    await this.persist();
  }

  /** Counts an outcome once; a duplicate or stale completion (e.g. replayed after restart) is ignored. */
  async completeItem(itemId: string, outcome: ItemOutcome): Promise<boolean> {
    if (this.checkpoint.currentItemId !== itemId) return false;
    const counters = { ...this.checkpoint.counters };
    if (outcome === 'cleaned') counters.completed++;
    else if (outcome === 'failed') counters.failed++;
    else counters.skipped++;
    this.checkpoint = { ...this.checkpoint, currentItemId: null, counters, updatedAt: this.now() };
    await this.persist();
    this.emit();
    return true;
  }

  /** Forgets any job and returns to IDLE regardless of the current state (used by the privacy wipe). */
  async reset(): Promise<void> {
    this.checkpoint = emptyCheckpoint(this.now());
    await this.persist();
    this.emit();
  }

  /** Releases the in-flight item without counting it (it returns to the queue, e.g. after a rate limit). */
  async abandonItem(itemId?: string): Promise<void> {
    if (this.checkpoint.currentItemId === null) return;
    if (itemId !== undefined && this.checkpoint.currentItemId !== itemId) return;
    this.checkpoint = { ...this.checkpoint, currentItemId: null, updatedAt: this.now() };
    await this.persist();
  }

  async scheduleNextAction(at: number): Promise<void> {
    if (this.checkpoint.state !== 'RUNNING') return;
    this.checkpoint = { ...this.checkpoint, nextActionAt: at, updatedAt: this.now() };
    await this.persist();
    this.emit();
  }

  telemetry(usage: RateUsage): TelemetrySnapshot {
    return buildTelemetry(this.checkpoint, usage, this.now());
  }

  subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const snapshot = this.current;
    for (const listener of this.listeners) listener(snapshot);
  }

  private persist(): Promise<void> {
    return this.storage.set(ENGINE_CHECKPOINT_KEY, this.checkpoint);
  }
}

export function buildTelemetry(checkpoint: EngineCheckpoint, usage: RateUsage, now: number): TelemetrySnapshot {
  const { counters } = checkpoint;
  const pendingAt = checkpoint.state === 'RUNNING' ? checkpoint.nextActionAt : checkpoint.cooldownEndsAt;
  return {
    state: checkpoint.state,
    jobId: checkpoint.jobId,
    completed: counters.completed,
    failed: counters.failed,
    skipped: counters.skipped,
    remaining: Math.max(0, counters.total - counters.completed - counters.failed - counters.skipped),
    nextActionInMs: pendingAt === null ? null : Math.max(0, pendingAt - now),
    cooldownEndsAt: checkpoint.cooldownEndsAt,
    hourlyUsed: usage.hourlyUsed,
    hourlyLimit: usage.hourlyLimit,
    autoPaused: usage.autoPaused ?? false,
  };
}
