import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfiguration, parseConfiguration, substituteEnv } from './configuration.js';

const valid = `
statusPages:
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
    const gatus = parseConfiguration(valid, { TOKEN: 'secret' }).statusPages?.gatus;
    expect(gatus?.pollIntervalSeconds).toBe(30);
    expect(gatus?.manualPauseMinutes).toBe(10);
    expect(gatus?.instances[0].headers).toEqual({
      Authorization: 'Bearer secret',
    });
    expect(gatus?.thresholds[1].state).toEqual({ red: 'blink' });
  });

  it('uses the defaults for an empty file and turns a missing statusPages.gatus section off', () => {
    const defaults = {
      server: { port: 3000 },
      signalTower: {
        serialPort: 'COM5',
        pollIntervalSeconds: 5,
        simulator: {
          failure: 'none',
          failureRate: 1,
          latencyMs: 0,
          echo: false,
        },
      },
      webhooks: { events: [] },
    };
    expect(parseConfiguration('')).toEqual(defaults);
    expect(parseConfiguration('# nothing yet')).toEqual(defaults);
  });

  it('reads the server and signalTower sections', () => {
    const config = parseConfiguration(`
server: { port: 8080 }
signalTower:
  serialPort: simulator
  pollIntervalSeconds: 0.5
  simulator: { failure: timeout, latencyMs: 100 }
`);
    expect(config.server.port).toBe(8080);
    expect(config.signalTower).toMatchObject({
      serialPort: 'simulator',
      pollIntervalSeconds: 0.5,
      simulator: {
        failure: 'timeout',
        failureRate: 1,
        latencyMs: 100,
        echo: false,
      },
    });
  });

  it('ignores ${VAR} in comments', () => {
    expect(() => parseConfiguration(`# \${UNSET}\n${valid}`, { TOKEN: 'x' })).not.toThrow();
  });

  it('fails with a readable message on broken YAML', () => {
    expect(() => parseConfiguration('server: [port: 1')).toThrow(/flow sequence|Missing/i);
  });

  it('fails on a missing environment variable', () => {
    expect(() => parseConfiguration(valid, {})).toThrow('TOKEN is not set');
  });

  it('reads webhook events, the token also from the environment', () => {
    const token = 'a'.repeat(32);
    const { webhooks } = parseConfiguration(
      `
webhooks:
  events:
    - { name: deploy-failed, token: ${token}, state: { red: blink } }
    - { name: build_ok, token: "\${HOOK}", state: {} }
`,
      { HOOK: 'b'.repeat(128) },
    );
    expect(webhooks.events).toEqual([
      { name: 'deploy-failed', token, state: { red: 'blink' } },
      { name: 'build_ok', token: 'b'.repeat(128), state: {} },
    ]);
  });

  it('accepts the shipped example', () => {
    expect(
      loadConfiguration('config.example.yaml', { GATUS_WORK_AUTH: 'x' }).statusPages?.gatus,
    ).toBeDefined();
  });

  it.each([
    [
      'unsorted thresholds',
      valid.replace(
        '- minPercent: 90',
        '- minPercent: 50\n        state: { yellow: on }\n      - minPercent: 90',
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
      valid.replace(/instances:[\s\S]*?thresholds:/, 'instances: []\n    thresholds:'),
      'instances',
    ],
    ['an unknown section', `${valid}\nfoo: 1\n`, 'foo'],
    ['a text poll interval', 'signalTower: { pollIntervalSeconds: abc }', 'pollIntervalSeconds'],
    ['a zero poll interval', 'signalTower: { pollIntervalSeconds: 0 }', 'pollIntervalSeconds'],
    ['a failure rate above 1', 'signalTower: { simulator: { failureRate: 2 } }', 'failureRate'],
    ['a fractional latency', 'signalTower: { simulator: { latencyMs: 1.5 } }', 'latencyMs'],
    ['an unknown failure mode', 'signalTower: { simulator: { failure: x } }', 'failure'],
    ['an invalid port', 'server: { port: 70000 }', 'port'],
    ['an unknown status page', 'statusPages: { uptimeKuma: {} }', 'uptimeKuma'],
    ['gatus at the top level', 'gatus: {}', 'gatus'],
    [
      'a Gatus poll interval below 5 s',
      valid.replace('instances:', 'pollIntervalSeconds: 1\n    instances:'),
      'pollIntervalSeconds',
    ],
    [
      'a request timeout above 60 s',
      valid.replace('instances:', 'requestTimeoutSeconds: 61\n    instances:'),
      'requestTimeoutSeconds',
    ],
    [
      'duplicate instance names',
      valid.replace('thresholds:', '  - { name: home, url: http://other }\n    thresholds:'),
      'unique',
    ],
    ['a non-http URL', valid.replace('http://localhost:8080', 'file:///etc/passwd'), 'url'],
    [
      'credentials in the URL',
      valid.replace('http://localhost:8080', 'http://user:pw@localhost:8080'),
      'no credentials in the URL',
    ],
    [
      'an invalid header name',
      valid.replace('Authorization:', '"Bad Header":'),
      'invalid header name',
    ],
    [
      'a header value with a line break',
      valid.replace('Bearer ${TOKEN}', '"a\\r\\nX-Evil: 1"'),
      'control characters',
    ],
    ...(
      [
        ['an upper-case event name', `{ name: Deploy, token: ${'a'.repeat(32)}, state: {} }`, 'name'],
        ['an event name with a slash', `{ name: a/b, token: ${'a'.repeat(32)}, state: {} }`, 'name'],
        ['a short token', `{ name: deploy, token: ${'a'.repeat(31)}, state: {} }`, 'token'],
        ['a token with a slash', `{ name: deploy, token: ${'a'.repeat(31)}/, state: {} }`, 'token'],
        ['a short token from ${VAR}', '{ name: deploy, token: "${TOKEN}", state: {} }', 'token'],
        ['an event without state', `{ name: deploy, token: ${'a'.repeat(32)} }`, 'state'],
        [
          'duplicate event names',
          `{ name: deploy, token: ${'a'.repeat(32)}, state: {} }\n    - { name: deploy, token: ${'b'.repeat(32)}, state: {} }`,
          'event names must be unique',
        ],
      ] as const
    ).map(([name, event, message]) => [name, `webhooks:\n  events:\n    - ${event}\n`, message]),
  ])('rejects %s', (_, text, message) => {
    expect(() => parseConfiguration(text, { TOKEN: 'x' })).toThrow(message);
  });
});

describe('loadConfiguration', () => {
  it('returns the defaults if the file does not exist', () => {
    expect(loadConfiguration('does-not-exist.yaml')).toEqual(parseConfiguration(''));
  });

  it('throws read errors other than a missing file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'config-'));
    expect(() => loadConfiguration(dir)).toThrow(/EISDIR/);
  });

  it('loads a file', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'config-')), 'config.yaml');
    await writeFile(path, valid);
    expect(loadConfiguration(path, { TOKEN: 'x' }).statusPages?.gatus?.instances).toHaveLength(1);
  });
});

describe('substituteEnv', () => {
  it('replaces ${VAR} in nested objects and arrays and leaves other values alone', () => {
    const input = {
      list: ['${A}', { deep: ['x-${B}-y'] }],
      number: 1,
      flag: true,
      empty: null,
    };
    expect(substituteEnv(input, { A: 'a', B: 'b' })).toEqual({
      list: ['a', { deep: ['x-b-y'] }],
      number: 1,
      flag: true,
      empty: null,
    });
  });

  it('replaces several variables in one string', () => {
    expect(substituteEnv('${A}:${B}', { A: 'user', B: 'pass' })).toBe('user:pass');
  });
});
