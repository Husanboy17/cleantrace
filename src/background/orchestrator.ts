import type { TraceItem, TraceStatus, TraceCategory } from '@/core/parser/types';
import type { RateLimiter } from '@/core/safety/rateLimiter';
import type { EngineStateMachine, EngineState, ItemOutcome } from '@/core/engine/stateMachine';
import type { JobState, AuditLogEntry, JobRecord } from '@/storage/db';
import type { AlarmScheduler } from '@/shared/utils/alarms';
import type { ScanRequest, ScanResponse, StepOutcome, StepTarget, StrategyId } from '@/shared/messaging/protocol';

export const RESUME_ALARM_NAME = 'cleantrace.resume';
export { LIVE_ITEM_PREFIX } from '@/core/engine/liveItems';
import { LIVE_ITEM_PREFIX } from '@/core/engine/liveItems';
const MAX_NAVIGATIONS_PER_STEP = 3;

export interface OrchestratorStore {
  getJob(id: string): Promise<JobRecord | undefined>;
  getNextPendingBatch(jobId: string, limit: number): Promise<TraceItem[]>;
  updateTraceItemStatus(id: string, status: TraceStatus, errorReason?: string | null): Promise<TraceItem>;
  requeueProcessing(jobId: string): Promise<number>;
  setJobState(id: string, state: JobState): Promise<JobRecord>;
  appendAuditLog(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): Promise<number>;
}

export interface StepRequest {
  strategy: StrategyId;
  mode: 'archive' | 'live';
  target: StepTarget;
}

/** Owns the single dedicated Instagram tab. `navigate` resolves once the page and content script are ready. */
export interface TabDriver {
  ensureTab(): Promise<number>;
  currentUrl(tabId: number): Promise<string | null>;
  navigate(tabId: number, url: string): Promise<void>;
  execute(tabId: number, request: StepRequest): Promise<StepOutcome>;
  /** Read-only page inspection used by the live scan. */
  scan(tabId: number, request: ScanRequest): Promise<ScanResponse>;
  abort(tabId: number): Promise<void>;
  /** What the driver itself is doing in the tab, so user-initiated navigation can be told apart. */
  activity(tabId: number): TabActivity;
}

export type TabActivity = 'idle' | 'navigating' | 'executing';
export type StopNotice = 'tab_closed' | 'navigated_away';

export type AbortableSleep = (ms: number, signal: AbortSignal) => Promise<boolean>;

export const abortableSleep: AbortableSleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

export interface OrchestratorDeps {
  store: OrchestratorStore;
  limiter: RateLimiter;
  machine: EngineStateMachine;
  tabs: TabDriver;
  alarms: AlarmScheduler;
  sleep?: AbortableSleep;
  now?: () => number;
  onNotice?: (notice: StopNotice, jobId: string | null) => void;
}

const STRATEGY_BY_CATEGORY: Readonly<Record<TraceCategory, StrategyId | null>> = {
  comment: 'comments',
  like: 'likes',
  dm_share: 'dm',
  repost: 'repost',
  saved: null,
};

export function toInstagramUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!/^(?:www\.|m\.)?instagram\.com$/i.test(url.hostname)) return null;
    url.protocol = 'https:';
    url.hostname = 'www.instagram.com';
    return url.href;
  } catch {
    return null;
  }
}

export function toStepRequest(item: TraceItem): StepRequest | null {
  const strategy = STRATEGY_BY_CATEGORY[item.category];
  if (!strategy) return null;
  return {
    strategy,
    mode: item.id.startsWith(LIVE_ITEM_PREFIX) ? 'live' : 'archive',
    target: {
      itemId: item.id,
      category: item.category,
      targetUsername: item.targetUsername,
      sourceUrl: toInstagramUrl(item.sourceUrl),
      threadTitle: item.threadTitle?.slice(0, 200) ?? null,
      timestamp: item.timestamp,
      previewText: item.previewText.slice(0, 500),
      authorUsername: item.authorUsername ?? null,
      thumbnailKey: item.thumbnailKey ?? null,
    },
  };
}

type StopKind = 'pause' | 'emergency' | StopNotice;
const INTERRUPTING_STOPS: ReadonlySet<StopKind> = new Set(['emergency', 'tab_closed', 'navigated_away']);

export function isInstagramUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'www.instagram.com';
  } catch {
    return false;
  }
}

export class Orchestrator {
  private jobId: string | null = null;
  private running: Promise<void> | null = null;
  private stopRequested: StopKind | null = null;
  private controller = new AbortController();
  private tabId: number | null = null;
  private readonly sleep: AbortableSleep;
  private readonly now: () => number;

  constructor(private readonly deps: OrchestratorDeps) {
    this.sleep = deps.sleep ?? abortableSleep;
    this.now = deps.now ?? Date.now;
  }

  get isRunning(): boolean {
    return this.running !== null;
  }

  get state(): EngineState {
    return this.deps.machine.state;
  }

  /** Starts or resumes a job; resolves when the run loop stops (completed, paused, cooling down or failed). */
  start(jobId: string): Promise<void> {
    if (this.running) {
      if (this.jobId !== jobId) return Promise.reject(new Error('Another job is already running'));
      return this.running;
    }
    this.jobId = jobId;
    this.stopRequested = null;
    this.controller = new AbortController();
    this.running = this.run(jobId).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Called from the cooldown/backoff alarm. */
  async resume(): Promise<void> {
    const { machine } = this.deps;
    const jobId = machine.current.jobId;
    if (!jobId || !['COOLDOWN', 'RATE_LIMITED'].includes(machine.state)) return;
    await this.start(jobId);
  }

  /** Finishes the in-flight step, then pauses. */
  async pause(): Promise<void> {
    this.stopRequested ??= 'pause';
    this.controller.abort();
    if (!this.running) await this.settleStopped('pause');
    else await this.running;
  }

  /** Aborts the in-flight DOM step immediately and pauses the job. */
  async emergencyStop(): Promise<void> {
    this.stopRequested = 'emergency';
    this.controller.abort();
    if (this.tabId !== null) await this.deps.tabs.abort(this.tabId).catch(() => undefined);
    if (!this.running) await this.settleStopped('emergency');
    else await this.running;
  }

  private async run(jobId: string): Promise<void> {
    const { store, machine } = this.deps;
    const job = await store.getJob(jobId);
    if (!job) throw new Error(`Job not found: ${jobId}`);

    await this.enterRunning(jobId, job.stats.total);
    await machine.abandonItem();
    await store.requeueProcessing(jobId);
    await store.setJobState(jobId, 'running');

    try {
      while (true) {
        if (this.stopRequested) return await this.settleStopped(this.stopRequested);
        const [item] = await store.getNextPendingBatch(jobId, 1);
        if (!item) {
          await machine.transition('COMPLETED');
          await store.setJobState(jobId, 'completed');
          return;
        }
        if (!(await this.processItem(jobId, item))) return;
      }
    } catch (error) {
      await machine.abandonItem();
      if (machine.state === 'RUNNING') await machine.transition('ERROR', { error: error instanceof Error ? error.message : String(error) });
      await store.setJobState(jobId, 'error');
      throw error;
    }
  }

  private async enterRunning(jobId: string, total: number): Promise<void> {
    const { machine } = this.deps;
    if (machine.state === 'RUNNING') return;
    const restartable: EngineState[] = ['IDLE', 'COMPLETED', 'ERROR'];
    const owner = machine.current.jobId;
    if (owner && owner !== jobId && !restartable.includes(machine.state) && machine.state !== 'READY') {
      throw new Error(`Engine is busy with job ${owner}`);
    }
    if (machine.state === 'READY' && owner !== jobId) await machine.transition('IDLE');
    if (restartable.includes(machine.state)) await machine.transition('READY', { jobId, totalItems: total });
    await machine.transition('RUNNING');
  }

  /** Returns false when the loop must stop (cooldown, rate limit, pause). */
  private async processItem(jobId: string, item: TraceItem): Promise<boolean> {
    const { store, limiter, machine, alarms } = this.deps;
    const request = toStepRequest(item);
    if (!request) {
      await store.updateTraceItemStatus(item.id, 'skipped', 'Unsupported category');
      return true;
    }

    const permit = limiter.requestPermit();
    if (!permit.allowed) {
      if (permit.reason === 'auto_paused') {
        await machine.transition('PAUSED');
        await store.setJobState(jobId, 'paused');
        return false;
      }
      await machine.transition('COOLDOWN', { cooldownEndsAt: permit.retryAt });
      await alarms.schedule(RESUME_ALARM_NAME, permit.retryAt);
      await this.note(jobId, `cooldown:${permit.reason}`);
      return false;
    }

    await machine.scheduleNextAction(this.now() + permit.delayMs);
    if (!(await this.sleep(permit.delayMs, this.controller.signal))) return true;
    if (permit.microBreak) await limiter.completeMicroBreak();

    await store.updateTraceItemStatus(item.id, 'processing');
    await machine.beginItem(item.id);
    const outcome = await this.executeWithNavigation(request);
    return this.applyOutcome(jobId, item, request, outcome);
  }

  private async executeWithNavigation(request: StepRequest): Promise<StepOutcome> {
    const { tabs } = this.deps;
    this.tabId ??= await tabs.ensureTab();
    const tabId = this.tabId;
    for (let attempt = 0; attempt < MAX_NAVIGATIONS_PER_STEP; attempt++) {
      if (this.stopRequested && INTERRUPTING_STOPS.has(this.stopRequested)) return { status: 'aborted' };
      const outcome = await tabs.execute(tabId, request);
      if (this.stopRequested && INTERRUPTING_STOPS.has(this.stopRequested)) return { status: 'aborted' };
      if (outcome.status !== 'needs_navigation') return outcome;
      if ((await tabs.currentUrl(tabId)) === outcome.url && attempt > 0) break;
      await tabs.navigate(tabId, outcome.url);
    }
    return { status: 'failed', reason: 'Could not reach the required Instagram page' };
  }

  private async applyOutcome(jobId: string, item: TraceItem, request: StepRequest, outcome: StepOutcome): Promise<boolean> {
    const { store, limiter, machine } = this.deps;
    const finish = async (status: TraceStatus, counted: ItemOutcome, reason: string | null = null): Promise<void> => {
      await store.updateTraceItemStatus(item.id, status, reason);
      await machine.completeItem(item.id, counted);
    };

    switch (outcome.status) {
      case 'cleaned':
        await limiter.recordAction('success');
        if (request.mode === 'live') {
          await store.updateTraceItemStatus(item.id, 'pending');
          await machine.abandonItem(item.id);
          await this.note(jobId, `live:${request.strategy}:cleaned:${outcome.count ?? 1}`, item.id);
        } else {
          await finish('cleaned', 'cleaned');
        }
        return true;
      case 'already_gone':
        await finish('skipped', 'skipped', 'Already deleted or unavailable');
        return true;
      case 'not_found':
        if (request.mode === 'live') await finish('cleaned', 'cleaned', null);
        else await finish('skipped', 'skipped', outcome.reason);
        return true;
      case 'failed':
        await limiter.recordAction('failure');
        await finish('failed', 'failed', outcome.reason);
        return true;
      case 'rate_limited': {
        await store.updateTraceItemStatus(item.id, 'pending');
        await machine.abandonItem(item.id);
        const backoff = await limiter.reportRateLimitSignal(outcome.signal);
        await this.note(jobId, `rate_limited:${outcome.signal}:level${backoff.level}`, item.id);
        if (backoff.autoPaused) {
          await machine.transition('PAUSED');
          await store.setJobState(jobId, 'paused');
        } else {
          await machine.transition('RATE_LIMITED', { cooldownEndsAt: backoff.cooldownUntil });
        }
        return false;
      }
      case 'aborted':
      case 'needs_navigation':
        await store.updateTraceItemStatus(item.id, 'pending');
        await machine.abandonItem(item.id);
        return true;
    }
  }

  private async settleStopped(kind: StopKind): Promise<void> {
    const { machine, store } = this.deps;
    await machine.abandonItem();
    const jobId = machine.current.jobId;
    if (['RUNNING', 'COOLDOWN', 'RATE_LIMITED'].includes(machine.state)) await machine.transition('PAUSED');
    await this.deps.alarms.clear(RESUME_ALARM_NAME);
    if (jobId) {
      await store.requeueProcessing(jobId);
      await store.setJobState(jobId, 'paused');
      await this.note(jobId, kind === 'emergency' ? 'emergency_stop' : kind);
    }
    if (kind === 'tab_closed' || kind === 'navigated_away') this.deps.onNotice?.(kind, jobId);
  }

  get dedicatedTabId(): number | null {
    return this.tabId;
  }

  private get jobActive(): boolean {
    return this.running !== null || ['RUNNING', 'COOLDOWN', 'RATE_LIMITED'].includes(this.deps.machine.state);
  }

  /** The dedicated tab was closed: forget it and pause an active job instead of failing items. */
  async handleTabClosed(tabId: number): Promise<boolean> {
    if (tabId !== this.tabId) return false;
    this.tabId = null;
    if (!this.jobActive) return true;
    await this.interrupt('tab_closed');
    return true;
  }

  /**
   * Pauses when the dedicated tab leaves Instagram, or when a full page load happens that neither the
   * driver's navigation nor a running step caused (the user took over the tab).
   */
  async handleTabNavigation(tabId: number, url: string | undefined, fullLoad: boolean): Promise<boolean> {
    if (tabId !== this.tabId || !this.jobActive) return false;
    const activity = this.deps.tabs.activity(tabId);
    const leftInstagram = url !== undefined && !isInstagramUrl(url);
    const unexpectedLoad = fullLoad && activity === 'idle';
    if (!leftInstagram && !unexpectedLoad) return false;
    await this.interrupt('navigated_away');
    return true;
  }

  private async interrupt(kind: StopNotice): Promise<void> {
    this.stopRequested = kind;
    this.controller.abort();
    if (this.tabId !== null) await this.deps.tabs.abort(this.tabId).catch(() => undefined);
    if (this.running) await this.running.catch(() => undefined);
    else await this.settleStopped(kind);
  }

  private note(jobId: string, message: string, itemId: string | null = null): Promise<number> {
    return this.deps.store.appendAuditLog({ jobId, action: 'note', itemId, fromStatus: null, toStatus: null, message });
  }
}
