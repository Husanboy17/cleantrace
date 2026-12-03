import type { SelectorConfig, Locale } from '@/shared/selectors/schema';
import type { StepOutcome, StepTarget, StrategyId } from '@/shared/messaging/protocol';

export type { StepOutcome, StepTarget, StrategyId };
export type CleanMode = 'archive' | 'live';

export interface StrategyContext {
  doc: Document;
  location: Pick<Location, 'href' | 'pathname'>;
  config: SelectorConfig;
  locales?: readonly Locale[];
  signal: AbortSignal;
  /** Upper bound for each wait on Instagram's UI to react. */
  timeoutMs: number;
  /** Short human-like pause between sub-steps (hover -> menu -> confirm). */
  pause: (ms: number) => Promise<void>;
}

export interface CleanerStrategy {
  readonly id: StrategyId;
  canRunOn(pathname: string): boolean;
  execute(target: StepTarget, mode: CleanMode, ctx: StrategyContext): Promise<StepOutcome>;
}

export class StepAbortedError extends Error {
  override name = 'StepAbortedError';
}
