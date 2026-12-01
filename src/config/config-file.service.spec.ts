import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { firstValueFrom } from 'rxjs';
import { parse } from 'yaml';
import { ConfigFileService } from './config-file.service.js';

const original = `# Lamp settings
signalTower:
  serialPort: simulator # no lamp attached

statusPages:
  gatus:
    pollIntervalSeconds: 30 # every half minute
    # the instances to ask
    instances:
      - name: home # at home
        url: http://home.lan
        headers:
          Authorization: Bearer \${TOKEN}
    thresholds:
      - minPercent: 100
        state: { green: on }
      - minPercent: 0
        state: { red: blink }
    onError:
      state: { yellow: on }
`;

const section = () => parse(original).statusPages.gatus;
const gatus = (value: unknown) => ({ statusPages: { gatus: value } });
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('ConfigFileService', () => {
  let dir: string;
  let file: string;
  let service: ConfigFileService;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'config-file-'));
    file = join(dir, 'config.yaml');
    vi.stubEnv('CONFIG_FILE', file);
    vi.stubEnv('TOKEN', 'secret');
    service = new ConfigFileService();
  });

  afterEach(() => vi.unstubAllEnvs());

  it('reads the file as written and as used', async () => {
    await writeFile(file, original);
    const { version, raw, config } = await service.read();
    expect(version).toBe(sha256(original));
    expect(raw).toEqual(parse(original));
    expect(JSON.stringify(raw)).toContain('${TOKEN}');
    expect(config.statusPages?.gatus?.instances[0].headers).toEqual({
      Authorization: 'Bearer secret',
    });
    expect(config.server.port).toBe(3000); // defaults filled in
  });

  it('reads a missing file as empty', async () => {
    const { version, raw, config } = await service.read();
    expect(version).toBe(sha256(''));
    expect(raw).toEqual({});
    expect(config.signalTower.serialPort).toBe('COM5');
  });

  it('fails with 500 on an invalid file, naming only the file', async () => {
    await writeFile(file, 'server: { port: -1 }\n');
    const error = await service.read().catch((e: Error) => e);
    expect(error).toBeInstanceOf(InternalServerErrorException);
    expect((error as Error).message).toContain('Invalid config.yaml');
    expect((error as Error).message).not.toContain(dir);
  });

  it('changes only what differs and keeps the comments', async () => {
    await writeFile(file, original);
    const { version } = await service.read();
    const value = section();
    value.pollIntervalSeconds = 60;
    value.thresholds[0].state = { green: 'blink' };
    value.instances.push({ name: 'work', url: 'http://work.lan' });
    value.thresholds.push({
      minPercent: 0,
      state: { yellow: 'on', red: 'on' },
    });
    value.thresholds[1].minPercent = 50;

    const config = await service.write(version, gatus(value));

    expect(config.statusPages?.gatus?.pollIntervalSeconds).toBe(60);
    expect(config.statusPages?.gatus?.instances[0].headers).toEqual({
      Authorization: 'Bearer secret',
    });
    const text = await readFile(file, 'utf8');
    for (const comment of [
      '# Lamp settings',
      '# no lamp attached',
      '# every half minute',
      '# the instances to ask',
      '# at home',
    ]) {
      expect(text).toContain(comment);
    }
    expect(text).toContain('pollIntervalSeconds: 60 # every half minute');
    expect(text).toContain('Authorization: Bearer ${TOKEN}');
    expect(text).toContain('state: { green: blink }');
    expect(text).toContain('state: { yellow: on, red: on }'); // new items in the same style
    expect(parse(text).statusPages.gatus).toEqual(value);
  });

  it('keeps sections it does not write byte for byte', async () => {
    const example = await readFile('config.example.yaml', 'utf8');
    await writeFile(file, example);
    vi.stubEnv('GATUS_WORK_AUTH', 'x');
    const { version, raw } = await service.read();
    const value = structuredClone((raw.statusPages as { gatus: Record<string, unknown> }).gatus);
    value.manualPauseMinutes = 3;

    await service.write(version, gatus(value));

    const text = await readFile(file, 'utf8');
    const head = example.slice(0, example.indexOf('    pollIntervalSeconds: 30'));
    expect(text.startsWith(head)).toBe(true); // incl. "pollIntervalSeconds: 5       # how often"
    expect(text).toContain('manualPauseMinutes: 3');
    expect(parse(text).statusPages.gatus).toEqual(value);
  });

  it('writes several sections at once and leaves an unchanged one as it is', async () => {
    await writeFile(file, original);
    const { version, raw } = await service.read();

    await service.write(version, {
      server: { port: 8080 },
      signalTower: { ...(raw.signalTower as object), pollIntervalSeconds: 2 },
      statusPages: raw.statusPages,
    });

    const text = await readFile(file, 'utf8');
    expect(text.startsWith('# Lamp settings\n')).toBe(true);
    expect(text).toContain('serialPort: simulator # no lamp attached\n  pollIntervalSeconds: 2');
    expect(text).toContain('\nserver:\n  port: 8080\n');
    expect(text).toContain(original.slice(original.indexOf('statusPages:')));
  });

  it('removes a section that is undefined', async () => {
    await writeFile(file, original);
    const { version } = await service.read();

    const config = await service.write(version, { statusPages: undefined });

    expect(config.statusPages).toBeUndefined();
    const text = await readFile(file, 'utf8');
    expect(parse(text)).toEqual({ signalTower: { serialPort: 'simulator' } });
    expect(text).toContain('# no lamp attached');
  });

  it('writes the whole file if the section cannot be spliced in', async () => {
    const fourSpaces = `statusPages:
    gatus:
        # the instances to ask
        instances:
            -   name: home
                url: http://home.lan
        thresholds:
            -   minPercent: 0
                state: { red: blink }
        onError:
            state: { yellow: on }
`;
    await writeFile(file, fourSpaces);
    const { version, raw } = await service.read();
    const value = {
      ...(raw.statusPages as { gatus: object }).gatus,
      manualPauseMinutes: 3,
    };

    await service.write(version, gatus(value));

    const text = await readFile(file, 'utf8');
    expect(parse(text).statusPages.gatus).toEqual(value);
    expect(text).toContain('# the instances to ask');
    expect(text).toContain('\n  gatus:\n'); // written anew with the default indentation
  });

  it('removes keys and list items that are gone', async () => {
    await writeFile(file, original);
    const { version } = await service.read();
    const value = section();
    delete value.pollIntervalSeconds;
    delete value.instances[0].headers;
    value.thresholds = [{ minPercent: 0, state: { red: 'on' } }];

    await service.write(version, gatus(value));

    expect(parse(await readFile(file, 'utf8')).statusPages.gatus).toEqual(value);
  });

  it('keeps the old file as .bak and writes with mode 600', async () => {
    await writeFile(file, original, { mode: 0o644 });
    const { version } = await service.read();
    await service.write(version, gatus({ ...section(), manualPauseMinutes: 5 }));

    expect(await readFile(`${file}.bak`, 'utf8')).toBe(original);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(`${file}.bak`)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(['config.yaml', 'config.yaml.bak']);
  });

  it('does not touch the file if nothing changes', async () => {
    await writeFile(file, original);
    const { version, raw } = await service.read();
    await service.write(version, { signalTower: raw.signalTower });
    expect(await readdir(dir)).toEqual(['config.yaml']);
  });

  it('creates the file if it does not exist', async () => {
    const { version } = await service.read();
    await service.write(version, gatus(section()));

    expect(parse(await readFile(file, 'utf8'))).toEqual(gatus(section()));
    expect(await readdir(dir)).toEqual(['config.yaml']);
  });

  it('tells subscribers about the saved config', async () => {
    await writeFile(file, original);
    const { version } = await service.read();
    const next = firstValueFrom(service.changes);

    await service.write(version, gatus({ ...section(), manualPauseMinutes: 7 }));

    expect((await next).statusPages?.gatus?.manualPauseMinutes).toBe(7);
  });

  it('refuses to overwrite a newer file', async () => {
    await writeFile(file, original);
    const { version } = await service.read();
    await writeFile(file, `${original}\n# edited by hand\n`);

    const error = await service.write(version, gatus(section())).catch((e: Error) => e);
    expect(error).toBeInstanceOf(ConflictException);
    // names the file, not where it lies on the server
    expect((error as Error).message).toBe('config.yaml was changed in the meantime, reload it');
    expect(await readFile(file, 'utf8')).toContain('# edited by hand');
  });

  it('lets only the first of two saves with the same version through', async () => {
    await writeFile(file, original);
    const { version } = await service.read();
    const results = await Promise.allSettled([
      service.write(version, gatus({ ...section(), manualPauseMinutes: 1 })),
      service.write(version, gatus({ ...section(), manualPauseMinutes: 2 })),
    ]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(parse(await readFile(file, 'utf8')).statusPages.gatus.manualPauseMinutes).toBe(1);
  });

  it('does not write an invalid config', async () => {
    await writeFile(file, original);
    const { version } = await service.read();
    const value = { ...section(), thresholds: [{ minPercent: 50, state: {} }] };

    await expect(service.write(version, gatus(value))).rejects.toThrow(BadRequestException);
    expect(await readFile(file, 'utf8')).toBe(original);
    expect(await readdir(dir)).toEqual(['config.yaml']);
  });

  it('does not write a config that needs a missing environment variable', async () => {
    await writeFile(file, original);
    const { version } = await service.read();
    vi.stubEnv('TOKEN', undefined);

    await expect(service.write(version, gatus(section()))).rejects.toThrow('TOKEN is not set');
  });
});
