import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKOFF_ALARM_NAME,
  BACKOFF_DECAY_MS,
  LimitValidationError,
  MICRO_BREAK_EVERY,
  MICRO_BREAK_MAX_MS,
  MICRO_BREAK_MIN_MS,
  RATE_LIMITER_STORAGE_KEY,
  RateLimiter,
  SAFETY_PRESETS,
  waitForPermit,
  type PermitDecision,
} from '@/core/safety/rateLimiter';
import { createMemoryStorage } from '@/shared/utils/storage';
import type { AlarmScheduler } from '@/shared/utils/alarms';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function fakeAlarms(): AlarmScheduler & { scheduled: Map<string, number> } {
  const scheduled = new Map<string, number>();
  return {
    scheduled,
    schedule: vi.fn(async (name: string, when: number) => {
      scheduled.set(name, when);
    }),
    clear: vi.fn(async (name: string) => {
      scheduled.delete(name);
    }),
  };
}

function allowed(decision: PermitDecision): Extract<PermitDecision, { allowed: true }> {
  if (!decision.allowed) throw new Error(`Expected permit, got ${decision.reason}`);
  return decision;
}

let storage: ReturnType<typeof createMemoryStorage>;
let alarms: ReturnType<typeof fakeAlarms>;
let limiter: RateLimiter;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-03T08:00:00Z'));
  storage = createMemoryStorage();
  alarms = fakeAlarms();
  limiter = new RateLimiter({ storage, alarms });
  await limiter.load();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('jittered delays', () => {
  it.each(Object.entries(SAFETY_PRESETS))('stays within the %s preset bounds', async (preset, bounds) => {
    await limiter.updateSettings({ preset: preset as keyof typeof SAFETY_PRESETS });
    const delays = Array.from({ length: 500 }, () => allowed(limiter.requestPermit()).delayMs);
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(bounds.minDelayMs);
    expect(Math.max(...delays)).toBeLessThanOrEqual(bounds.maxDelayMs);
    expect(new Set(delays).size).toBeGreaterThan(50);
  });

  it('hits both ends of the range with extreme random values', () => {
    const low = new RateLimiter({ storage, alarms, random: () => 0 });
    const high = new RateLimiter({ storage, alarms, random: () => 0.999999 });
    expect(allowed(low.requestPermit()).delayMs).toBe(SAFETY_PRESETS.safe.minDelayMs);
    expect(allowed(high.requestPermit()).delayMs).toBe(SAFETY_PRESETS.safe.maxDelayMs);
  });

  it('waitForPermit actually waits the jitter using timers', async () => {
    const fixed = new RateLimiter({ storage, alarms, random: () => 0 });
    let done = false;
    const pending = waitForPermit(fixed).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(SAFETY_PRESETS.safe.minDelayMs - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toBe(true);
  });
});

describe('micro-breaks', () => {
  it(`pauses 25-45s after every ${MICRO_BREAK_EVERY} successful actions`, async () => {
    for (let i = 0; i < MICRO_BREAK_EVERY - 1; i++) {
      expect(allowed(limiter.requestPermit()).microBreak).toBe(false);
      await limiter.recordAction('success');
    }
    await limiter.recordAction('failure');
    expect(allowed(limiter.requestPermit()).microBreak).toBe(false);
    await limiter.recordAction('success');

    const pause = allowed(limiter.requestPermit());
    expect(pause.microBreak).toBe(true);
    expect(pause.delayMs).toBeGreaterThanOrEqual(MICRO_BREAK_MIN_MS);
    expect(pause.delayMs).toBeLessThanOrEqual(MICRO_BREAK_MAX_MS);

    const waiting = waitForPermit(limiter);
    await vi.advanceTimersByTimeAsync(MICRO_BREAK_MAX_MS);
    expect((await waiting).allowed).toBe(true);
    expect(allowed(limiter.requestPermit()).microBreak).toBe(false);
  });
});

describe('hourly and daily caps', () => {
  it('blocks at the default 45/hour cap and reopens on the rolling window', async () => {
    for (let i = 0; i < 45; i++) {
      allowed(limiter.requestPermit());
      await limiter.recordAction('success');
      if (i % MICRO_BREAK_EVERY === MICRO_BREAK_EVERY - 1) await limiter.completeMicroBreak();
      vi.advanceTimersByTime(10_000);
    }
    const blocked = limiter.requestPermit();
    expect(blocked).toMatchObject({ allowed: false, reason: 'hourly_cap' });
    expect(limiter.snapshot()).toMatchObject({ hourlyUsed: 45, hourlyLimit: 45 });

    const retryAt = (blocked as { retryAt: number }).retryAt;
    vi.setSystemTime(retryAt);
    expect(limiter.requestPermit().allowed).toBe(true);
  });

  it('blocks at the daily cap even when the hourly window is clear', async () => {
    await limiter.updateSettings({ hourlyLimit: 60, dailyLimit: 150 });
    for (let i = 0; i < 150; i++) {
      await limiter.recordAction('failure');
      vi.advanceTimersByTime(HOUR / 12);
    }
    expect(limiter.snapshot().dailyUsed).toBe(150);
    expect(limiter.requestPermit()).toMatchObject({ allowed: false, reason: 'daily_cap' });
  });

  it('lets users lower limits but requires acknowledgement above the safe ceiling', async () => {
    await expect(limiter.updateSettings({ hourlyLimit: 20 })).resolves.toMatchObject({ hourlyLimit: 20 });
    await expect(limiter.updateSettings({ hourlyLimit: 61 })).rejects.toBeInstanceOf(LimitValidationError);
    await expect(limiter.updateSettings({ dailyLimit: 250 })).rejects.toBeInstanceOf(LimitValidationError);
    await expect(limiter.updateSettings({ hourlyLimit: 75 }, true)).resolves.toMatchObject({ hourlyLimit: 75, riskAcknowledged: true });
    await expect(limiter.updateSettings({ hourlyLimit: 500 }, true)).rejects.toBeInstanceOf(LimitValidationError);
    await expect(limiter.updateSettings({ hourlyLimit: 0 })).rejects.toBeInstanceOf(LimitValidationError);
  });

  it('persists counters across restarts', async () => {
    for (let i = 0; i < 3; i++) await limiter.recordAction('success');
    const restored = new RateLimiter({ storage, alarms });
    await restored.load();
    expect(restored.snapshot().hourlyUsed).toBe(3);
  });

  it('falls back to defaults when persisted state is corrupt', async () => {
    storage.data.set(RATE_LIMITER_STORAGE_KEY, { settings: { hourlyLimit: 9999 } });
    const restored = new RateLimiter({ storage, alarms });
    await restored.load();
    expect(restored.snapshot()).toMatchObject({ hourlyLimit: 45, dailyLimit: 150, hourlyUsed: 0 });
  });
});

describe('exponential backoff', () => {
  it('escalates 15m -> 30m -> 60m -> AUTO_PAUSE via chrome.alarms', async () => {
    const start = Date.now();

    expect(await limiter.reportRateLimitSignal('try_again_later')).toEqual({ level: 1, cooldownUntil: start + 15 * MINUTE, autoPaused: false });
    expect(alarms.scheduled.get(BACKOFF_ALARM_NAME)).toBe(start + 15 * MINUTE);
    expect(limiter.requestPermit()).toMatchObject({ allowed: false, reason: 'cooldown', retryAt: start + 15 * MINUTE });

    vi.advanceTimersByTime(15 * MINUTE - 1);
    expect(await limiter.handleCooldownAlarm()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await limiter.handleCooldownAlarm()).toBe(true);
    expect(limiter.requestPermit().allowed).toBe(true);

    const second = await limiter.reportRateLimitSignal('http_429');
    expect(second).toMatchObject({ level: 2, cooldownUntil: Date.now() + 30 * MINUTE });

    vi.advanceTimersByTime(30 * MINUTE);
    await limiter.handleCooldownAlarm();
    const third = await limiter.reportRateLimitSignal('action_blocked');
    expect(third).toMatchObject({ level: 3, cooldownUntil: Date.now() + 60 * MINUTE });

    vi.advanceTimersByTime(60 * MINUTE);
    await limiter.handleCooldownAlarm();
    expect(await limiter.reportRateLimitSignal('action_blocked')).toEqual({ level: 4, cooldownUntil: null, autoPaused: true });
    expect(alarms.scheduled.has(BACKOFF_ALARM_NAME)).toBe(false);
    expect(limiter.requestPermit()).toEqual({ allowed: false, reason: 'auto_paused', retryAt: null });

    vi.advanceTimersByTime(BACKOFF_DECAY_MS * 2);
    expect(limiter.requestPermit()).toMatchObject({ reason: 'auto_paused' });

    await limiter.resumeFromAutoPause();
    expect(limiter.requestPermit().allowed).toBe(true);
    expect(await limiter.reportRateLimitSignal('try_again_later')).toMatchObject({ autoPaused: true });
  });

  it('keeps cooldown across a service worker restart', async () => {
    const { cooldownUntil } = await limiter.reportRateLimitSignal('try_again_later');
    const restored = new RateLimiter({ storage, alarms });
    await restored.load();
    expect(restored.requestPermit()).toMatchObject({ allowed: false, reason: 'cooldown', retryAt: cooldownUntil });
  });

  it('forgets the backoff level after a day without signals', async () => {
    await limiter.reportRateLimitSignal('try_again_later');
    vi.advanceTimersByTime(BACKOFF_DECAY_MS);
    await limiter.handleCooldownAlarm();
    expect(await limiter.reportRateLimitSignal('try_again_later')).toMatchObject({ level: 1 });
  });
});
