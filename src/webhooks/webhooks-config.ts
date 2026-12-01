import { z } from 'zod';
import { LampStateSchema } from '../signal-tower/signal-tower.types.js';

export const WEBHOOK_LIMITS = {
  events: 50,
  nameLength: 50,
  tokenMinLength: 32,
  tokenMaxLength: 128,
} as const;

// Part of the URL, so only characters that need no encoding.
export const EventNameSchema = z
  .string()
  .max(WEBHOOK_LIMITS.nameLength)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'lower-case letters, digits, "-" and "_", e.g. "deploy-failed"');

const TOKEN = new RegExp(
  `^[A-Za-z0-9_-]{${WEBHOOK_LIMITS.tokenMinLength},${WEBHOOK_LIMITS.tokenMaxLength}}$`,
);
// "${VAR}" only matches the raw text of config.yaml (GET/PUT /config). The server itself reads the
// file with the variable already replaced, so the token from the environment has to match TOKEN.
const PLACEHOLDER = /^\$\{\w+\}$/;

export const WebhookTokenSchema = z
  .string()
  .refine(
    (token) => TOKEN.test(token) || PLACEHOLDER.test(token),
    `${WEBHOOK_LIMITS.tokenMinLength} to ${WEBHOOK_LIMITS.tokenMaxLength} characters of A-Z, a-z, 0-9, "-" and "_"`,
  )
  .meta({
    description: 'Part of the webhook URL, anyone who knows it can trigger the event',
  });

export const WebhookEventSchema = z
  .strictObject({
    name: EventNameSchema,
    token: WebhookTokenSchema,
    state: LampStateSchema,
  })
  .meta({ id: 'WebhookEvent' });

export const WebhooksConfigSchema = z
  .strictObject({
    // POST /signal-tower/events/<name>/<token> switches the lamp to `state`.
    events: z
      .array(WebhookEventSchema)
      .max(WEBHOOK_LIMITS.events)
      .refine(
        (events) => new Set(events.map(({ name }) => name)).size === events.length,
        'event names must be unique',
      )
      .default([]),
  })
  .meta({ id: 'WebhooksConfig' });

export type WebhooksConfig = z.infer<typeof WebhooksConfigSchema>;
export type WebhookEvent = WebhooksConfig['events'][number];
