import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import { AdminConfigSchema } from '../auth/admin-config.js';
import { GatusConfigSchema } from '../gatus/gatus-config.js';
import { SignalTowerConfigSchema } from '../signal-tower/signal-tower-config.js';
import { WebhooksConfigSchema } from '../webhooks/webhooks-config.js';

export const ServerConfigSchema = z.strictObject({
  port: z.int().min(0).max(65535).default(3000),
});

export const AppConfigSchema = z.strictObject({
  server: ServerConfigSchema.prefault({}),
  signalTower: SignalTowerConfigSchema.prefault({}),
  statusPages: z.strictObject({ gatus: GatusConfigSchema.optional() }).optional(),
  webhooks: WebhooksConfigSchema.prefault({}),
  admin: AdminConfigSchema.optional(),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;

export const configFile = () => process.env.CONFIG_FILE ?? 'config.yaml';

// Replaces `${VAR}` in every string value with the environment variable.
export const substituteEnv = (value: unknown, env = process.env): unknown => {
  if (typeof value === 'string') {
    return value.replace(/\$\{(\w+)\}/g, (_, name: string) => {
      const replacement = env[name];
      if (replacement === undefined) {
        throw new Error(`Environment variable ${name} is not set`);
      }
      return replacement;
    });
  }
  if (Array.isArray(value)) return value.map((item) => substituteEnv(item, env));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, substituteEnv(item, env)]),
    );
  }
  return value;
};

// Parses and validates the YAML text
export const parseConfiguration = (text: string, env = process.env): AppConfig => {
  const result = AppConfigSchema.safeParse(substituteEnv(parse(text) ?? {}, env));
  if (!result.success) {
    throw new Error(`Invalid ${configFile()}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
};

export const loadConfiguration = (path = configFile(), env = process.env): AppConfig => {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return parseConfiguration('', env);
    throw error;
  }
  return parseConfiguration(text, env);
};

export default (): AppConfig => loadConfiguration();
