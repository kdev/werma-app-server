import { DeviceSimulator } from './device-simulator.js';
import { REPLY_TIMEOUT_MS, SerialQueue } from './serial-queue.js';
import {
  isReadReply,
  isWriteReply,
  READ_COMMAND,
  toCommand,
} from './werma-protocol.js';

const ask = (simulator: DeviceSimulator, command: string) =>
  new Promise<string>((resolve) => {
    simulator.onLine((line) => resolve(line.trim()));
    simulator.write(command);
  });

describe('DeviceSimulator', () => {
  afterEach(() => vi.useRealTimers());

  it('stores WR digits and reports them on RD', async () => {
    const simulator = new DeviceSimulator();
    const write = toCommand({ green: 'on', yellow: 'blink', red: 'off' });
    expect(await ask(simulator, write)).toBe('OK');
    expect(await ask(new DeviceSimulator(), READ_COMMAND)).toBe('00000');
    expect(await ask(simulator, READ_COMMAND)).toBe('12000');
  });

  it('rejects unknown commands and invalid digits', async () => {
    const simulator = new DeviceSimulator();
    expect(await ask(simulator, 'XX\r\n')).toBe('Command Error');
    expect(await ask(simulator, 'WR19000\r\n')).toBe('Command Error');
    expect(simulator.digits).toBe('00000');
  });

  it('answers every command with an error in "error" mode', async () => {
    const simulator = new DeviceSimulator({ failure: 'error' });
    expect(await ask(simulator, 'WR10000\r\n')).toBe('Command Error');
    expect(simulator.digits).toBe('00000');
  });

  it('works with the SerialQueue, including echo and latency', async () => {
    const queue = new SerialQueue(
      new DeviceSimulator({ echo: true, latencyMs: 20 }),
    );
    await expect(
      queue.run((request) => request('WR30000\r\n', isWriteReply)),
    ).resolves.toBe('OK');
    await expect(
      queue.run((request) => request(READ_COMMAND, isReadReply)),
    ).resolves.toBe('30000');
  });

  it('stays silent in "timeout" mode', async () => {
    vi.useFakeTimers();
    const queue = new SerialQueue(new DeviceSimulator({ failure: 'timeout' }));
    const reply = queue.run((request) => request(READ_COMMAND, isReadReply));
    const check = expect(reply).rejects.toThrow('No answer');
    await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS);
    await check;
  });

  it('fails only a share of the commands with failureRate', async () => {
    const random = vi.spyOn(Math, 'random');
    const simulator = new DeviceSimulator({
      failure: 'error',
      failureRate: 0.5,
    });
    random.mockReturnValueOnce(0.7);
    expect(await ask(simulator, READ_COMMAND)).toBe('00000');
    random.mockReturnValueOnce(0.2);
    expect(await ask(simulator, READ_COMMAND)).toBe('Command Error');
    random.mockRestore();
  });

  it('is configured from the environment', () => {
    const simulator = DeviceSimulator.fromEnv({
      SIMULATOR_FAILURE: 'timeout',
      SIMULATOR_FAILURE_RATE: '0.25',
      SIMULATOR_LATENCY_MS: '100',
      SIMULATOR_ECHO: 'true',
    });
    expect(simulator).toMatchObject({
      failure: 'timeout',
      failureRate: 0.25,
      latencyMs: 100,
      echo: true,
    });
    expect(() => DeviceSimulator.fromEnv({ SIMULATOR_FAILURE: 'x' })).toThrow();
  });
});
