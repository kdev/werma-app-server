import { z } from 'zod';

const SimulatorConfigSchema = z.strictObject({
  failure: z.enum(['none', 'timeout', 'error']).default('none'),
  failureRate: z.number().min(0).max(1).default(1),
  latencyMs: z.int().min(0).default(0),
  echo: z.boolean().default(false),
});

export const SignalTowerConfigSchema = z.strictObject({
  // "simulator" uses device-simulator.ts.
  serialPort: z.string().min(1).default('COM5'),
  pollIntervalSeconds: z.number().positive().default(5),
  // Only used with serialPort: simulator.
  simulator: SimulatorConfigSchema.prefault({}),
});

export type SignalTowerConfig = z.infer<typeof SignalTowerConfigSchema>;
export type SimulatorConfig = SignalTowerConfig['simulator'];
