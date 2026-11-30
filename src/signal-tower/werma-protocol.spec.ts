import {
  checkWriteReply,
  isReadReply,
  isWriteReply,
  parseReadReply,
  toCommand,
} from './werma-protocol.js';

describe('toCommand', () => {
  it('writes one digit per level from the bottom (green) to the top (red)', () => {
    expect(toCommand({ green: 'on', yellow: 'blink', red: 'off' })).toBe(
      'WR12000\r\n',
    );
    expect(
      toCommand({ green: 'off', yellow: 'off', red: 'blink-alternate' }),
    ).toBe('WR00300\r\n');
  });
});

describe('parseReadReply', () => {
  it('reads the same digit order as toCommand writes', () => {
    expect(parseReadReply('12300')).toEqual({
      green: 'on',
      yellow: 'blink',
      red: 'blink-alternate',
    });
  });

  it('rejects errors and unknown codes', () => {
    expect(() => parseReadReply('Command Error')).toThrow();
    expect(() => parseReadReply('19000')).toThrow();
  });
});

describe('reply matching', () => {
  it('tells write and read answers apart', () => {
    expect(isWriteReply('OK')).toBe(true);
    expect(isWriteReply('12000')).toBe(false);
    expect(isReadReply('12000')).toBe(true);
    expect(isReadReply('OK')).toBe(false);
    expect(isReadReply('Command Error')).toBe(true);
    expect(() => checkWriteReply('Command Error')).toThrow();
  });
});
