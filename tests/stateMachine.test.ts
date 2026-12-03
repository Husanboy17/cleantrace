import { describe, expect, it, vi } from 'vitest';
import {
  ENGINE_CHECKPOINT_KEY,
  ENGINE_STATES,
  EngineStateMachine,
  InvalidTransitionError,
  TRANSITIONS,
  buildTelemetry,
  canTransition,
  type EngineCheckpoint,
} from '@/core/engine/stateMachine';
import { createMemoryStorage } from '@/shared/utils/storage';
import { TelemetrySchema } from '@/shared/messaging';

const usage = { hourlyUsed: 18, hourlyLimit: 45 };

async function runningMachine(storage = createMemoryStorage(), now = () => 1000) {
  const machine = new EngineStateMachine(storage, now);
  await machine.transition('SCANNING');
  await machine.transition('READY', { jobId: 'job-1', totalItems: 5 });
  await machine.transition('RUNNING');
  return { machine, storage };
}

describe('transition table', () => {
  it('defines every state and only known targets', () => {
    for (const state of ENGINE_STATES) {
      for (const target of TRANSITIONS[state]) expect(ENGINE_STATES).toContain(target);
    }
  });

  it.each([
    ['IDLE', 'RUNNING'],
    ['IDLE', 'COMPLETED'],
    ['READY', 'COMPLETED'],
    ['PAUSED', 'COMPLETED'],
    ['COMPLETED', 'RUNNING'],
    ['SCANNING', 'RUNNING'],
  ] as const)('rejects %s -> %s', async (from, to) => {
    expect(canTransition(from, to)).toBe(false);
  });

  it('throws on an invalid transition and leaves state untouched', async () => {
    const machine = new EngineStateMachine(createMemoryStorage());
    await expect(machine.transition('RUNNING')).rejects.toBeInstanceOf(InvalidTransitionError);
    expect(machine.state).toBe('IDLE');
  });
});

describe('job lifecycle', () => {
  it('runs a full happy path and counts outcomes once', async () => {
    const { machine } = await runningMachine();
    for (const [id, outcome] of [['a', 'cleaned'], ['b', 'failed'], ['c', 'skipped']] as const) {
      await machine.beginItem(id);
      expect(await machine.completeItem(id, outcome)).toBe(true);
    }
    expect(await machine.completeItem('c', 'cleaned')).toBe(false);

    await machine.transition('COOLDOWN', { cooldownEndsAt: 5000 });
    await machine.transition('RUNNING');
    await machine.transition('COMPLETED');
    expect(machine.current.counters).toEqual({ total: 5, completed: 1, failed: 1, skipped: 1 });
    await machine.transition('IDLE');
    expect(machine.current).toMatchObject({ jobId: null, counters: { total: 0 } });
  });

  it('refuses to start a second item while one is in flight', async () => {
    const { machine } = await runningMachine();
    await machine.beginItem('a');
    await machine.beginItem('a');
    await expect(machine.beginItem('b')).rejects.toThrow(/still in flight/);
    await machine.transition('PAUSED');
    await expect(machine.beginItem('a')).rejects.toThrow(/PAUSED/);
  });

  it('stores cooldown end only in COOLDOWN and RATE_LIMITED', async () => {
    const { machine } = await runningMachine();
    await machine.transition('RATE_LIMITED', { cooldownEndsAt: 900_000 });
    expect(machine.current.cooldownEndsAt).toBe(900_000);
    await machine.transition('RUNNING');
    expect(machine.current.cooldownEndsAt).toBeNull();
    await machine.transition('ERROR', { error: 'Tab closed' });
    expect(machine.current.lastError).toBe('Tab closed');
  });
});

describe('checkpoint persistence and recovery', () => {
  it('persists every transition', async () => {
    const { machine, storage } = await runningMachine();
    await machine.beginItem('item-7');
    expect(storage.data.get(ENGINE_CHECKPOINT_KEY)).toMatchObject({ state: 'RUNNING', jobId: 'job-1', currentItemId: 'item-7' });
  });

  it('restores a RUNNING job as PAUSED keeping the in-flight item, without double counting', async () => {
    const { machine, storage } = await runningMachine();
    await machine.beginItem('a');
    await machine.completeItem('a', 'cleaned');
    await machine.beginItem('b');

    const restored = new EngineStateMachine(storage, () => 2000);
    const checkpoint = await restored.restore();
    expect(checkpoint).toMatchObject({ state: 'PAUSED', jobId: 'job-1', currentItemId: 'b', counters: { completed: 1 } });

    await restored.transition('RUNNING');
    await restored.beginItem('b');
    expect(await restored.completeItem('b', 'cleaned')).toBe(true);
    expect(await restored.completeItem('b', 'cleaned')).toBe(false);
    expect(restored.current.counters.completed).toBe(2);
  });

  it('keeps RATE_LIMITED with its cooldown across a restart', async () => {
    const { machine, storage } = await runningMachine();
    await machine.transition('RATE_LIMITED', { cooldownEndsAt: 123_456 });
    const restored = new EngineStateMachine(storage);
    expect(await restored.restore()).toMatchObject({ state: 'RATE_LIMITED', cooldownEndsAt: 123_456 });
  });

  it('resets an interrupted scan and ignores corrupt checkpoints', async () => {
    const storage = createMemoryStorage();
    const machine = new EngineStateMachine(storage);
    await machine.transition('SCANNING');
    expect(await new EngineStateMachine(storage).restore()).toMatchObject({ state: 'IDLE', lastError: 'Scan interrupted' });

    storage.data.set(ENGINE_CHECKPOINT_KEY, { state: 'HACKED' });
    expect((await new EngineStateMachine(storage).restore()).state).toBe('IDLE');
  });
});

describe('telemetry', () => {
  it('emits snapshots to subscribers on changes', async () => {
    const storage = createMemoryStorage();
    const machine = new EngineStateMachine(storage);
    const listener = vi.fn<(c: EngineCheckpoint) => void>();
    const unsubscribe = machine.subscribe(listener);
    await machine.transition('SCANNING');
    await machine.transition('READY', { jobId: 'j', totalItems: 2 });
    expect(listener.mock.calls.map(([c]) => c.state)).toEqual(['SCANNING', 'READY']);
    unsubscribe();
    await machine.transition('RUNNING');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('computes remaining, countdown and quota, matching the message schema', async () => {
    let now = 1000;
    const { machine } = await runningMachine(createMemoryStorage(), () => now);
    await machine.beginItem('a');
    await machine.completeItem('a', 'cleaned');
    await machine.scheduleNextAction(5000);

    const snapshot = machine.telemetry(usage);
    expect(snapshot).toEqual({
      state: 'RUNNING',
      jobId: 'job-1',
      completed: 1,
      failed: 0,
      skipped: 0,
      remaining: 4,
      nextActionInMs: 4000,
      cooldownEndsAt: null,
      hourlyUsed: 18,
      hourlyLimit: 45,
      autoPaused: false,
    });
    expect(TelemetrySchema.safeParse(snapshot).success).toBe(true);

    await machine.transition('COOLDOWN', { cooldownEndsAt: 30_000 });
    now = 10_000;
    expect(machine.telemetry(usage)).toMatchObject({ state: 'COOLDOWN', nextActionInMs: 20_000 });
    now = 40_000;
    expect(machine.telemetry(usage).nextActionInMs).toBe(0);
  });

  it('never reports negative remaining', () => {
    const checkpoint: EngineCheckpoint = {
      state: 'PAUSED',
      jobId: 'j',
      currentItemId: null,
      cooldownEndsAt: null,
      nextActionAt: null,
      counters: { total: 1, completed: 3, failed: 0, skipped: 0 },
      lastError: null,
      updatedAt: 0,
    };
    expect(buildTelemetry(checkpoint, usage, 0)).toMatchObject({ remaining: 0, nextActionInMs: null });
  });
});
