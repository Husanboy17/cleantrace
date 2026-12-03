import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Orchestrator, RESUME_ALARM_NAME, LIVE_ITEM_PREFIX, toInstagramUrl, toStepRequest, type StepRequest, type TabDriver } from '@/background/orchestrator';
import { TraceStore, deleteCleanTraceDb } from '@/storage/db';
import { RateLimiter, BACKOFF_ALARM_NAME, SAFETY_PRESETS } from '@/core/safety/rateLimiter';
import { EngineStateMachine } from '@/core/engine/stateMachine';
import { createMemoryStorage } from '@/shared/utils/storage';
import type { AlarmScheduler } from '@/shared/utils/alarms';
import type { StepOutcome } from '@/shared/messaging/protocol';
import type { TraceItem } from '@/core/parser/types';

const MINUTE = 60_000;

function item(id: string, seq: number, overrides: Partial<TraceItem> = {}): TraceItem {
  return {
    id,
    jobId: 'job-1',
    seq,
    category: 'like',
    targetUsername: 'target.user',
    sourceUrl: `https://www.instagram.com/p/${id}/`,
    threadTitle: null,
    threadId: null,
    timestamp: 1_700_000_000_000,
    previewText: id,
    matchedBy: 'title',
    sourcePath: 'likes/liked_posts.json',
    status: 'pending',
    errorReason: null,
    ...overrides,
  };
}

type Responder = (request: StepRequest, call: number) => StepOutcome | Promise<StepOutcome>;

function fakeTabs(respond: Responder) {
  const calls: StepRequest[] = [];
  const navigations: string[] = [];
  let url = 'https://www.instagram.com/';
  let activity: 'idle' | 'navigating' | 'executing' = 'idle';
  const tabs: TabDriver & { aborted: number } = {
    aborted: 0,
    activity: () => activity,
    ensureTab: vi.fn(async () => 7),
    currentUrl: async () => url,
    navigate: vi.fn(async (_tab: number, next: string) => {
      navigations.push(next);
      url = next;
    }),
    execute: vi.fn(async (_tab: number, request: StepRequest) => {
      calls.push(request);
      activity = 'executing';
      try {
        return await respond(request, calls.length);
      } finally {
        activity = 'idle';
      }
    }),
    scan: vi.fn(async () => ({ status: 'failed' as const, reason: 'not used' })),
    abort: vi.fn(async () => {
      tabs.aborted++;
    }),
  };
  return { tabs, calls, navigations, getUrl: () => url };
}

function fakeAlarms(): AlarmScheduler & { scheduled: Map<string, number> } {
  const scheduled = new Map<string, number>();
  return {
    scheduled,
    schedule: async (name, when) => void scheduled.set(name, when),
    clear: async (name) => void scheduled.delete(name),
  };
}

let dbName: string;
let store: TraceStore;
let now: number;
let sleeps: number[];

async function setup(items: TraceItem[], respond: Responder, options: { hourlyLimit?: number } = {}) {
  const notices: string[] = [];
  const storage = createMemoryStorage();
  const alarms = fakeAlarms();
  const clock = () => now;
  const limiter = new RateLimiter({ storage, alarms, now: clock, random: () => 0 });
  await limiter.load();
  if (options.hourlyLimit) await limiter.updateSettings({ hourlyLimit: options.hourlyLimit });
  const machine = new EngineStateMachine(storage, clock);
  await store.createJob('job-1', ['target.user']);
  await store.insertTraceItems('job-1', items);
  const fake = fakeTabs(respond);
  const orchestrator = new Orchestrator({
    store,
    limiter,
    machine,
    tabs: fake.tabs,
    alarms,
    now: clock,
    onNotice: (kind) => notices.push(kind),
    sleep: async (ms, signal) => {
      if (signal.aborted) return false;
      sleeps.push(ms);
      now += ms;
      return true;
    },
  });
  return { orchestrator, limiter, machine, alarms, notices, ...fake };
}

beforeEach(async () => {
  dbName = `orchestrator-${crypto.randomUUID()}`;
  store = await TraceStore.open({ name: dbName, now: () => now });
  now = Date.parse('2026-12-03T08:00:00Z');
  sleeps = [];
});

afterEach(async () => {
  store.close();
  await deleteCleanTraceDb(dbName);
});

describe('step mapping', () => {
  it('maps categories to strategies and normalizes URLs', () => {
    expect(toStepRequest(item('a', 0))).toMatchObject({ strategy: 'likes', mode: 'archive' });
    expect(toStepRequest(item('a', 0, { category: 'dm_share' }))?.strategy).toBe('dm');
    expect(toStepRequest(item('a', 0, { category: 'comment' }))?.strategy).toBe('comments');
    expect(toStepRequest(item(`${LIVE_ITEM_PREFIX}c`, 0, { category: 'repost' }))).toMatchObject({ strategy: 'repost', mode: 'live' });
    expect(toStepRequest(item('a', 0, { category: 'saved' }))).toBeNull();
    expect(toInstagramUrl('http://instagram.com/p/X/')).toBe('https://www.instagram.com/p/X/');
    expect(toInstagramUrl('https://evil.example/p/X/')).toBeNull();
  });
});

describe('Orchestrator', () => {
  it('processes the queue, waits for a permit before every action and records outcomes', async () => {
    const outcomes: Record<string, StepOutcome> = {
      a: { status: 'cleaned' },
      b: { status: 'already_gone' },
      c: { status: 'failed', reason: 'Like button not found' },
    };
    const { orchestrator, machine, calls, limiter } = await setup([item('a', 0), item('b', 1), item('c', 2), item('s', 3, { category: 'saved' })], (r) => outcomes[r.target.itemId] ?? { status: 'cleaned' });

    await orchestrator.start('job-1');

    expect(calls.map((c) => c.target.itemId)).toEqual(['a', 'b', 'c']);
    expect(sleeps).toEqual([SAFETY_PRESETS.safe.minDelayMs, SAFETY_PRESETS.safe.minDelayMs, SAFETY_PRESETS.safe.minDelayMs]);
    expect(machine.state).toBe('COMPLETED');
    expect(machine.current.counters).toMatchObject({ completed: 1, skipped: 1, failed: 1 });
    expect(await store.countByStatus('job-1')).toEqual({ pending: 0, processing: 0, cleaned: 1, skipped: 2, failed: 1 });
    expect(await store.getTraceItem('b')).toMatchObject({ errorReason: 'Already deleted or unavailable' });
    expect(await store.getTraceItem('s')).toMatchObject({ status: 'skipped', errorReason: 'Unsupported category' });
    expect((await store.getJob('job-1'))?.state).toBe('completed');
    expect(limiter.snapshot().hourlyUsed).toBe(2);

    const statusLogs = (await store.getAuditLogs('job-1')).filter((l) => l.action === 'status_changed');
    expect(statusLogs.map((l) => `${l.itemId}:${l.toStatus}`)).toContain('a:cleaned');
  });

  it('navigates when a strategy asks for it and retries the step', async () => {
    const { orchestrator, navigations, calls } = await setup([item('a', 0)], (r, call) =>
      call === 1 ? { status: 'needs_navigation', url: r.target.sourceUrl ?? '' } : { status: 'cleaned' },
    );
    await orchestrator.start('job-1');
    expect(navigations).toEqual(['https://www.instagram.com/p/a/']);
    expect(calls).toHaveLength(2);
    expect((await store.getTraceItem('a'))?.status).toBe('cleaned');
  });

  it('enters RATE_LIMITED with a 15 minute backoff alarm and resumes afterwards', async () => {
    const { orchestrator, machine, alarms, calls, limiter } = await setup([item('a', 0), item('b', 1)], (_r, call) =>
      call === 1 ? { status: 'rate_limited', signal: 'try_again_later' } : { status: 'cleaned' },
    );
    await orchestrator.start('job-1');

    expect(machine.state).toBe('RATE_LIMITED');
    expect(machine.current.cooldownEndsAt).toBe(now + 15 * MINUTE);
    expect(alarms.scheduled.get(BACKOFF_ALARM_NAME)).toBe(now + 15 * MINUTE);
    expect(calls).toHaveLength(1);
    expect((await store.getTraceItem('a'))?.status).toBe('pending');

    await orchestrator.resume();
    expect(calls).toHaveLength(1);

    now += 15 * MINUTE;
    expect(await limiter.handleCooldownAlarm()).toBe(true);
    await orchestrator.resume();
    expect(calls.map((c) => c.target.itemId)).toEqual(['a', 'a', 'b']);
    expect(machine.state).toBe('COMPLETED');
  });

  it('auto-pauses after repeated rate limits', async () => {
    const { orchestrator, machine, limiter } = await setup([item('a', 0)], () => ({ status: 'rate_limited', signal: 'action_blocked' }));
    for (let i = 0; i < 3; i++) {
      await orchestrator.start('job-1');
      now += 61 * MINUTE;
      await limiter.handleCooldownAlarm();
    }
    await orchestrator.start('job-1');
    expect(machine.state).toBe('PAUSED');
    expect(limiter.snapshot().autoPaused).toBe(true);
    expect((await store.getJob('job-1'))?.state).toBe('paused');
  });

  it('cools down at the hourly cap and schedules a resume alarm', async () => {
    const items = Array.from({ length: 5 }, (_, i) => item(`i${i}`, i));
    const { orchestrator, machine, alarms, calls } = await setup(items, () => ({ status: 'cleaned' }), { hourlyLimit: 3 });
    await orchestrator.start('job-1');
    expect(calls).toHaveLength(3);
    expect(machine.state).toBe('COOLDOWN');
    expect(alarms.scheduled.get(RESUME_ALARM_NAME)).toBe(machine.current.cooldownEndsAt);
  });

  it('emergency stop aborts the in-flight step and pauses the job', async () => {
    let release: (o: StepOutcome) => void = () => undefined;
    const { orchestrator, machine, tabs, calls } = await setup([item('a', 0), item('b', 1)], () => new Promise<StepOutcome>((resolve) => (release = resolve)));
    const run = orchestrator.start('job-1');
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    const stopping = orchestrator.emergencyStop();
    expect(tabs.aborted).toBe(1);
    release({ status: 'aborted' });
    await stopping;
    await run;

    expect(machine.state).toBe('PAUSED');
    expect(calls).toHaveLength(1);
    expect(await store.countByStatus('job-1')).toMatchObject({ pending: 2, processing: 0 });
    const notes = (await store.getAuditLogs('job-1')).filter((l) => l.action === 'note').map((l) => l.message);
    expect(notes).toContain('emergency_stop');
  });

  it('pause stops before the next action', async () => {
    const holder: { orchestrator?: Orchestrator } = {};
    const { orchestrator, machine, calls } = await setup([item('a', 0), item('b', 1)], async (_r, call) => {
      if (call === 1) void holder.orchestrator?.pause();
      return { status: 'cleaned' };
    });
    holder.orchestrator = orchestrator;
    await orchestrator.start('job-1');
    expect(calls).toHaveLength(1);
    expect(machine.state).toBe('PAUSED');
    expect((await store.getTraceItem('a'))?.status).toBe('cleaned');

    await orchestrator.start('job-1');
    expect(machine.state).toBe('COMPLETED');
  });

  it('repeats live sweeps until nothing matches', async () => {
    const live = item(`${LIVE_ITEM_PREFIX}comments`, 0, { category: 'comment', sourceUrl: null });
    const { orchestrator, calls } = await setup([live], (_r, call) => (call <= 2 ? { status: 'cleaned', count: 10 } : { status: 'not_found', reason: 'none' }));
    await orchestrator.start('job-1');
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.mode === 'live' && c.strategy === 'comments')).toBe(true);
    expect((await store.getTraceItem(live.id))?.status).toBe('cleaned');
  });

  it('recovers an item left in processing after a crash without counting it twice', async () => {
    const { orchestrator, calls, machine } = await setup([item('a', 0)], () => ({ status: 'cleaned' }));
    await store.updateTraceItemStatus('a', 'processing');
    await orchestrator.start('job-1');
    expect(calls).toHaveLength(1);
    expect(machine.current.counters.completed).toBe(1);
  });

  it('marks the job as error when the run throws', async () => {
    const { orchestrator, machine } = await setup([item('a', 0)], () => {
      throw new Error('tab crashed');
    });
    await expect(orchestrator.start('job-1')).rejects.toThrow('tab crashed');
    expect(machine.state).toBe('ERROR');
    expect((await store.getJob('job-1'))?.state).toBe('error');
  });

  it('pauses and notifies when the dedicated tab is closed mid-step', async () => {
    let release: (o: StepOutcome) => void = () => undefined;
    const { orchestrator, machine, calls, notices } = await setup([item('a', 0), item('b', 1)], () => new Promise<StepOutcome>((resolve) => (release = resolve)));
    const run = orchestrator.start('job-1');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(orchestrator.dedicatedTabId).toBe(7);

    expect(await orchestrator.handleTabClosed(99)).toBe(false);
    const closing = orchestrator.handleTabClosed(7);
    release({ status: 'aborted' });
    expect(await closing).toBe(true);
    await run;

    expect(machine.state).toBe('PAUSED');
    expect(notices).toEqual(['tab_closed']);
    expect(orchestrator.dedicatedTabId).toBeNull();
    expect(await store.countByStatus('job-1')).toMatchObject({ pending: 2, processing: 0 });
  });

  it('pauses when the user takes the tab away from Instagram, but not during its own steps', async () => {
    let release: (o: StepOutcome) => void = () => undefined;
    const { orchestrator, machine, calls, notices } = await setup([item('a', 0), item('b', 1)], () => new Promise<StepOutcome>((resolve) => (release = resolve)));
    const run = orchestrator.start('job-1');
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    expect(await orchestrator.handleTabNavigation(7, 'https://www.instagram.com/p/x/', true)).toBe(false);
    expect(machine.state).not.toBe('PAUSED');

    const leaving = orchestrator.handleTabNavigation(7, 'https://example.com/', false);
    release({ status: 'aborted' });
    expect(await leaving).toBe(true);
    await run;
    expect(machine.state).toBe('PAUSED');
    expect(notices).toEqual(['navigated_away']);
  });

  it('pauses on a full page load the engine did not cause', async () => {
    let release: (o: StepOutcome) => void = () => undefined;
    const { orchestrator, machine, calls, notices, tabs } = await setup([item('a', 0), item('b', 1)], () => new Promise<StepOutcome>((resolve) => (release = resolve)));
    const run = orchestrator.start('job-1');
    await vi.waitFor(() => expect(calls).toHaveLength(1));

    tabs.activity = () => 'idle';
    const reloading = orchestrator.handleTabNavigation(7, 'https://www.instagram.com/', true);
    release({ status: 'aborted' });
    expect(await reloading).toBe(true);
    await run;
    expect(machine.state).toBe('PAUSED');
    expect(notices).toEqual(['navigated_away']);
  });
});
