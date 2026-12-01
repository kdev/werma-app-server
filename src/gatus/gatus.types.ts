import { z } from 'zod';
import { SignalTowerStateSchema } from '../signal-tower/signal-tower.types.js';

export const GatusStatusSchema = z
  .object({
    enabled: z.boolean().meta({ description: 'false if no config.yaml was found' }),
    lastCheck: z.iso.datetime().nullable(),
    up: z.number().int(),
    total: z.number().int(),
    percent: z.number().nullable().meta({ description: 'null if no monitor has a result' }),
    matched: z
      .union([z.number(), z.literal('error')])
      .nullable()
      .meta({ description: 'minPercent of the matching threshold, or "error" for onError' }),
    state: SignalTowerStateSchema.nullable().meta({
      description: 'Lamp state from the config for the matched rule or onError, null before the first check',
    }),
    errors: z.array(z.string()),
    pausedUntil: z.iso
      .datetime()
      .nullable()
      .meta({ description: 'Gatus does not switch the lamp until then, after a manual change' }),
  })
  .meta({ id: 'GatusStatus' });
export type GatusStatus = z.infer<typeof GatusStatusSchema>;
