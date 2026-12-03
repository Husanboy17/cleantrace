import { commentsCleaner } from './commentsCleaner';
import { dmUnsender } from './dmUnsender';
import { likesCleaner } from './likesCleaner';
import { repostCleaner } from './repostCleaner';
import type { CleanerStrategy, StrategyId } from './types';

export const STRATEGIES: Readonly<Record<StrategyId, CleanerStrategy>> = {
  comments: commentsCleaner,
  dm: dmUnsender,
  likes: likesCleaner,
  repost: repostCleaner,
};

export * from './types';
