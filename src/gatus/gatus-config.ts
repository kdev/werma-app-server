import { z } from 'zod';
import { SignalTowerStateSchema } from '../signal-tower/signal-tower.types.js';

// Limits for the config; prevents API "spam"
export const LIMITS = {
  instances: 20,
  headers: 10,
  thresholds: 10,
  nameLength: 50,
  urlLength: 2000,
  headerValueLength: 4000,
} as const;

// Colors left out are switched off.
export const LampStateSchema = SignalTowerStateSchema.partial().strict().meta({ id: 'LampState' });

export const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
// oxlint-disable-next-line no-control-regex
const HEADER_VALUE = /^[^\x00-\x08\x0a-\x1f\x7f]*$/;

export const InstanceNameSchema = z.string().min(1).max(LIMITS.nameLength);

export const InstanceUrlSchema = z
  .url({ protocol: /^https?$/ })
  .max(LIMITS.urlLength)
  .refine((url) => {
    const { username, password } = new URL(url);
    return username === '' && password === '';
  }, 'no credentials in the URL, use headers instead');

export const HeaderNameSchema = z.string().regex(HEADER_NAME, 'invalid header name').max(100);
export const HeaderValueSchema = z
  .string()
  .max(LIMITS.headerValueLength)
  .regex(HEADER_VALUE, 'control characters are not allowed');

const HeadersSchema = z.record(z.string(), HeaderValueSchema).superRefine((headers, ctx) => {
  const names = Object.keys(headers);
  if (names.length > LIMITS.headers) {
    ctx.addIssue({
      code: 'custom',
      message: `at most ${LIMITS.headers} headers`,
    });
  }
  for (const name of names) {
    if (!HeaderNameSchema.safeParse(name).success) {
      ctx.addIssue({
        code: 'custom',
        message: 'invalid header name',
        path: [name],
      });
    }
  }
});

const InstanceSchema = z.strictObject({
  name: InstanceNameSchema,
  url: InstanceUrlSchema,
  headers: HeadersSchema.default({}),
});

const AllowedHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(\*\.)?[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$/, 'a host like "status.example.com" or "*.lan"')
  .max(253);

export const ThresholdSchema = z
  .strictObject({
    minPercent: z.number().min(0).max(100),
    state: LampStateSchema,
  })
  .meta({ id: 'Threshold' });

export const GatusConfigSchema = z.strictObject({
  pollIntervalSeconds: z.number().min(5).max(3600).default(30),
  requestTimeoutSeconds: z.number().positive().max(60).default(5),
  manualPauseMinutes: z.number().min(0).max(1440).default(10),
  instances: z
    .array(InstanceSchema)
    .min(1)
    .max(LIMITS.instances)
    .refine(
      (instances) => new Set(instances.map(({ name }) => name)).size === instances.length,
      'instance names must be unique',
    ),
  thresholds: z
    .array(ThresholdSchema)
    .min(1)
    .max(LIMITS.thresholds)
    .refine(
      (rules) => rules.every((rule, i) => i === 0 || rule.minPercent < rules[i - 1].minPercent),
      'thresholds must be sorted by minPercent, highest first, without duplicates',
    )
    .refine(
      (rules) => rules.at(-1)?.minPercent === 0,
      'the last threshold needs minPercent: 0, so that one always matches',
    ),
  onError: z.strictObject({ state: LampStateSchema }),
  // Only set in config.yaml: the editor keeps it as it is and accepts new URLs only on these hosts.
  allowedHosts: z.array(AllowedHostSchema).max(50).optional(),
});

export type GatusConfig = z.infer<typeof GatusConfigSchema>;
export type GatusInstance = GatusConfig['instances'][number];
export type Threshold = GatusConfig['thresholds'][number];
