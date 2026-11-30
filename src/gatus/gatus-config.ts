import { z } from 'zod';
import { SignalTowerStateSchema } from '../signal-tower/signal-tower.types.js';

// Colors left out are switched off.
const LampStateSchema = SignalTowerStateSchema.partial().strict();

const InstanceSchema = z.strictObject({
  name: z.string().min(1),
  url: z.url(),
  headers: z.record(z.string(), z.string()).default({}),
});

const ThresholdSchema = z.strictObject({
  minPercent: z.number().min(0).max(100),
  state: LampStateSchema,
});

export const GatusConfigSchema = z.strictObject({
  pollIntervalSeconds: z.number().positive().default(30),
  requestTimeoutSeconds: z.number().positive().default(5),
  manualPauseMinutes: z.number().min(0).default(10),
  instances: z.array(InstanceSchema).min(1),
  thresholds: z
    .array(ThresholdSchema)
    .min(1)
    .refine(
      (rules) => rules.every((rule, i) => i === 0 || rule.minPercent < rules[i - 1].minPercent),
      'thresholds must be sorted by minPercent, highest first, without duplicates',
    )
    .refine(
      (rules) => rules.at(-1)?.minPercent === 0,
      'the last threshold needs minPercent: 0, so that one always matches',
    ),
  onError: z.strictObject({ state: LampStateSchema }),
});

export type GatusConfig = z.infer<typeof GatusConfigSchema>;
export type GatusInstance = GatusConfig['instances'][number];
export type Threshold = GatusConfig['thresholds'][number];
