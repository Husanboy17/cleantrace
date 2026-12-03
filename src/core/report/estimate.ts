import {
  MICRO_BREAK_EVERY,
  MICRO_BREAK_MAX_MS,
  MICRO_BREAK_MIN_MS,
  SAFETY_PRESETS,
  type SafetyPreset,
} from '@/core/safety/rateLimiter';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Rough cost of navigating and clicking through Instagram's UI for one item. */
export const AVERAGE_STEP_MS = 6000;

export interface EstimateInput {
  items: number;
  preset: SafetyPreset;
  hourlyLimit: number;
  dailyLimit: number;
}

/**
 * Completion time is the slower of two bounds: the paced timeline (jitter + step + micro-breaks)
 * and the time the hourly/daily caps need to let that many actions through.
 */
export function estimateDurationMs({ items, preset, hourlyLimit, dailyLimit }: EstimateInput): number {
  if (items <= 0) return 0;
  const { minDelayMs, maxDelayMs } = SAFETY_PRESETS[preset];
  const perItem = (minDelayMs + maxDelayMs) / 2 + AVERAGE_STEP_MS;
  const breaks = Math.floor((items - 1) / MICRO_BREAK_EVERY) * ((MICRO_BREAK_MIN_MS + MICRO_BREAK_MAX_MS) / 2);
  const paced = items * perItem + breaks;

  const fullDays = Math.floor((items - 1) / dailyLimit);
  const leftToday = items - fullDays * dailyLimit;
  const capped = fullDays * DAY + Math.floor((leftToday - 1) / hourlyLimit) * HOUR;
  return Math.max(paced, capped + Math.min(leftToday, hourlyLimit) * perItem);
}
