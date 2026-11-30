import { Test } from '@nestjs/testing';
import { INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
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
    await app.init();
    // let the initial write on startup finish before each test
    await vi.waitFor(() => expect(app.get(SerialQueue).idle).toBe(true));
  });

  afterEach(async () => {
    await app.close();
  });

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

  it('OPTIONS lists the possible colors and modes', () =>
    request(app.getHttpServer())
      .options('/signal-tower')
      .expect(200, {
        colors: ['red', 'yellow', 'green'],
        modes: ['off', 'on', 'blink', 'blink-alternate'],
      })
      .expect('Allow', 'GET, POST, OPTIONS'));
});
