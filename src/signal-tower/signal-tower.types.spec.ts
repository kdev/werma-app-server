import { toFullState } from './signal-tower.types.js';

describe('toFullState', () => {
  it('switches off the colors a lamp state leaves out', () => {
    expect(toFullState({ yellow: 'blink' })).toEqual({
      red: 'off',
      yellow: 'blink',
      green: 'off',
    });
  });
});
