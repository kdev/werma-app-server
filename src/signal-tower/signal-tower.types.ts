import { z } from 'zod';

export const ColorSchema = z.enum(['red', 'yellow', 'green']);
// "blink-alternate" blinks in the opposite phase to "blink".
export const ModeSchema = z.enum(['off', 'on', 'blink', 'blink-alternate']);

export const COLORS = ColorSchema.options;
export const MODES = ModeSchema.options;

export type Color = z.infer<typeof ColorSchema>;
export type Mode = z.infer<typeof ModeSchema>;
export type SignalTowerState = Record<Color, Mode>;

// Body of POST /signal-tower, body { "red": "on", "green": "blink" }
export const ChangesSchema = z
  .partialRecord(ColorSchema, ModeSchema)
  .refine((changes) => Object.keys(changes).length > 0, {
    message: 'At least one color is required, e.g. { "red": "on" }',
    when: ({ issues }) => issues.length === 0,
  });
export type Changes = z.infer<typeof ChangesSchema>;

export const INITIAL_STATE: SignalTowerState = {
  red: 'off',
  yellow: 'off',
  green: 'off',
};
