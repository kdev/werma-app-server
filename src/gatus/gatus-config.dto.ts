import { z } from 'zod';
import { LampStateSchema } from '../signal-tower/signal-tower.types.js';
import {
  GatusConfigSchema,
  HeaderNameSchema,
  HeaderValueSchema,
  InstanceNameSchema,
  InstanceUrlSchema,
  LIMITS,
  ThresholdSchema,
} from './gatus-config.js';

const StoredHeaderSchema = z
  .object({
    name: z.string(),
    fromEnv: z.boolean().meta({
      description: 'The stored value uses a ${VAR} from the environment',
    }),
  })
  .meta({ id: 'GatusStoredHeader' });

export const GatusConfigViewSchema = z
  .object({
    pollIntervalSeconds: z.number(),
    requestTimeoutSeconds: z.number(),
    manualPauseMinutes: z.number(),
    instances: z.array(
      z.object({
        name: z.string(),
        url: z.string(),
        headers: z.array(StoredHeaderSchema),
      }),
    ),
    thresholds: z.array(ThresholdSchema),
    onError: z.object({ state: LampStateSchema }),
  })
  .meta({ id: 'GatusConfigView' });
export type GatusConfigView = z.infer<typeof GatusConfigViewSchema>;

const UpdateHeaderSchema = z
  .strictObject({
    name: HeaderNameSchema,
    value: HeaderValueSchema.optional().meta({
      description:
        'Leave out to keep the stored value. Only possible while the URL stays on the same server.',
    }),
  })
  .meta({ id: 'GatusHeaderUpdate' });

const UpdateInstanceSchema = z
  .strictObject({
    previousName: z.string().optional().meta({
      description: 'Name the instance had in GET, to keep its stored header values after a rename',
    }),
    name: InstanceNameSchema,
    url: InstanceUrlSchema,
    headers: z
      .array(UpdateHeaderSchema)
      .max(LIMITS.headers)
      .refine(
        (headers) => new Set(headers.map(({ name }) => name.toLowerCase())).size === headers.length,
        'header names must be unique',
      )
      .default([]),
  })
  .meta({ id: 'GatusInstanceUpdate' });

// allowedHosts is left out (see FILE_ONLY in src/config/config-editor.ts): sending it is an error.
export const GatusConfigUpdateSchema = GatusConfigSchema.omit({ allowedHosts: true })
  .extend({
    instances: z
      .array(UpdateInstanceSchema)
      .min(1)
      .max(LIMITS.instances)
      .refine(
        (instances) => new Set(instances.map(({ name }) => name)).size === instances.length,
        'instance names must be unique',
      ),
  })
  .meta({ id: 'GatusConfigUpdate' });
export type GatusConfigUpdate = z.infer<typeof GatusConfigUpdateSchema>;
