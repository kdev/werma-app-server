import type { Mode, SignalTowerState } from './signal-tower.types.js';

export const BAUD_RATE = 9600;

const MODE_CODES = { off: 0, on: 1, blink: 2, 'blink-alternate': 3 } as const;
const CODE_MODES = Object.fromEntries(
  Object.entries(MODE_CODES).map(([mode, code]) => [String(code), mode]),
) as Record<string, Mode | undefined>;

const isError = (line: string) => /error/i.test(line);

export const toCommand = ({ green, yellow, red }: SignalTowerState): string =>
  `WR${MODE_CODES[green]}${MODE_CODES[yellow]}${MODE_CODES[red]}00\r\n`;

export const READ_COMMAND = 'RD\r\n';

export const isWriteReply = (line: string) => line === 'OK' || isError(line);
export const isReadReply = (line: string) => /\d{5}/.test(line) || isError(line);

export function checkWriteReply(line: string): void {
  if (line !== 'OK') throw new Error(`Device rejected the command: ${line}`);
}

// Turns the answer to READ_COMMAND, into a state.
export function parseReadReply(line: string): SignalTowerState {
  const [green, yellow, red] = (/\d{5}/.exec(line)?.[0] ?? '')
    .split('')
    .map((digit) => CODE_MODES[digit]);
  if (!green || !yellow || !red) {
    throw new Error(`Unexpected answer to RD: ${line}`);
  }
  return { green, yellow, red };
}
