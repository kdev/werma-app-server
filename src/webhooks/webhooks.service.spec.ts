import { BadGatewayException, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseConfiguration } from '../config/configuration.js';
import { DeviceSimulator } from '../signal-tower/device-simulator.js';
import { SerialQueue } from '../signal-tower/serial-queue.js';
import { SignalTowerService } from '../signal-tower/signal-tower.service.js';
import { WebhooksService } from './webhooks.service.js';

const TOKEN = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);

const config = parseConfiguration(`
webhooks:
  events:
    - { name: deploy-failed, token: ${TOKEN}, state: { red: blink, yellow: on } }
    - { name: all-good, token: ${OTHER}, state: { green: on } }
`);

describe('WebhooksService', () => {
  let device: DeviceSimulator;
  let signalTower: SignalTowerService;
  let webhooks: WebhooksService;

  beforeEach(() => {
    device = new DeviceSimulator();
    signalTower = new SignalTowerService(new SerialQueue(device), new ConfigService(config));
    webhooks = new WebhooksService(new ConfigService(config), signalTower);
  });

  afterEach(() => vi.restoreAllMocks());

  it('switches to the state of the event, colors left out off', async () => {
    await signalTower.update({ green: 'on' }, 'auto');
    await expect(webhooks.trigger('deploy-failed', TOKEN)).resolves.toEqual({
      red: 'blink',
      yellow: 'on',
      green: 'off',
    });
    expect(signalTower.getState()).toEqual({ red: 'blink', yellow: 'on', green: 'off' });
  });

  it('counts as a manual change, so Gatus pauses', async () => {
    expect(signalTower.lastManualChangeAt).toBeUndefined();
    await webhooks.trigger('all-good', OTHER);
    expect(signalTower.lastManualChangeAt).toBeInstanceOf(Date);
  });

  it.each([
    ['an unknown name', 'nope', TOKEN],
    ['the token of another event', 'deploy-failed', OTHER],
    ['a token that only starts right', 'deploy-failed', TOKEN.slice(0, 31)],
    ['a name from Object.prototype', 'constructor', TOKEN],
    ['__proto__', '__proto__', TOKEN],
  ])('answers 404 for %s, and leaves the lamp as it is', async (_, name, token) => {
    const error = await webhooks.trigger(name, token).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).message).toBe('Unknown event or wrong token');
    expect(signalTower.getState()).toEqual({ red: 'off', yellow: 'off', green: 'off' });
    expect(signalTower.lastManualChangeAt).toBeUndefined();
  });

  it('answers 502 when the device rejects the command', async () => {
    device.failure = 'error';
    await expect(webhooks.trigger('deploy-failed', TOKEN)).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it('takes over a new config', async () => {
    webhooks.applyConfig({ events: [{ name: 'new', token: OTHER, state: { yellow: 'blink' } }] });
    await expect(webhooks.trigger('deploy-failed', TOKEN)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(webhooks.trigger('new', OTHER)).resolves.toMatchObject({ yellow: 'blink' });
  });

  it('logs the name, never the token', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await webhooks.trigger('deploy-failed', TOKEN);
    expect(log).toHaveBeenCalledWith('Webhook "deploy-failed" triggered');
    expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN);
  });
});
