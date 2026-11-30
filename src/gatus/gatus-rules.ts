import {
  INITIAL_STATE,
  type SignalTowerState,
} from '../signal-tower/signal-tower.types.js';
import type { UpCount } from './gatus-client.js';
import type { Threshold } from './gatus-config.js';

// Sums all monitors of all instances
export const upPercent = (counts: UpCount[]): UpCount & { percent: number | null } => {
  const up = counts.reduce((sum, count) => sum + count.up, 0);
  const total = counts.reduce((sum, count) => sum + count.total, 0);
  return { up, total, percent: total === 0 ? null : (up / total) * 100 };
};
export const pickThreshold = (percent: number, thresholds: Threshold[]): Threshold => {
  const match = thresholds.find((rule) => percent >= rule.minPercent);
  if (!match) throw new Error(`No threshold matches ${percent} %`);
  return match;
};

export const toFullState = (state: Partial<SignalTowerState>): SignalTowerState => ({
  ...INITIAL_STATE,
  ...state,
});
