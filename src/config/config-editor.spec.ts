import { BadRequestException } from '@nestjs/common';
import { ConfigUpdateSchema, ConfigViewSchema, type ConfigUpdate } from './config-editor.dto.js';
import {
  EDITABLE_SECTIONS,
  FILE_ONLY,
  mergeUpdate,
  pendingRestart,
  toView,
} from './config-editor.js';
import { parseConfiguration } from './configuration.js';
import type { WebhooksConfig } from '../webhooks/webhooks-config.js';

// As read from config.yaml, ${VAR} not yet replaced
const stored = (): Record<string, unknown> => ({
  admin: { passwordHash: 'scrypt$16384$8$1$c2FsdA==$a2V5' },
  signalTower: { serialPort: '${SERIAL_PORT}' },
  statusPages: {
    gatus: {
      instances: [
        {
          name: 'work',
          url: 'http://10.0.0.5:8080',
          headers: { Authorization: 'Basic ${GATUS_WORK_AUTH}' },
        },
      ],
      thresholds: [{ minPercent: 0, state: { red: 'blink' } }],
      onError: { state: { red: 'on' } },
      allowedHosts: ['10.0.0.5', '*.lan'],
    },
  },
});

// What the editor sends back after loading `stored` without changes
const unchanged = (): ConfigUpdate =>
  ConfigUpdateSchema.parse({
    server: { port: 3000 },
    signalTower: {
      serialPort: '${SERIAL_PORT}',
      pollIntervalSeconds: 5,
      simulator: { failure: 'none', failureRate: 1, latencyMs: 0, echo: false },
    },
    statusPages: {
      gatus: {
        pollIntervalSeconds: 30,
        requestTimeoutSeconds: 5,
        manualPauseMinutes: 10,
        instances: [
          { name: 'work', url: 'http://10.0.0.5:8080', headers: [{ name: 'Authorization' }] },
        ],
        thresholds: [{ minPercent: 0, state: { red: 'blink' } }],
        onError: { state: { red: 'on' } },
      },
    },
    webhooks: { events: [] },
  });

const TOKEN = 'a'.repeat(32);

const messages = (fn: () => unknown): string[] => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return ((error as BadRequestException).getResponse() as { message: string[] }).message;
  }
  throw new Error('did not throw');
};

describe('FILE_ONLY', () => {
  it('are never part of the view', () => {
    const text = JSON.stringify(toView(stored()));
    expect(text).not.toContain('scrypt');
    expect(text).not.toContain('allowedHosts');
    expect(text).not.toContain('*.lan');
  });

  it.each([
    ['admin', (u: Record<string, unknown>) => (u.admin = { passwordHash: 'x' })],
    [
      'statusPages.gatus.allowedHosts',
      (u: Record<string, unknown>) =>
        ((u.statusPages as { gatus: Record<string, unknown> }).gatus.allowedHosts = ['evil']),
    ],
  ])('%s cannot be sent', (_, add) => {
    const update = structuredClone(unchanged()) as unknown as Record<string, unknown>;
    add(update);
    const result = ConfigUpdateSchema.safeParse(update);
    expect(result.error?.issues[0]).toMatchObject({ code: 'unrecognized_keys' });
  });

  it('lists every top-level section that is not file-only as editable', () => {
    expect(EDITABLE_SECTIONS).toEqual(Object.keys(ConfigUpdateSchema.shape));
    expect(EDITABLE_SECTIONS).toEqual(Object.keys(ConfigViewSchema.shape));
    expect(EDITABLE_SECTIONS).not.toContain('admin');
    expect(FILE_ONLY).toContain('admin');
  });
});

describe('toView', () => {
  it('fills in the defaults and shows a missing Gatus section as null', () => {
    const view = toView({});
    expect(view.server.port).toBe(3000);
    expect(view.signalTower.simulator.failure).toBe('none');
    expect(view.statusPages.gatus).toBeNull();
    expect(view.webhooks).toEqual({ events: [] });
  });

  it('shows ${VAR} as written, header values not at all', () => {
    const view = toView(stored());
    expect(view.signalTower.serialPort).toBe('${SERIAL_PORT}');
    expect(view.statusPages.gatus?.instances[0].headers).toEqual([
      { name: 'Authorization', fromEnv: true },
    ]);
    expect(JSON.stringify(view)).not.toContain('GATUS_WORK_AUTH');
  });

  it('fails on an invalid file', () => {
    expect(() => toView({ server: { port: 'x' } })).toThrow('invalid');
  });
});

describe('mergeUpdate', () => {
  it('keeps stored values and the file-only settings, and adds no defaults', () => {
    const sections = mergeUpdate(stored(), unchanged());
    expect(sections.server).toBeUndefined();
    expect(sections.signalTower).toEqual({ serialPort: '${SERIAL_PORT}' });
    expect(sections.statusPages).toEqual(stored().statusPages);
    expect(sections.webhooks).toBeUndefined(); // no events, and the file had no section
    expect(sections).not.toHaveProperty('admin');
  });

  it('writes a default once the file has the key', () => {
    const file = stored();
    file.server = { port: 3000 };
    expect(mergeUpdate(file, unchanged()).server).toEqual({ port: 3000 });
  });

  it('writes values that differ from the default', () => {
    const update = unchanged();
    update.server.port = 8080;
    update.signalTower.simulator.latencyMs = 50;
    const sections = mergeUpdate(stored(), update);
    expect(sections.server).toEqual({ port: 8080 });
    expect(sections.signalTower).toEqual({
      serialPort: '${SERIAL_PORT}',
      simulator: { latencyMs: 50 },
    });
  });

  it.each([
    [
      'a header value',
      (u: ConfigUpdate) =>
        (u.statusPages.gatus!.instances[0].headers = [{ name: 'X', value: '${HOME}' }]),
      'statusPages.gatus.instances.0.headers.0.value',
    ],
    [
      'a new URL',
      (u: ConfigUpdate) =>
        (u.statusPages.gatus!.instances[0].url = 'https://x.lan/?k=${GATUS_WORK_AUTH}'),
      'statusPages.gatus.instances.0.url',
    ],
    [
      'a name',
      (u: ConfigUpdate) => (u.statusPages.gatus!.instances[0].name = '${GATUS_WORK_AUTH}'),
      'statusPages.gatus.instances.0.name',
    ],
    [
      'the serial port',
      (u: ConfigUpdate) => (u.signalTower.serialPort = '${GATUS_WORK_AUTH}'),
      'signalTower.serialPort',
    ],
    [
      'a webhook token',
      (u: ConfigUpdate) =>
        (u.webhooks.events = [{ name: 'deploy', token: '${GATUS_WORK_AUTH}', state: {} }]),
      'webhooks.events.0.token',
    ],
  ])('rejects a new "${" in %s', (_, change, path) => {
    const update = unchanged();
    change(update);
    expect(messages(() => mergeUpdate(stored(), update))).toContainEqual(
      expect.stringMatching(new RegExp(`^${path.replaceAll('.', '\\.')}: "\\$\\{" is not allowed`)),
    );
  });

  it('reports Gatus errors with the full path', () => {
    const update = unchanged();
    update.statusPages.gatus!.instances[0].url = 'http://evil.example.com';
    expect(messages(() => mergeUpdate(stored(), update))).toEqual([
      'statusPages.gatus.instances.0.url: the host is not in allowedHosts (config.yaml)',
      'statusPages.gatus.instances.0.headers.0.value: the URL points to another server, enter "Authorization" again',
    ]);
  });

  it('removes the Gatus section when it is null', () => {
    const file = stored();
    delete (file.statusPages as { gatus: Record<string, unknown> }).gatus.allowedHosts;
    const update = unchanged();
    update.statusPages.gatus = null;
    expect(mergeUpdate(file, update).statusPages).toBeUndefined();
  });

  it('does not drop allowedHosts by removing the Gatus section', () => {
    const update = unchanged();
    update.statusPages.gatus = null;
    expect(messages(() => mergeUpdate(stored(), update))).toEqual([
      'statusPages.gatus: config.yaml sets allowedHosts here, which can only be changed in the file. Remove it there first.',
    ]);
  });
});

describe('webhooks', () => {
  const withWebhooks = () => ({
    ...stored(),
    webhooks: {
      events: [
        { name: 'deploy', token: TOKEN, state: { red: 'blink' } },
        { name: 'build', token: '${BUILD_TOKEN}', state: { green: 'on' } },
      ],
    } satisfies WebhooksConfig,
  });

  it('shows the events with their tokens, ${VAR} as written', () => {
    expect(toView(withWebhooks()).webhooks).toEqual(withWebhooks().webhooks);
  });

  it('writes the events and keeps a stored ${VAR} token', () => {
    const update = unchanged();
    update.webhooks = withWebhooks().webhooks;
    expect(mergeUpdate(withWebhooks(), update).webhooks).toEqual(withWebhooks().webhooks);
  });

  it('writes a new event to a file without the section', () => {
    const update = unchanged();
    update.webhooks.events = [{ name: 'deploy', token: TOKEN, state: { red: 'on' } }];
    expect(mergeUpdate(stored(), update).webhooks).toEqual({ events: update.webhooks.events });
  });

  it('keeps an empty list once the file has the section', () => {
    expect(mergeUpdate(withWebhooks(), unchanged()).webhooks).toEqual({ events: [] });
  });
});

describe('pendingRestart', () => {
  it('lists the startup settings that differ from the running ones', () => {
    const running = parseConfiguration('');
    const saved = parseConfiguration(`
server: { port: 8080 }
signalTower: { pollIntervalSeconds: 1, simulator: { echo: true } }
`);
    expect(pendingRestart(saved, running)).toEqual(['server.port', 'signalTower.simulator']);
    expect(pendingRestart(running, running)).toEqual([]);
  });
});
