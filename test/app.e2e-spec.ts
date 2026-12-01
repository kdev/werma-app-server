import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { parse } from 'yaml';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { hashPassword } from './../src/auth/password-hash.js';
import type { UpCount } from './../src/gatus/gatus-client.js';
import {
  GATUS_FETCH,
  GatusMonitorService,
  type GatusFetch,
} from './../src/gatus/gatus-monitor.service.js';
import { setupOpenApi } from './../src/openapi.js';
import { DeviceSimulator } from './../src/signal-tower/device-simulator.js';
import {
  SERIAL_PORT,
  SerialQueue,
} from './../src/signal-tower/serial-queue.js';
import { SignalTowerService } from './../src/signal-tower/signal-tower.service.js';
import { WebhooksService } from './../src/webhooks/webhooks.service.js';

const HOOK_TOKEN = 'webhook-token-0123456789-abcdefghij';

describe('/signal-tower (e2e)', () => {
  let app: INestApplication<App>;
  let device: DeviceSimulator;
  let written: string[];

  beforeEach(async () => {
    // don't pick up a local config.yaml (it would ask real Gatus instances)
    vi.stubEnv('CONFIG_FILE', 'does-not-exist.yaml');
    device = new DeviceSimulator();
    written = [];
    const write = device.write.bind(device);
    device.write = (data) => {
      written.push(data);
      write(data);
    };
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(SERIAL_PORT)
      .useValue(device)
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new StandardSchemaValidationPipe()); // like main.ts
    setupOpenApi(app);
    await app.init();
    // let the initial write on startup finish before each test
    await vi.waitFor(() => expect(app.get(SerialQueue).idle).toBe(true));
  });

  const openStreams: AbortController[] = [];

  afterEach(async () => {
    openStreams.splice(0).forEach((stream) => stream.abort());
    await app.close();
    vi.unstubAllEnvs();
  });

  /** Connects to the SSE endpoint and returns the response plus a reader for the next event's data. */
  const openEvents = async () => {
    await app.listen(0);
    const stream = new AbortController();
    openStreams.push(stream);
    const response = await fetch(`${await app.getUrl()}/signal-tower/events`, {
      signal: stream.signal,
    });
    const reader = response
      .body!.pipeThrough(new TextDecoderStream())
      .getReader();
    let buffer = '';
    const nextEvent = async (): Promise<unknown> => {
      while (!buffer.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) throw new Error('Event stream ended');
        buffer += value;
      }
      const end = buffer.indexOf('\n\n');
      const data = buffer
        .slice(0, end)
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      buffer = buffer.slice(end + 2);
      return data ? JSON.parse(data) : nextEvent(); // skip comments/keep-alives
    };
    return { response, nextEvent };
  };

  it('GET returns the current state', () =>
    request(app.getHttpServer())
      .get('/signal-tower')
      .expect(200, { red: 'off', yellow: 'off', green: 'off' }));

  it('POST changes the state and writes to the serial port', async () => {
    await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ red: 'on', green: 'blink' })
      .expect(201, { red: 'on', yellow: 'off', green: 'blink' });

    // initial state on startup, then the full new state
    expect(written).toEqual(['WR00000\r\n', 'WR20100\r\n']);
  });

  it('POST answers 502 and keeps the state when the device rejects the command', async () => {
    device.failure = 'error';
    await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ red: 'on' })
      .expect(502);
    await request(app.getHttpServer())
      .get('/signal-tower')
      .expect(200, { red: 'off', yellow: 'off', green: 'off' });
  });

  it('POST answers 502 when the device does not answer', async () => {
    device.failure = 'timeout';
    const { body } = await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ red: 'on' })
      .expect(502);
    expect(body.message).toMatch(/No answer/);

    device.failure = 'none'; // the device recovers, the next request works again
    await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ red: 'on' })
      .expect(201, { red: 'on', yellow: 'off', green: 'off' });
  });

  it('polling keeps the last known state while the device fails', async () => {
    const service = app.get(SignalTowerService);
    await service.update({ green: 'on' });
    device.failure = 'error';
    await service.poll();
    expect(service.getState()).toEqual({
      red: 'off',
      yellow: 'off',
      green: 'on',
    });
  });

  it('polling takes over the state the device reports', async () => {
    device.digits = '03100'; // e.g. changed by someone else
    await app.get(SignalTowerService).poll();

    expect(written).toContain('RD\r\n');
    await request(app.getHttpServer())
      .get('/signal-tower')
      .expect(200, { red: 'on', yellow: 'blink-alternate', green: 'off' });
  });

  it('polling is skipped while another request is queued', async () => {
    const service = app.get(SignalTowerService);
    const update = service.update({ red: 'on' });
    await service.poll();
    await update;

    expect(written).not.toContain('RD\r\n');
  });

  it('POST rejects unknown colors and modes', async () => {
    await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ blue: 'on' })
      .expect(400);
    const { body } = await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ red: 'dim' })
      .expect(400);
    expect(body.message).toEqual([expect.stringMatching(/^red: .*blink/)]);
    await request(app.getHttpServer())
      .post('/signal-tower')
      .send({})
      .expect(400);
    expect(written).toEqual(['WR00000\r\n']); // initial state only
  });

  it('GET /events sends the current state right after connecting', async () => {
    const { response, nextEvent } = await openEvents();
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(await nextEvent()).toEqual({
      red: 'off',
      yellow: 'off',
      green: 'off',
    });
  });

  it('GET /events pushes changes from POST and from polling', async () => {
    const { nextEvent } = await openEvents();
    await nextEvent(); // initial state

    await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ red: 'on' })
      .expect(201);
    expect(await nextEvent()).toEqual({
      red: 'on',
      yellow: 'off',
      green: 'off',
    });

    device.digits = '20100'; // changed directly at the device
    await app.get(SignalTowerService).poll();
    expect(await nextEvent()).toEqual({
      red: 'on',
      yellow: 'off',
      green: 'blink',
    });
  });

  it('GET /events sends nothing for a rejected POST', async () => {
    const { nextEvent } = await openEvents();
    await nextEvent(); // initial state

    device.failure = 'error';
    await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ red: 'on' })
      .expect(502);
    device.failure = 'none';
    await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ yellow: 'on' })
      .expect(201);
    // the next event is the successful change, not the rejected one
    expect(await nextEvent()).toEqual({
      red: 'off',
      yellow: 'on',
      green: 'off',
    });
  });

  it('POST /signal-tower/events/:name/:token switches the lamp and pushes the change', async () => {
    app.get(WebhooksService).applyConfig({
      events: [{ name: 'deploy-failed', token: HOOK_TOKEN, state: { red: 'blink' } }],
    });
    const { response, nextEvent } = await openEvents();
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/); // GET still SSE
    await nextEvent(); // initial state

    await request(app.getHttpServer())
      .post(`/signal-tower/events/deploy-failed/${HOOK_TOKEN}`)
      .send({ any: 'payload', of: ['the', 'sender'] })
      .expect(200, { red: 'blink', yellow: 'off', green: 'off' });
    expect(await nextEvent()).toEqual({ red: 'blink', yellow: 'off', green: 'off' });
    expect(written.at(-1)).toBe('WR00200\r\n');
  });

  it('POST /signal-tower/events answers 404 without events, without a token or with a wrong one', async () => {
    const server = app.getHttpServer();
    await request(server).post(`/signal-tower/events/deploy-failed/${HOOK_TOKEN}`).expect(404);
    app.get(WebhooksService).applyConfig({
      events: [{ name: 'deploy-failed', token: HOOK_TOKEN, state: { red: 'blink' } }],
    });
    await request(server).post('/signal-tower/events/deploy-failed').expect(404);
    const { body } = await request(server)
      .post(`/signal-tower/events/deploy-failed/${HOOK_TOKEN}x`)
      .expect(404);
    expect(body.message).toBe('Unknown event or wrong token');
    await request(server).get(`/signal-tower/events/deploy-failed/${HOOK_TOKEN}`).expect(404);
    expect(written).toEqual(['WR00000\r\n']); // only the initial write
  });

  it('OPTIONS lists the possible colors and modes', () =>
    request(app.getHttpServer())
      .options('/signal-tower')
      .expect(200, {
        colors: ['red', 'yellow', 'green'],
        modes: ['off', 'on', 'blink', 'blink-alternate'],
      })
      .expect('Allow', 'GET, POST, OPTIONS'));

  it('GET /gatus reports Gatus control as off without a config', () =>
    request(app.getHttpServer())
      .get('/gatus')
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          enabled: false,
          lastCheck: null,
          state: null,
          pausedUntil: null,
        }),
      ));

  it('POST /auth/login answers 503 without admin.passwordHash in config.yaml', () =>
    request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: 'anything at all' })
      .expect(503));

  it('GET /config needs a login', () =>
    request(app.getHttpServer()).get('/config').expect(401));

  it('GET /openapi.json describes the API', async () => {
    const { body } = await request(app.getHttpServer())
      .get('/openapi.json')
      .expect(200);
    expect(Object.keys(body.paths).sort()).toEqual([
      '/auth/login',
      '/auth/logout',
      '/config',
      '/gatus',
      '/signal-tower',
      '/signal-tower/events',
      '/signal-tower/events/{name}/{token}',
    ]);
    expect(Object.keys(body.components.schemas)).toEqual(
      expect.arrayContaining([
        'SignalTowerState',
        'Changes',
        'Mode',
        'ConfigResponse',
        'ConfigPut',
        'Session',
        'WebhookEvent',
      ]),
    );
    expect(body.paths['/signal-tower/events/{name}/{token}'].post.security).toBeUndefined();
    expect(body.paths['/config'].get.security).toEqual([{ bearer: [] }]);
    expect(body.paths['/signal-tower'].post.security).toBeUndefined();
  });
});

describe('/gatus with an active config (e2e)', () => {
  let app: INestApplication<App>;
  let device: DeviceSimulator;
  let count: UpCount;

  beforeEach(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'e2e-config-'));
    const file = join(dir, 'config.yaml');
    await writeFile(
      file,
      `
statusPages:
  gatus:
    manualPauseMinutes: 10
    instances:
      - name: home
        url: http://gatus.invalid
    thresholds:
      - minPercent: 100
        state: { green: on }
      - minPercent: 0
        state: { red: blink }
    onError:
      state: { yellow: on }
webhooks:
  events:
    - { name: deploy-failed, token: ${HOOK_TOKEN}, state: { red: blink } }
`,
    );
    vi.stubEnv('CONFIG_FILE', file);
    device = new DeviceSimulator();
    count = { up: 2, total: 2 };
    const fetchCount = vi.fn<GatusFetch>(() => Promise.resolve(count));

    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SERIAL_PORT)
      .useValue(device)
      .overrideProvider(GATUS_FETCH)
      .useValue(fetchCount)
      .compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new StandardSchemaValidationPipe());
    await app.init();
    // the check on startup has run and its write is done
    await vi.waitFor(() => {
      expect(app.get(GatusMonitorService).getStatus().lastCheck).not.toBeNull();
      expect(app.get(SerialQueue).idle).toBe(true);
    });
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it('GET /gatus reports the last check and the lamp follows the matching rule', async () => {
    await request(app.getHttpServer())
      .get('/gatus')
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          enabled: true,
          up: 2,
          total: 2,
          percent: 100,
          matched: 100,
          state: { red: 'off', yellow: 'off', green: 'on' },
          errors: [],
          pausedUntil: null,
        }),
      );
    expect(device.digits).toBe('10000'); // green on
  });

  it('a manual POST pauses Gatus control', async () => {
    await request(app.getHttpServer()).post('/signal-tower').send({ red: 'on' }).expect(201);

    count = { up: 0, total: 2 }; // would switch to red blink
    await app.get(GatusMonitorService).check();

    await request(app.getHttpServer())
      .get('/signal-tower')
      .expect(200, { red: 'on', yellow: 'off', green: 'on' });
    const { body } = await request(app.getHttpServer()).get('/gatus').expect(200);
    expect(body.matched).toBe(0); // still checked, just not applied
    expect(body.state).toEqual({ red: 'blink', yellow: 'off', green: 'off' });
    expect(Date.parse(body.pausedUntil)).toBeGreaterThan(Date.now());
  });

  it('a webhook from config.yaml pauses Gatus control like a manual change', async () => {
    await request(app.getHttpServer())
      .post(`/signal-tower/events/deploy-failed/${HOOK_TOKEN}`)
      .expect(200, { red: 'blink', yellow: 'off', green: 'off' });

    await app.get(GatusMonitorService).check(); // would switch back to green
    expect(device.digits).toBe('00200'); // red blink
    const { body } = await request(app.getHttpServer()).get('/gatus').expect(200);
    expect(Date.parse(body.pausedUntil)).toBeGreaterThan(Date.now());
  });
});

describe('/config (e2e)', () => {
  const PASSWORD = 'correct horse battery staple';
  let app: INestApplication<App>;
  let file: string;
  let fetchCount: ReturnType<typeof vi.fn<GatusFetch>>;

  let yaml: string;
  beforeAll(async () => {
    const hash = await hashPassword(PASSWORD, { N: 1024, r: 8, p: 1 });
    yaml = `# managed by the editor
admin:
  passwordHash: ${hash} # only set in this file
statusPages:
  gatus:
    instances:
      - name: work
        url: http://work.invalid
        headers:
          Authorization: Bearer \${GATUS_TOKEN} # from the environment
          X-Extra: literal-secret
    thresholds:
      - minPercent: 100
        state: { green: on }
      - minPercent: 0
        state: { red: blink }
    onError:
      state: { yellow: on }
`;
  });

  beforeEach(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'e2e-editor-'));
    file = join(dir, 'config.yaml');
    await writeFile(file, yaml);
    vi.stubEnv('CONFIG_FILE', file);
    vi.stubEnv('GATUS_TOKEN', 'env-secret');
    fetchCount = vi.fn<GatusFetch>(() => Promise.resolve({ up: 1, total: 1 }));

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(SERIAL_PORT)
      .useValue(new DeviceSimulator())
      .overrideProvider(GATUS_FETCH)
      .useValue(fetchCount)
      .compile();
    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new StandardSchemaValidationPipe());
    await app.init();
    await vi.waitFor(() => {
      expect(app.get(GatusMonitorService).getStatus().lastCheck).not.toBeNull();
      expect(app.get(SerialQueue).idle).toBe(true);
    });
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const login = async () => {
    const { body } = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ password: PASSWORD })
      .expect(200);
    return `Bearer ${body.token as string}`;
  };

  // What the editor sends back for the file above, without changes
  const gatus = {
    pollIntervalSeconds: 30,
    requestTimeoutSeconds: 5,
    manualPauseMinutes: 10,
    instances: [
      {
        name: 'work',
        url: 'http://work.invalid',
        headers: [{ name: 'Authorization' }, { name: 'X-Extra' }] as {
          name: string;
          value?: string;
        }[],
      },
    ],
    thresholds: [
      { minPercent: 100, state: { green: 'on' } },
      { minPercent: 0, state: { red: 'blink' } },
    ],
    onError: { state: { yellow: 'on' } },
  };
  const unchanged = () =>
    structuredClone({
      server: { port: 3000 },
      signalTower: {
        serialPort: 'COM5',
        pollIntervalSeconds: 5,
        simulator: { failure: 'none', failureRate: 1, latencyMs: 0, echo: false },
      },
      statusPages: { gatus: gatus as typeof gatus | null },
      webhooks: {
        events: [] as { name: string; token: string; state: Record<string, string> }[],
      },
    });

  // GET /config with a fresh login, and a PUT with its version
  const editor = async () => {
    const auth = await login();
    const { body: current } = await request(app.getHttpServer())
      .get('/config')
      .set('Authorization', auth)
      .expect(200);
    const put = (config: unknown) =>
      request(app.getHttpServer())
        .put('/config')
        .set('Authorization', auth)
        .send({ version: current.version, config });
    return { auth, current, put };
  };

  it('rejects requests without a valid login', async () => {
    const server = app.getHttpServer();
    await request(server).get('/config').expect(401);
    await request(server).put('/config').send({}).expect(401);
    await request(server)
      .get('/config')
      .set('Authorization', 'Bearer made-up-token-123456')
      .expect(401);
    await request(server)
      .post('/auth/login')
      .send({ password: 'wrong' })
      .expect(401);
  });

  it('GET returns the whole config without file-only settings and header values', async () => {
    const { current } = await editor();
    expect(current.version).toMatch(/^[0-9a-f]{64}$/);
    expect(current.config).toMatchObject({
      ...unchanged(),
      statusPages: { gatus: { ...gatus, instances: [{ name: 'work' }] } },
    });
    expect(current.config.statusPages.gatus.instances[0].headers).toEqual([
      { name: 'Authorization', fromEnv: true },
      { name: 'X-Extra', fromEnv: false },
    ]);
    expect(current.fileOnly).toEqual(['admin', 'statusPages.gatus.allowedHosts']);
    expect(current.pendingRestart).toEqual([]);
    const text = JSON.stringify(current);
    for (const secret of ['env-secret', 'literal-secret', 'GATUS_TOKEN', 'scrypt', 'passwordHash']) {
      expect(text).not.toContain(secret);
    }
  });

  it('PUT without changes leaves config.yaml as it is', async () => {
    const { put } = await editor();
    await put(unchanged()).expect(200);
    expect(await readFile(file, 'utf8')).toBe(yaml);
  });

  it('PUT saves Gatus to config.yaml and the monitor uses it at once', async () => {
    const { current, put } = await editor();
    fetchCount.mockClear();

    const config = unchanged();
    config.statusPages.gatus!.thresholds[0].state = { green: 'blink' };
    config.statusPages.gatus!.instances.push({
      name: 'home',
      url: 'http://home.invalid',
      headers: [{ name: 'X-Api-Key', value: 'new-secret' }],
    });
    const { body } = await put(config).expect(200);

    expect(body.version).not.toBe(current.version);
    expect(
      body.config.statusPages.gatus.instances.map(({ name }: { name: string }) => name),
    ).toEqual(['work', 'home']);
    expect(JSON.stringify(body)).not.toContain('new-secret');
    // kept values still reach Gatus, ${GATUS_TOKEN} replaced
    await vi.waitFor(() =>
      expect(fetchCount).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'work',
          headers: {
            Authorization: 'Bearer env-secret',
            'X-Extra': 'literal-secret',
          },
        }),
        5000,
      ),
    );
    expect(fetchCount).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'home',
        headers: { 'X-Api-Key': 'new-secret' },
      }),
      5000,
    );
    await vi.waitFor(async () => {
      const { body: status } = await request(app.getHttpServer()).get('/gatus');
      expect(status).toMatchObject({ enabled: true, up: 2, total: 2, matched: 100 });
    });

    const text = await readFile(file, 'utf8');
    expect(text).toContain('# managed by the editor');
    expect(text).toContain('Authorization: Bearer ${GATUS_TOKEN} # from the environment');
    expect(text).toContain('state: { green: blink }');
    expect(text).not.toContain('pollIntervalSeconds'); // defaults are not written
  });

  it('PUT applies the poll interval at once and reports what needs a restart', async () => {
    const { put } = await editor();
    const applied = vi.spyOn(app.get(SignalTowerService), 'applyConfig');

    const config = unchanged();
    config.server.port = 8080;
    config.signalTower.pollIntervalSeconds = 2;
    config.signalTower.serialPort = 'simulator';
    const { body } = await put(config).expect(200);

    expect(applied).toHaveBeenCalledWith(expect.objectContaining({ pollIntervalSeconds: 2 }));
    expect(body.pendingRestart).toEqual(['server.port', 'signalTower.serialPort']);
    expect(body.config.server.port).toBe(8080);
    const saved = parse(await readFile(file, 'utf8'));
    expect(saved.server).toEqual({ port: 8080 });
    expect(saved.signalTower).toEqual({ serialPort: 'simulator', pollIntervalSeconds: 2 });
  });

  it('PUT answers 409 when the file changed after GET', async () => {
    const { put } = await editor();
    await writeFile(file, `${yaml}# edited by hand\n`);

    await put(unchanged()).expect(409);
    expect(await readFile(file, 'utf8')).toContain('# edited by hand');
  });

  it('PUT does not let secrets leave for another server', async () => {
    const { put } = await editor();
    const messages = async (config: unknown) => (await put(config).expect(400)).body.message;

    const moved = unchanged();
    moved.statusPages.gatus!.instances[0].url = 'https://evil.example.com';
    expect(await messages(moved)).toEqual([
      expect.stringContaining('enter "Authorization" again'),
      expect.stringContaining('enter "X-Extra" again'),
    ]);

    const envInUrl = unchanged();
    envInUrl.statusPages.gatus!.instances[0].url = 'http://work.invalid/?leak=${GATUS_TOKEN}';
    expect(await messages(envInUrl)).toEqual([
      'statusPages.gatus.instances.0.url: "${" is not allowed here, environment variables can only be set in config.yaml',
    ]);

    const envInPort = unchanged();
    envInPort.signalTower.serialPort = '${GATUS_TOKEN}';
    expect(await messages(envInPort)).toEqual([
      expect.stringMatching(/^signalTower\.serialPort: "\$\{" is not allowed/),
    ]);

    const tooFast = unchanged();
    tooFast.statusPages.gatus!.pollIntervalSeconds = 0.01;
    expect(await messages(tooFast)).toEqual([
      expect.stringContaining('config.statusPages.gatus.pollIntervalSeconds'),
    ]);

    expect(await readFile(file, 'utf8')).toBe(yaml);
  });

  it('PUT keeps the file-only settings and does not accept them', async () => {
    const restricted = yaml.replace(
      '    onError:',
      '    allowedHosts: [work.invalid, "*.lan"] # by hand only\n    onError:',
    );
    await writeFile(file, restricted);
    const { current, put } = await editor();
    expect(JSON.stringify(current)).not.toContain('*.lan');
    const withInstance = (url: string) => {
      const config = unchanged();
      config.statusPages.gatus!.instances.push({ name: 'new', url, headers: [] });
      return config;
    };

    const { body: outside } = await put(withInstance('http://evil.example')).expect(400);
    expect(outside.message).toEqual([
      'statusPages.gatus.instances.1.url: the host is not in allowedHosts (config.yaml)',
    ]);
    const extended = unchanged() as Record<string, unknown> & ReturnType<typeof unchanged>;
    (extended.statusPages.gatus as Record<string, unknown>).allowedHosts = ['evil.example'];
    await put(extended).expect(400);
    await put({ ...unchanged(), admin: { passwordHash: 'scrypt$1$1$1$a$b' } }).expect(400);
    const off = unchanged();
    off.statusPages.gatus = null;
    const { body: dropped } = await put(off).expect(400);
    expect(dropped.message).toEqual([expect.stringContaining('allowedHosts')]);

    await put(withInstance('http://nas.lan')).expect(200);
    const text = await readFile(file, 'utf8');
    expect(parse(text).statusPages.gatus.allowedHosts).toEqual(['work.invalid', '*.lan']);
    expect(text).toContain('# by hand only');
    expect(text).toContain('passwordHash: scrypt$');
  });

  it('PUT adds a webhook event that works at once, and GET shows its token', async () => {
    const { put } = await editor();
    const config = unchanged();
    config.webhooks.events.push({
      name: 'build-ok',
      token: HOOK_TOKEN,
      state: { green: 'blink' },
    });
    const { body } = await put(config).expect(200);

    expect(body.config.webhooks.events).toEqual(config.webhooks.events);
    await request(app.getHttpServer())
      .post(`/signal-tower/events/build-ok/${HOOK_TOKEN}`)
      .expect(200, { red: 'off', yellow: 'off', green: 'blink' });
    expect(await readFile(file, 'utf8')).toContain(
      `webhooks:\n  events:\n    - name: build-ok\n      token: ${HOOK_TOKEN}\n      state: { green: blink }\n`,
    );

    const { body: removed } = await (await editor()).put(unchanged()).expect(200);
    expect(removed.config.webhooks.events).toEqual([]);
    await request(app.getHttpServer())
      .post(`/signal-tower/events/build-ok/${HOOK_TOKEN}`)
      .expect(404);
  });

  it('PUT with Gatus set to null turns Gatus control off', async () => {
    const { put } = await editor();
    const off = unchanged();
    off.statusPages.gatus = null;

    const { body } = await put(off).expect(200);

    expect(body.config.statusPages.gatus).toBeNull();
    const { body: status } = await request(app.getHttpServer()).get('/gatus').expect(200);
    expect(status.enabled).toBe(false);
    const text = await readFile(file, 'utf8');
    expect(parse(text)).not.toHaveProperty('statusPages');
    expect(text).toContain('passwordHash: scrypt$');
  });

  it('POST /auth/logout ends the session', async () => {
    const auth = await login();
    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Authorization', auth)
      .expect(204);
    await request(app.getHttpServer())
      .get('/config')
      .set('Authorization', auth)
      .expect(401);
  });
});
