import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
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

  it('GET /openapi.json describes the API', async () => {
    const { body } = await request(app.getHttpServer())
      .get('/openapi.json')
      .expect(200);
    expect(Object.keys(body.paths)).toEqual([
      '/signal-tower',
      '/signal-tower/events',
      '/gatus',
    ]);
    expect(Object.keys(body.components.schemas)).toEqual(
      expect.arrayContaining(['SignalTowerState', 'Changes', 'Mode']),
    );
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
});
