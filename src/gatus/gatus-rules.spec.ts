import { pickThreshold, toFullState, upPercent } from './gatus-rules.js';

const thresholds = [
  { minPercent: 100, state: { green: 'on' as const } },
  { minPercent: 90, state: { yellow: 'on' as const } },
  { minPercent: 0, state: { red: 'blink' as const } },
];

describe('upPercent', () => {
  it('sums all monitors of all instances', () => {
    expect(
      upPercent([
        { up: 9, total: 10 },
        { up: 0, total: 0 },
        { up: 1, total: 10 },
      ]),
    ).toEqual({ up: 10, total: 20, percent: 50 });
  });

  it('is null without any monitor', () => {
    expect(upPercent([{ up: 0, total: 0 }]).percent).toBeNull();
    expect(upPercent([]).percent).toBeNull();
  });
});

describe('pickThreshold', () => {
  it.each([
    [100, 100],
    [99.9, 90],
    [90, 90],
    [89.9, 0],
    [0, 0],
  ])('%s %% matches the %s %% rule', (percent, minPercent) => {
    expect(pickThreshold(percent, thresholds).minPercent).toBe(minPercent);
  });
});

describe('toFullState', () => {
  it('switches off the colors a rule leaves out', () => {
    expect(toFullState({ yellow: 'blink' })).toEqual({
      red: 'off',
      yellow: 'blink',
      green: 'off',
    });
  });
});
