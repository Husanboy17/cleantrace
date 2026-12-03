import { BUNDLED_SELECTORS } from '@/shared/selectors/registry';
import type { SelectorConfig } from '@/shared/selectors/schema';
import type { StepOutcome } from '@/shared/messaging/protocol';
import { STRATEGIES, type CleanMode, type StepTarget, type StrategyContext, type StrategyId } from './strategies';

export interface ExecutorOptions {
  doc?: Document;
  location?: Pick<Location, 'href' | 'pathname'>;
  timeoutMs?: number;
  pause?: (ms: number) => Promise<void>;
}

const defaultPause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class StepExecutor {
  private controller: AbortController | null = null;
  private config: SelectorConfig = BUNDLED_SELECTORS;

  constructor(private readonly options: ExecutorOptions = {}) {}

  setConfig(config: SelectorConfig): void {
    this.config = config;
  }

  get busy(): boolean {
    return this.controller !== null;
  }

  async execute(strategyId: StrategyId, mode: CleanMode, target: StepTarget): Promise<StepOutcome> {
    if (this.controller) return { status: 'failed', reason: 'Another step is already running' };
    const controller = new AbortController();
    this.controller = controller;
    const ctx: StrategyContext = {
      doc: this.options.doc ?? document,
      location: this.options.location ?? location,
      config: this.config,
      signal: controller.signal,
      timeoutMs: this.options.timeoutMs ?? 8000,
      pause: this.options.pause ?? defaultPause,
    };
    try {
      return await STRATEGIES[strategyId].execute(target, mode, ctx);
    } catch (error) {
      return { status: 'failed', reason: error instanceof Error ? error.message.slice(0, 300) : 'Unexpected error' };
    } finally {
      this.controller = null;
    }
  }

  abort(): void {
    this.controller?.abort();
  }
}
