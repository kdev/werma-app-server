import { ConfigService } from '@nestjs/config';
import { parseConfiguration } from '../config/configuration.js';
import { DeviceSimulator } from './device-simulator.js';
import { openSerialPort } from './signal-tower.module.js';

describe('openSerialPort', () => {
  it('uses the simulator with the options from the config', () => {
    const config = parseConfiguration(`
signalTower:
  serialPort: simulator
  simulator: { failure: timeout, failureRate: 0.25, latencyMs: 100, echo: true }
`);
    const line = openSerialPort(new ConfigService(config));
    expect(line).toBeInstanceOf(DeviceSimulator);
    expect(line).toMatchObject({
      failure: 'timeout',
      failureRate: 0.25,
      latencyMs: 100,
      echo: true,
    });
  });
});
