import { REPLY_TIMEOUT_MS, SerialQueue } from './serial-queue.js';

const createPort = () => {
  const port = {
    written: [] as string[],
    listener: (_line: string) => {},
    write: (data: string) => port.written.push(data),
    onLine: (listener: (line: string) => void) => (port.listener = listener),
  };
  return port;
};
const any = () => true;

describe('SerialQueue', () => {
  afterEach(() => vi.useRealTimers());

  it('runs one request at a time and pairs each answer with its command', async () => {
    const port = createPort();
    const queue = new SerialQueue(port);

    const first = queue.run((request) => request('A', any));
    const second = queue.run((request) => request('B', any));
    await Promise.resolve();
    expect(port.written).toEqual(['A']); // B waits until A is answered
    expect(queue.idle).toBe(false);

    port.listener('answer A\r');
    await expect(first).resolves.toBe('answer A');
    await vi.waitFor(() => expect(port.written).toEqual(['A', 'B']));

    port.listener('answer B');
    await expect(second).resolves.toBe('answer B');
    expect(queue.idle).toBe(true);
  });

  it('ignores lines that are not an answer to the current command', async () => {
    const port = createPort();
    const queue = new SerialQueue(port);
    const reply = queue.run((request) => request('RD', (l) => l === '12000'));
    await Promise.resolve();

    port.listener('RD');
    port.listener('12000');
    await expect(reply).resolves.toBe('12000');
  });

  it('times out and continues with the next task', async () => {
    vi.useFakeTimers();
    const port = createPort();
    const queue = new SerialQueue(port);

    const lost = queue.run((request) => request('A', any));
    const next = queue.run((request) => request('B', any));
    const lostCheck = expect(lost).rejects.toThrow('No answer');
    await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS);
    await lostCheck;

    port.listener('answer B');
    await expect(next).resolves.toBe('answer B');
  });
});
