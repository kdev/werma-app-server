import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfiguration, parseConfiguration } from './configuration.js';

const valid = `
gatus:
  instances:
    - name: home
      url: http://localhost:8080
      headers:
        Authorization: Bearer \${TOKEN}
  thresholds:
    - minPercent: 90
      state: { green: on }
    - minPercent: 0
      state: { red: blink }
  onError:
    state: { yellow: blink }
`;

describe('parseConfiguration', () => {
  it('reads a valid config with defaults and replaces ${VAR}', () => {
    const { gatus } = parseConfiguration(valid, { TOKEN: 'secret' });
    expect(gatus?.pollIntervalSeconds).toBe(30);
    expect(gatus?.manualPauseMinutes).toBe(10);
    expect(gatus?.instances[0].headers).toEqual({ Authorization: 'Bearer secret' });
    expect(gatus?.thresholds[1].state).toEqual({ red: 'blink' });
  });

  it('treats an empty file or a missing section as off', () => {
    expect(parseConfiguration('')).toEqual({});
    expect(parseConfiguration('# nothing yet')).toEqual({});
  });

  it('ignores ${VAR} in comments', () => {
    expect(() => parseConfiguration(`# \${UNSET}\n${valid}`, { TOKEN: 'x' })).not.toThrow();
  });

  it('fails on a missing environment variable', () => {
    expect(() => parseConfiguration(valid, {})).toThrow('TOKEN is not set');
  });

  it('accepts the shipped example', () => {
    expect(
      loadConfiguration('config.example.yaml', { GATUS_WORK_AUTH: 'x' }).gatus,
    ).toBeDefined();
  });

  it.each([
    [
      'unsorted thresholds',
      valid.replace(
        '- minPercent: 90',
        '- minPercent: 50\n      state: { yellow: on }\n    - minPercent: 90',
      ),
      'sorted by minPercent',
    ],
    ['a negative minPercent', valid.replace('minPercent: 90', 'minPercent: -1'), 'minPercent'],
    [
      'no 0 % rule',
      valid.replace('minPercent: 0', 'minPercent: 50'),
      'the last threshold needs minPercent: 0',
    ],
    ['an unknown color', valid.replace('green: on', 'blue: on'), 'blue'],
    ['an unknown mode', valid.replace('green: on', 'green: dim'), 'green'],
    [
      'no instances',
      valid.replace(/instances:[\s\S]*?thresholds:/, 'instances: []\n  thresholds:'),
      'instances',
    ],
    ['an unknown section', `${valid}\nfoo: 1\n`, 'foo'],
  ])('rejects %s', (_, text, message) => {
    expect(() => parseConfiguration(text, { TOKEN: 'x' })).toThrow(message);
  });
});

describe('loadConfiguration', () => {
  it('returns an empty config if the file does not exist', () => {
    expect(loadConfiguration('does-not-exist.yaml')).toEqual({});
  });

  it('loads a file', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'config-')), 'config.yaml');
    await writeFile(path, valid);
    expect(loadConfiguration(path, { TOKEN: 'x' }).gatus?.instances).toHaveLength(1);
  });
});
