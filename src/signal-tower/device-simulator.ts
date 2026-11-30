import type { SerialLine } from './serial-queue.js';

// "timeout": the device stays silent, "error": it answers every command with an error.
export type FailureMode = 'none' | 'timeout' | 'error';

export interface SimulatorOptions {
  failure?: FailureMode;
  failureRate?: number;
  latencyMs?: number;
  echo?: boolean;
}

const ERROR_REPLY = 'Command Error';

// Fake signal lamp
export class DeviceSimulator implements SerialLine {
  digits = '00000';
  failure: FailureMode;
  failureRate: number;
  latencyMs: number;
  echo: boolean;
  private readonly listeners: ((line: string) => void)[] = [];

  constructor(options: SimulatorOptions = {}) {
    this.failure = options.failure ?? 'none';
    this.failureRate = options.failureRate ?? 1;
    this.latencyMs = options.latencyMs ?? 0;
    this.echo = options.echo ?? false;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): DeviceSimulator {
    const failure = env.SIMULATOR_FAILURE ?? 'none';
    if (!['none', 'timeout', 'error'].includes(failure)) {
      throw new Error(
        `SIMULATOR_FAILURE must be none, timeout or error, got "${failure}"`,
      );
    }
    return new DeviceSimulator({
      failure: failure as FailureMode,
      failureRate: Number(env.SIMULATOR_FAILURE_RATE ?? 1),
      latencyMs: Number(env.SIMULATOR_LATENCY_MS ?? 0),
      echo: env.SIMULATOR_ECHO === 'true',
    });
  }

  onLine(listener: (line: string) => void): void {
    this.listeners.push(listener);
  }

  write(data: string): void {
    const command = data.trim();
    const failing = this.failure !== 'none' && Math.random() < this.failureRate;
    if (failing && this.failure === 'timeout') return;

    setTimeout(() => {
      if (this.echo) this.send(command);
      this.send(failing ? ERROR_REPLY : this.answer(command));
    }, this.latencyMs);
  }

  private answer(command: string): string {
    if (command === 'RD') return this.digits;
    const write = /^WR([0-3]{3}00)$/.exec(command);
    if (!write) return ERROR_REPLY;
    this.digits = write[1];
    return 'OK';
  }

  private send(line: string) {
    for (const listener of this.listeners) listener(`${line}\r`);
  }
}
