import type { EventPayload } from '@/shared/messaging/protocol';
import type { MessageKey, MessageParams } from '@/shared/i18n';

export type Telemetry = EventPayload<'telemetry'>;

export const PILL_VISIBLE_STATES: ReadonlySet<Telemetry['state']> = new Set(['RUNNING', 'PAUSED', 'COOLDOWN', 'RATE_LIMITED']);

export interface StatusPillOptions {
  translate: (key: MessageKey, params?: MessageParams) => string;
  onPause: () => void;
  onResume: (jobId: string) => void;
  onStop: () => void;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => number;
  clearInterval?: (id: number) => void;
}

const STYLE = `
:host { all: initial; }
.pill { display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 12px; border-radius: 999px;
  font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif; color: #f8fafc; background: #0f172a;
  box-shadow: 0 8px 24px rgba(15, 23, 42, .35); }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #22c55e; }
.dot[data-state="PAUSED"] { background: #eab308; }
.dot[data-state="COOLDOWN"], .dot[data-state="RATE_LIMITED"] { background: #f97316; }
.label { font-weight: 600; }
.muted { color: #94a3b8; font-variant-numeric: tabular-nums; }
button { all: unset; cursor: pointer; padding: 4px 10px; border-radius: 999px; font-weight: 600; background: #1e293b; color: #f8fafc; }
button:hover { background: #334155; }
button:focus-visible { outline: 2px solid #38bdf8; outline-offset: 1px; }
button.stop { background: #b91c1c; }
button.stop:hover { background: #dc2626; }
`;

/** Compact in-page controller rendered inside the closed Shadow DOM mount; only DOM APIs, no HTML strings. */
export class StatusPill {
  private readonly pill: HTMLDivElement;
  private readonly dot: HTMLSpanElement;
  private readonly progress: HTMLSpanElement;
  private readonly countdown: HTMLSpanElement;
  private readonly toggle: HTMLButtonElement;
  private readonly stop: HTMLButtonElement;
  private telemetry: Telemetry | null = null;
  private receivedAt = 0;
  private timer: number | null = null;
  private readonly now: () => number;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: StatusPillOptions,
  ) {
    this.now = options.now ?? Date.now;
    const doc = container.ownerDocument;
    const root = container.getRootNode() as ShadowRoot | Document;
    const style = doc.createElement('style');
    style.textContent = STYLE;
    (root instanceof ShadowRoot ? root : container).prepend(style);

    this.pill = doc.createElement('div');
    this.pill.className = 'pill';
    this.pill.setAttribute('role', 'status');
    this.pill.setAttribute('aria-live', 'polite');

    this.dot = doc.createElement('span');
    this.dot.className = 'dot';
    const label = doc.createElement('span');
    label.className = 'label';
    label.textContent = options.translate('pill.label');
    this.progress = doc.createElement('span');
    this.progress.className = 'progress';
    this.countdown = doc.createElement('span');
    this.countdown.className = 'muted';

    this.toggle = doc.createElement('button');
    this.toggle.type = 'button';
    this.toggle.addEventListener('click', () => {
      const t = this.telemetry;
      if (!t) return;
      if (t.state === 'RUNNING') this.options.onPause();
      else if (t.jobId) this.options.onResume(t.jobId);
    });
    this.stop = doc.createElement('button');
    this.stop.type = 'button';
    this.stop.className = 'stop';
    this.stop.textContent = options.translate('pill.stop');
    this.stop.addEventListener('click', () => this.options.onStop());

    this.pill.append(this.dot, label, this.progress, this.countdown, this.toggle, this.stop);
    container.append(this.pill);
    container.hidden = true;
  }

  get visible(): boolean {
    return !this.container.hidden;
  }

  update(telemetry: Telemetry): void {
    this.telemetry = telemetry;
    this.receivedAt = this.now();
    const show = PILL_VISIBLE_STATES.has(telemetry.state);
    this.container.hidden = !show;
    if (!show) {
      this.stopTimer();
      return;
    }
    const done = telemetry.completed + telemetry.failed + telemetry.skipped;
    this.dot.dataset.state = telemetry.state;
    this.progress.textContent = `${done}/${done + telemetry.remaining}`;
    this.toggle.textContent = this.options.translate(telemetry.state === 'RUNNING' ? 'pill.pause' : 'pill.resume');
    this.toggle.disabled = telemetry.state !== 'RUNNING' && !telemetry.jobId;
    this.renderCountdown();
    this.startTimer();
  }

  destroy(): void {
    this.stopTimer();
    this.pill.remove();
  }

  private renderCountdown(): void {
    const t = this.telemetry;
    if (!t || t.nextActionInMs === null || t.state === 'PAUSED') {
      this.countdown.textContent = '';
      return;
    }
    const remaining = Math.max(0, t.nextActionInMs - (this.now() - this.receivedAt));
    const seconds = Math.ceil(remaining / 1000);
    this.countdown.textContent = seconds >= 60 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : `${seconds}s`;
  }

  private startTimer(): void {
    if (this.timer !== null) return;
    const set = this.options.setInterval ?? ((fn, ms) => window.setInterval(fn, ms));
    this.timer = set(() => this.renderCountdown(), 1000);
  }

  private stopTimer(): void {
    if (this.timer === null) return;
    (this.options.clearInterval ?? ((id) => window.clearInterval(id)))(this.timer);
    this.timer = null;
  }
}
