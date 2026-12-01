import { Logger, Module, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ReadlineParser, SerialPort } from 'serialport';
import { ConfigFileService } from '../config/config-file.service.js';
import type { AppConfig } from '../config/configuration.js';
import { DeviceSimulator } from './device-simulator.js';
import { SERIAL_PORT, SerialQueue, type SerialLine } from './serial-queue.js';
import { SignalTowerController } from './signal-tower.controller.js';
import { SignalTowerService } from './signal-tower.service.js';
import { BAUD_RATE } from './werma-protocol.js';

export const openSerialPort = (configService: ConfigService<AppConfig, true>): SerialLine => {
  const { serialPort: path, simulator: options } = configService.get('signalTower', {
    infer: true,
  });
  if (path === 'simulator') {
    const simulator = new DeviceSimulator(options);
    new Logger('SerialPort').warn(
      `Using the device simulator (failure: ${simulator.failure}, latency: ${simulator.latencyMs} ms)`,
    );
    return simulator;
  }
  const port = new SerialPort({ path, baudRate: BAUD_RATE });
  port.on('error', (error) =>
    new Logger('SerialPort').error(`${path}: ${error.message}`),
  );
  const lines = port.pipe(new ReadlineParser({ delimiter: '\n' }));
  return {
    write: (data) => port.write(data),
    onLine: (listener) => lines.on('data', listener),
    close: () =>
      new Promise<void>((resolve, reject) => {
        if (!port.isOpen) return resolve();
        port.close((error) => (error ? reject(error) : resolve()));
      }),
  };
};

@Module({
  controllers: [SignalTowerController],
  providers: [
    SignalTowerService,
    SerialQueue,
    { provide: SERIAL_PORT, useFactory: openSerialPort, inject: [ConfigService] },
  ],
  exports: [SignalTowerService],
})
export class SignalTowerModule implements OnModuleInit {
  constructor(
    private readonly file: ConfigFileService,
    private readonly signalTower: SignalTowerService,
  ) {}

  onModuleInit() {
    this.file.changes.subscribe((config) => this.signalTower.applyConfig(config.signalTower));
  }
}
