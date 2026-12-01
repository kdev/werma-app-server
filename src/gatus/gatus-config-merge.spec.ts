import { GatusConfigSchema } from './gatus-config.js';
import { mergeGatusUpdate, toGatusView } from './gatus-config-merge.js';
import { GatusConfigUpdateSchema, type GatusConfigUpdate } from './gatus-config.dto.js';

// As read from config.yaml, ${VAR} not yet replaced
const stored = {
  instances: [
    {
      name: 'work',
      url: 'http://10.0.0.5:8080',
      headers: {
        Authorization: 'Basic ${GATUS_WORK_AUTH}',
        'X-Token': 'literal-secret',
      },
    },
    { name: 'home', url: 'https://status.example.com' },
  ],
  thresholds: [
    { minPercent: 100, state: { green: 'on' } },
    { minPercent: 0, state: { red: 'blink' } },
  ],
  onError: { state: { red: 'on' } },
};

// What the editor sends back after loading `stored` without changes
const unchanged = (): GatusConfigUpdate =>
  GatusConfigUpdateSchema.parse({
    pollIntervalSeconds: 30,
    requestTimeoutSeconds: 5,
    manualPauseMinutes: 10,
    instances: [
      {
        name: 'work',
        url: 'http://10.0.0.5:8080',
        headers: [{ name: 'Authorization' }, { name: 'X-Token' }],
      },
      { name: 'home', url: 'https://status.example.com', headers: [] },
    ],
    thresholds: stored.thresholds,
    onError: stored.onError,
  });

const merge = (storedRaw: unknown, update: GatusConfigUpdate) => {
  const { gatus, errors } = mergeGatusUpdate(storedRaw, update);
  expect(errors).toEqual([]);
  return gatus;
};
const errorsOf = (storedRaw: unknown, update: GatusConfigUpdate) =>
  mergeGatusUpdate(storedRaw, update).errors;

describe('toGatusView', () => {
  it('leaves out header values and fills in the defaults', () => {
    const view = toGatusView(GatusConfigSchema.parse(stored));
    expect(view.pollIntervalSeconds).toBe(30);
    expect(view.instances[0].headers).toEqual([
      { name: 'Authorization', fromEnv: true },
      { name: 'X-Token', fromEnv: false },
    ]);
    expect(JSON.stringify(view)).not.toContain('literal-secret');
    expect(JSON.stringify(view)).not.toContain('GATUS_WORK_AUTH');
  });

  it('never shows allowedHosts', () => {
    const view = toGatusView(GatusConfigSchema.parse({ ...stored, allowedHosts: ['a.lan'] }));
    expect(view).not.toHaveProperty('allowedHosts');
  });
});

describe('mergeGatusUpdate', () => {
  it('keeps stored header values, including their ${VAR}', () => {
    const merged = merge(stored, unchanged());
    expect(merged.instances[0].headers).toEqual(stored.instances[0].headers);
    expect(merged.instances[1]).toEqual({
      name: 'home',
      url: 'https://status.example.com',
    });
  });

  it('replaces a header value that is sent', () => {
    const update = unchanged();
    update.instances[0].headers[1].value = 'new-secret';
    expect(merge(stored, update).instances[0].headers?.['X-Token']).toBe('new-secret');
  });

  it('keeps header values when only the path of the URL changes', () => {
    const update = unchanged();
    update.instances[0].url = 'http://10.0.0.5:8080/gatus/';
    expect(merge(stored, update).instances[0].headers).toEqual(stored.instances[0].headers);
  });

  it('keeps header values after a rename via previousName', () => {
    const update = unchanged();
    update.instances[0] = {
      ...update.instances[0],
      previousName: 'work',
      name: 'office',
    };
    expect(merge(stored, update).instances[0]).toMatchObject({
      name: 'office',
      headers: stored.instances[0].headers,
    });
  });

  it.each([
    ['another host', 'http://evil.example.com:8080'],
    ['another port', 'http://10.0.0.5:9999'],
    ['another scheme', 'https://10.0.0.5:8080'],
  ])('does not send stored values to %s', (_, url) => {
    const update = unchanged();
    update.instances[0].url = url;
    expect(errorsOf(stored, update)).toEqual([
      'instances.0.headers.0.value: the URL points to another server, enter "Authorization" again',
      'instances.0.headers.1.value: the URL points to another server, enter "X-Token" again',
    ]);
  });

  it('accepts new values for a new server', () => {
    const update = unchanged();
    update.instances[0].url = 'https://other.example.com';
    update.instances[0].headers = [{ name: 'Authorization', value: 'Bearer abc' }];
    expect(merge(stored, update).instances[0].headers).toEqual({
      Authorization: 'Bearer abc',
    });
  });

  it('does not let another instance borrow stored values', () => {
    const update = unchanged();
    update.instances.push({
      name: 'copy',
      url: 'https://evil.example.com',
      headers: [{ name: 'Authorization' }],
    });
    expect(errorsOf(stored, update)).toEqual([
      'instances.2.headers.0.value: "Authorization" has no stored value, enter one',
    ]);
  });

  it('rejects keeping a header that was never stored', () => {
    const update = unchanged();
    update.instances[1].headers = [{ name: 'Authorization' }];
    expect(errorsOf(stored, update)).toEqual([
      'instances.1.headers.0.value: "Authorization" has no stored value, enter one',
    ]);
  });

  describe('allowedHosts from config.yaml', () => {
    const restricted = {
      ...stored,
      allowedHosts: ['status.example.com', '*.LAN', '10.0.0.5'],
    };

    it('accepts new URLs on these hosts only', () => {
      const update = unchanged();
      update.instances.push({ name: 'nas', url: 'http://nas.lan', headers: [] });
      expect(errorsOf(restricted, update)).toEqual([]);

      update.instances[2].url = 'http://169.254.169.254/';
      expect(errorsOf(restricted, update)).toEqual([
        'instances.2.url: the host is not in allowedHosts (config.yaml)',
      ]);
    });

    it('are applied even if the rest of the stored section is broken', () => {
      const broken = { allowedHosts: ['status.example.com'], instances: 'oops' };
      const update = unchanged();
      update.instances[0].headers = [];
      expect(errorsOf(broken, update)).toEqual([
        'instances.0.url: the host is not in allowedHosts (config.yaml)',
      ]);
    });

    it('are not written by the merge itself', () => {
      expect(merge(restricted, unchanged())).not.toHaveProperty('allowedHosts');
    });

    it('cannot be sent by the editor', () => {
      const result = GatusConfigUpdateSchema.safeParse({
        ...unchanged(),
        allowedHosts: ['evil.example.com'],
      });
      expect(result.error?.issues[0]).toMatchObject({ code: 'unrecognized_keys' });
    });
  });

  it('works without a stored section', () => {
    const update = unchanged();
    update.instances[0].headers = [{ name: 'Authorization', value: 'Bearer x' }];
    update.instances[1].headers = [];
    expect(merge(undefined, update).instances[0].headers).toEqual({
      Authorization: 'Bearer x',
    });
  });
});

describe('GatusConfigUpdateSchema', () => {
  it('rejects the same header twice, in any case', () => {
    const result = GatusConfigUpdateSchema.safeParse({
      ...unchanged(),
      instances: [
        {
          name: 'a',
          url: 'http://a',
          headers: [
            { name: 'Authorization', value: 'x' },
            { name: 'authorization', value: 'y' },
          ],
        },
      ],
    });
    expect(result.error?.issues[0].message).toBe('header names must be unique');
  });
});
