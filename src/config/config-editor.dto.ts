import { z } from 'zod';
import { GatusConfigUpdateSchema, GatusConfigViewSchema } from '../gatus/gatus-config.dto.js';
import { SignalTowerConfigSchema } from '../signal-tower/signal-tower-config.js';
import { WebhooksConfigSchema } from '../webhooks/webhooks-config.js';
import { ServerConfigSchema } from './configuration.js';

export const ConfigViewSchema = z
  .object({
    server: ServerConfigSchema,
    signalTower: SignalTowerConfigSchema,
    statusPages: z.object({
      gatus: GatusConfigViewSchema.nullable().meta({
        description: 'null if config.yaml has no "statusPages.gatus" section, Gatus control is off',
      }),
    }),
    // With the tokens: the settings page shows the webhook URLs to the admin, like Discord does.
    webhooks: WebhooksConfigSchema,
  })
  .meta({ id: 'ConfigView' });
export type ConfigView = z.infer<typeof ConfigViewSchema>;

export const ConfigResponseSchema = z
  .object({
    version: z.string().meta({
      description: 'Send it back with PUT, it changes with every edit of config.yaml',
    }),
    config: ConfigViewSchema,
    fileOnly: z.array(z.string()).meta({
      description: 'Settings only editable in config.yaml itself. This API never sends or accepts them.',
    }),
    pendingRestart: z.array(z.string()).meta({
      description: 'Saved settings the server only uses after a restart, e.g. "server.port"',
    }),
  })
  .meta({ id: 'ConfigResponse' });
export type ConfigResponse = z.infer<typeof ConfigResponseSchema>;

// Replaces the whole editable config, so every section is required.
export const ConfigUpdateSchema = z
  .strictObject({
    server: ServerConfigSchema,
    signalTower: SignalTowerConfigSchema,
    statusPages: z.strictObject({
      gatus: GatusConfigUpdateSchema.nullable().meta({
        description: 'null removes the section and turns Gatus control off',
      }),
    }),
    webhooks: WebhooksConfigSchema,
  })
  .meta({ id: 'ConfigUpdate' });
export type ConfigUpdate = z.infer<typeof ConfigUpdateSchema>;

export const ConfigPutSchema = z
  .strictObject({
    version: z.string().min(1),
    config: ConfigUpdateSchema,
  })
  .meta({ id: 'ConfigPut' });
export type ConfigPut = z.infer<typeof ConfigPutSchema>;
