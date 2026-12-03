import { z } from 'zod';
import type { KeyValueStorage } from '@/shared/utils/storage';
import type { AlarmScheduler } from '@/shared/utils/alarms';

export const RATE_LIMITER_STORAGE_KEY = 'rateLimiter.state';
export const BACKOFF_ALARM_NAME = 'cleantrace.backoff';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const SAFETY_PRESETS = {
  ultraSafe: { minDelayMs: 5000, maxDelayMs: 7000 },
  safe: { minDelayMs: 4000, maxDelayMs: 6000 },
  balanced: { minDelayMs: 3000, maxDelayMs: 5000 },
} as const;
export type SafetyPreset = keyof typeof SAFETY_PRESETS;

export const MICRO_BREAK_EVERY = 15;
export const MICRO_BREAK_MIN_MS = 25_000;
export const MICRO_BREAK_MAX_MS = 45_000;

export const DEFAULT_HOURLY_LIMIT = 45;
export const DEFAULT_DAILY_LIMIT = 150;
export const SAFE_HOURLY_CEILING = 60;
export const SAFE_DAILY_CEILING = 200;
export const ABSOLUTE_HOURLY_MAX = 90;
export const ABSOLUTE_DAILY_MAX = 300;

export const BACKOFF_STEPS_MS = [15 * MINUTE, 30 * MINUTE, 60 * MINUTE] as const;
/** A backoff level is forgotten after this long without a new rate-limit signal. */
export const BACKOFF_DECAY_MS = DAY;

export type RateLimitSignal = 'http_429' | 'try_again_later' | 'action_blocked';

const SettingsSchema = z
  .object({
    preset: z.enum(['ultraSafe', 'safe', 'balanced']),
    hourlyLimit: z.number().int().min(1).max(ABSOLUTE_HOURLY_MAX),
    dailyLimit: z.number().int().min(1).max(ABSOLUTE_DAILY_MAX),
    riskAcknowledged: z.boolean(),
  })
  .strict();
export type RateLimiterSettings = z.infer<typeof SettingsSchema>;

const StateSchema = z
  .object({
    settings: SettingsSchema,
    actionTimestamps: z.array(z.number()),
    actionsSinceBreak: z.number().int().nonnegative(),
    backoffLevel: z.number().int().min(0).max(BACKOFF_STEPS_MS.length + 1),
    lastSignalAt: z.number().nullable(),
    cooldownUntil: z.number().nullable(),
    autoPaused: z.boolean(),
  })
  .strict();
export type RateLimiterState = z.infer<typeof StateSchema>;

export const DEFAULT_SETTINGS: RateLimiterSettings = {
  preset: 'safe',
  hourlyLimit: DEFAULT_HOURLY_LIMIT,
  dailyLimit: DEFAULT_DAILY_LIMIT,
  riskAcknowledged: false,
};

export function initialRateLimiterState(settings: RateLimiterSettings = DEFAULT_SETTINGS): RateLimiterState {
  return {
    settings,
    actionTimestamps: [],
    actionsSinceBreak: 0,
    backoffLevel: 0,
    lastSignalAt: null,
    cooldownUntil: null,
    autoPaused: false,
  };
}

export type PermitDecision =
  | { allowed: true; delayMs: number; microBreak: boolean }
  | { allowed: false; reason: 'auto_paused'; retryAt: null }
  | { allowed: false; reason: 'cooldown' | 'hourly_cap' | 'daily_cap'; retryAt: number };

export interface BackoffResult {
  level: number;
  cooldownUntil: number | null;
  autoPaused: boolean;
}

export interface RateLimiterSnapshot {
  preset: SafetyPreset;
  hourlyUsed: number;
  hourlyLimit: number;
  dailyUsed: number;
  dailyLimit: number;
  backoffLevel: number;
  cooldownUntil: number | null;
  autoPaused: boolean;
}

export interface RateLimiterDeps {
  storage: KeyValueStorage;
  alarms: AlarmScheduler;
  now?: () => number;
  random?: () => number;
}

export class LimitValidationError extends Error {
  override name = 'LimitValidationError';
}

export function randomBetween(min: number, max: number, random: () => number): number {
  return Math.floor(min + random() * (max - min + 1));
}

export class RateLimiter {
  private state: RateLimiterState = initialRateLimiterState();
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(private readonly deps: RateLimiterDeps) {
    this.now = deps.now ?? Date.now;
    this.random = deps.random ?? Math.random;
  }

  async load(): Promise<void> {
    const parsed = StateSchema.safeParse(await this.deps.storage.get(RATE_LIMITER_STORAGE_KEY));
    this.state = parsed.success ? parsed.data : initialRateLimiterState();
    this.prune();
  }

  get settings(): RateLimiterSettings {
    return { ...this.state.settings };
  }

  /**
   * Lowering limits is always allowed. Raising the hourly limit above the safe ceiling (or daily above its
   * ceiling) requires an explicit acknowledgement, and nothing may exceed the absolute maximums.
   */
  async updateSettings(patch: Partial<Omit<RateLimiterSettings, 'riskAcknowledged'>>, acknowledgeRisk = false): Promise<RateLimiterSettings> {
    const next = { ...this.state.settings, ...patch };
    const aboveCeiling = next.hourlyLimit > SAFE_HOURLY_CEILING || next.dailyLimit > SAFE_DAILY_CEILING;
    if (aboveCeiling && !acknowledgeRisk) {
      throw new LimitValidationError(
        `Limits above ${SAFE_HOURLY_CEILING}/hour or ${SAFE_DAILY_CEILING}/day require explicit risk acknowledgement`,
      );
    }
    const parsed = SettingsSchema.safeParse({ ...next, riskAcknowledged: aboveCeiling });
    if (!parsed.success) throw new LimitValidationError(z.prettifyError(parsed.error));
    this.state.settings = parsed.data;
    await this.persist();
    return this.settings;
  }

  requestPermit(): PermitDecision {
    const now = this.now();
    this.prune();
    const { state } = this;

    if (state.autoPaused) return { allowed: false, reason: 'auto_paused', retryAt: null };
    if (state.cooldownUntil !== null && now < state.cooldownUntil) {
      return { allowed: false, reason: 'cooldown', retryAt: state.cooldownUntil };
    }

    const hourly = state.actionTimestamps.filter((t) => t > now - HOUR);
    if (hourly.length >= state.settings.hourlyLimit) {
      const oldest = hourly[hourly.length - state.settings.hourlyLimit] ?? now;
      return { allowed: false, reason: 'hourly_cap', retryAt: oldest + HOUR };
    }
    if (state.actionTimestamps.length >= state.settings.dailyLimit) {
      const oldest = state.actionTimestamps[state.actionTimestamps.length - state.settings.dailyLimit] ?? now;
      return { allowed: false, reason: 'daily_cap', retryAt: oldest + DAY };
    }

    if (state.actionsSinceBreak >= MICRO_BREAK_EVERY) {
      return { allowed: true, delayMs: randomBetween(MICRO_BREAK_MIN_MS, MICRO_BREAK_MAX_MS, this.random), microBreak: true };
    }
    const preset = SAFETY_PRESETS[state.settings.preset];
    return { allowed: true, delayMs: randomBetween(preset.minDelayMs, preset.maxDelayMs, this.random), microBreak: false };
  }

  /** Call once the micro-break delay from a permit has been waited out. */
  async completeMicroBreak(): Promise<void> {
    this.state.actionsSinceBreak = 0;
    await this.persist();
  }

  /** Every attempted action counts toward the caps, whether it succeeded or not. */
  async recordAction(outcome: 'success' | 'failure'): Promise<void> {
    this.state.actionTimestamps.push(this.now());
    if (outcome === 'success') this.state.actionsSinceBreak++;
    this.prune();
    await this.persist();
  }

  async reportRateLimitSignal(_signal: RateLimitSignal): Promise<BackoffResult> {
    const now = this.now();
    this.decayBackoff(now);
    const level = Math.min(this.state.backoffLevel + 1, BACKOFF_STEPS_MS.length + 1);
    this.state.backoffLevel = level;
    this.state.lastSignalAt = now;
    this.state.actionsSinceBreak = 0;

    const step = BACKOFF_STEPS_MS[level - 1];
    if (step === undefined) {
      this.state.autoPaused = true;
      this.state.cooldownUntil = null;
      await this.deps.alarms.clear(BACKOFF_ALARM_NAME);
    } else {
      this.state.cooldownUntil = now + step;
      await this.deps.alarms.schedule(BACKOFF_ALARM_NAME, this.state.cooldownUntil);
    }
    await this.persist();
    return { level, cooldownUntil: this.state.cooldownUntil, autoPaused: this.state.autoPaused };
  }

  /** Called from the backoff alarm; returns true when the cooldown has actually ended. */
  async handleCooldownAlarm(): Promise<boolean> {
    if (this.state.cooldownUntil === null || this.now() < this.state.cooldownUntil) return false;
    this.state.cooldownUntil = null;
    await this.persist();
    return true;
  }

  /** Manual resume after AUTO_PAUSE. The backoff level is kept so a repeat block pauses again immediately. */
  async resumeFromAutoPause(): Promise<void> {
    this.state.autoPaused = false;
    this.state.cooldownUntil = null;
    this.state.backoffLevel = BACKOFF_STEPS_MS.length;
    this.state.lastSignalAt = this.now();
    await this.persist();
  }

  async reset(): Promise<void> {
    this.state = initialRateLimiterState();
    await this.persist();
  }

  snapshot(): RateLimiterSnapshot {
    const now = this.now();
    this.prune();
    return {
      preset: this.state.settings.preset,
      hourlyUsed: this.state.actionTimestamps.filter((t) => t > now - HOUR).length,
      hourlyLimit: this.state.settings.hourlyLimit,
      dailyUsed: this.state.actionTimestamps.length,
      dailyLimit: this.state.settings.dailyLimit,
      backoffLevel: this.state.backoffLevel,
      cooldownUntil: this.state.cooldownUntil,
      autoPaused: this.state.autoPaused,
    };
  }

  private decayBackoff(now: number): void {
    if (this.state.lastSignalAt !== null && now - this.state.lastSignalAt >= BACKOFF_DECAY_MS && !this.state.autoPaused) {
      this.state.backoffLevel = 0;
    }
  }

  private prune(): void {
    const cutoff = this.now() - DAY;
    if (this.state.actionTimestamps.length > 0 && (this.state.actionTimestamps[0] ?? Infinity) <= cutoff) {
      this.state.actionTimestamps = this.state.actionTimestamps.filter((t) => t > cutoff);
    }
    this.decayBackoff(this.now());
  }

  private persist(): Promise<void> {
    return this.deps.storage.set(RATE_LIMITER_STORAGE_KEY, this.state);
  }
}

export interface Sleeper {
  (ms: number): Promise<void>;
}

export const sleep: Sleeper = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits out the jitter (or micro-break) for one action; returns the denial instead of waiting when not allowed. */
export async function waitForPermit(limiter: RateLimiter, sleepFn: Sleeper = sleep): Promise<PermitDecision> {
  const decision = limiter.requestPermit();
  if (!decision.allowed) return decision;
  await sleepFn(decision.delayMs);
  if (decision.microBreak) await limiter.completeMicroBreak();
  return decision;
}
