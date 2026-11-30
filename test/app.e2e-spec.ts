import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { SERIAL_PORT } from './../src/signal-tower/serial-queue.js';
import { SignalTowerService } from './../src/signal-tower/signal-tower.service.js';

/** Answers like the real device: "OK" to WR, the current digits to RD. */
const createFakeDevice = () => {
  const device = {
    written: [] as string[],
    digits: '00000',
    rejectWrites: false,
    listener: (_line: string) => {},
    write(data: string) {
      device.written.push(data);
      const command = data.trim();
      queueMicrotask(() => {
        if (command === 'RD') return device.listener(`${device.digits}\r`);
        if (device.rejectWrites) return device.listener('Command Error\r');
        device.digits = command.slice(2);
        device.listener('OK\r');
      });
    },
    onLine: (listener: (line: string) => void) => (device.listener = listener),
  };
  return device;
};

describe('/signal-tower (e2e)', () => {
  let app: INestApplication<App>;
  let device: ReturnType<typeof createFakeDevice>;

  beforeEach(async () => {
    device = createFakeDevice();
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(SERIAL_PORT)
      .useValue(device)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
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
    expect(device.written).toEqual(['WR00000\r\n', 'WR20100\r\n']);
  });

  it('POST answers 502 and keeps the state when the device rejects the command', async () => {
    device.rejectWrites = true;
    await request(app.getHttpServer())
      .post('/signal-tower')
      .send({ red: 'on' })
      .expect(502);
    await request(app.getHttpServer())
      .get('/signal-tower')
      .expect(200, { red: 'off', yellow: 'off', green: 'off' });
  });

  it('polling takes over the state the device reports', async () => {
    device.digits = '03100'; // e.g. changed by someone else
    await app.get(SignalTowerService).poll();

    expect(device.written).toContain('RD\r\n');
    await request(app.getHttpServer())
      .get('/signal-tower')
      .expect(200, { red: 'on', yellow: 'blink-alternate', green: 'off' });
  });

  it('polling is skipped while another request is queued', async () => {
    const service = app.get(SignalTowerService);
    const update = service.update({ red: 'on' });
    await service.poll();
    await update;

    expect(device.written).not.toContain('RD\r\n');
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
    expect(device.written).toEqual(['WR00000\r\n']); // initial state only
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
