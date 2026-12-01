import { z } from 'zod';

// The `id`s name the schemas in the generated OpenAPI document (src/openapi.ts).
export const ColorSchema = z
  .enum(['red', 'yellow', 'green'])
  .meta({ id: 'Color' });
// "blink-alternate" blinks in the opposite phase to "blink".
export const ModeSchema = z
  .enum(['off', 'on', 'blink', 'blink-alternate'])
  .meta({ id: 'Mode' });

export const COLORS = ColorSchema.options;
export const MODES = ModeSchema.options;

export type Color = z.infer<typeof ColorSchema>;
export type Mode = z.infer<typeof ModeSchema>;

const perColor = <T>(value: T) =>
  Object.fromEntries(COLORS.map((color) => [color, value])) as Record<Color, T>;

export const SignalTowerStateSchema = z
  .object(perColor(ModeSchema))
  .meta({ id: 'SignalTowerState' });
export type SignalTowerState = z.infer<typeof SignalTowerStateSchema>;

// A lamp state in config.yaml: colors left out are switched off (see toFullState).
export const LampStateSchema = SignalTowerStateSchema.partial().strict().meta({ id: 'LampState' });
export type LampState = z.infer<typeof LampStateSchema>;

// Body of POST /signal-tower, body { "red": "on", "green": "blink" }
export const ChangesSchema = SignalTowerStateSchema.partial()
  .strict()
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'At least one color is required, e.g. { "red": "on" }',
    when: ({ issues }) => issues.length === 0,
  })
  .meta({ id: 'Changes' });
export type Changes = z.infer<typeof ChangesSchema>;

// Response of OPTIONS /signal-tower
export const SignalTowerOptionsSchema = z
  .object({ colors: z.array(ColorSchema), modes: z.array(ModeSchema) })
  .meta({ id: 'SignalTowerOptions' });
export type SignalTowerOptions = z.infer<typeof SignalTowerOptionsSchema>;

export const ErrorResponseSchema = z
  .object({
    statusCode: z.number().int(),
    message: z.union([z.string(), z.array(z.string())]),
    error: z.string().optional(),
  })
  .meta({ id: 'ErrorResponse' });

export const INITIAL_STATE: SignalTowerState = perColor('off');

export const toFullState = (state: LampState): SignalTowerState => ({
  ...INITIAL_STATE,
  ...state,
});
