import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountShadowRoot } from '@/content/mount';
import { StatusPill, type Telemetry } from '@/content/ui/StatusPill';
import { translate } from '@/shared/i18n';

function telemetry(overrides: Partial<Telemetry> = {}): Telemetry {
  return {
    state: 'RUNNING',
    jobId: 'job-1',
    completed: 3,
    failed: 1,
    skipped: 0,
    remaining: 6,
    nextActionInMs: 4000,
    cooldownEndsAt: null,
    hourlyUsed: 4,
    hourlyLimit: 45,
    autoPaused: false,
    ...overrides,
  };
}

function setup() {
  let now = 0;
  const mount = mountShadowRoot(document);
  const handlers = { onPause: vi.fn(), onResume: vi.fn(), onStop: vi.fn() };
  const intervals: Array<() => void> = [];
  const pill = new StatusPill(mount.container, {
    translate: (key, params) => translate('uz', key, params),
    ...handlers,
    now: () => now,
    setInterval: (fn) => intervals.push(fn),
    clearInterval: () => intervals.splice(0),
  });
  const q = (selector: string) => mount.root.querySelector<HTMLElement>(selector);
  return { mount, pill, handlers, q, tick: (ms: number) => ((now += ms), intervals.forEach((fn) => fn())), intervals };
}

afterEach(() => document.body.replaceChildren());

describe('StatusPill', () => {
  it('lives inside the shadow root, not the page DOM', () => {
    const { mount, pill } = setup();
    pill.update(telemetry());
    expect(document.querySelector('.pill')).toBeNull();
    expect(mount.root.querySelector('.pill')).not.toBeNull();
    expect(mount.root.querySelector('style')?.textContent).toContain('.pill');
  });

  it.each([
    ['RUNNING', true],
    ['PAUSED', true],
    ['COOLDOWN', true],
    ['RATE_LIMITED', true],
    ['IDLE', false],
    ['READY', false],
    ['COMPLETED', false],
    ['ERROR', false],
  ] as const)('visibility in %s is %s', (state, visible) => {
    const { pill } = setup();
    pill.update(telemetry({ state }));
    expect(pill.visible).toBe(visible);
  });

  it('shows progress and a ticking countdown', () => {
    const { pill, q, tick } = setup();
    pill.update(telemetry());
    expect(q('.progress')?.textContent).toBe('4/10');
    expect(q('.muted')?.textContent).toBe('4s');
    tick(1500);
    expect(q('.muted')?.textContent).toBe('3s');
    pill.update(telemetry({ state: 'COOLDOWN', nextActionInMs: 125_000 }));
    expect(q('.muted')?.textContent).toBe('2:05');
  });

  it('wires pause, resume and stop buttons with localized labels', () => {
    const { pill, q, handlers } = setup();
    pill.update(telemetry());
    const [toggle, stop] = Array.from(q('.pill')?.querySelectorAll('button') ?? []);
    expect(toggle?.textContent).toBe('Pauza');
    toggle?.click();
    expect(handlers.onPause).toHaveBeenCalledOnce();

    pill.update(telemetry({ state: 'PAUSED', nextActionInMs: null }));
    expect(toggle?.textContent).toBe('Davom');
    toggle?.click();
    expect(handlers.onResume).toHaveBeenCalledWith('job-1');

    stop?.click();
    expect(handlers.onStop).toHaveBeenCalledOnce();
    expect(stop?.textContent).toBe('To‘xtatish');
  });

  it('stops its timer when hidden and on destroy', () => {
    const { pill, intervals, q } = setup();
    pill.update(telemetry());
    expect(intervals).toHaveLength(1);
    pill.update(telemetry({ state: 'COMPLETED' }));
    expect(intervals).toHaveLength(0);
    pill.update(telemetry());
    pill.destroy();
    expect(intervals).toHaveLength(0);
    expect(q('.pill')).toBeNull();
  });
});
