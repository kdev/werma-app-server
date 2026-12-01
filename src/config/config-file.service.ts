import { createHash } from 'node:crypto';
import { chmod, copyFile, open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  type OnModuleDestroy,
} from '@nestjs/common';
import { Subject, type Observable } from 'rxjs';
import { isMap, isNode, isScalar, isSeq, parseDocument, visit, type Document } from 'yaml';
import { configFile, parseConfiguration, type AppConfig } from './configuration.js';
import { isPlainObject, valueAt, type Path } from './object-path.js';

export const fileName = () => basename(configFile());

export const conflict = () =>
  new ConflictException(`${fileName()} was changed in the meantime, reload it`);

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * Writes `value` to `path`, but only replaces nodes whose value changes. Comments and the
 * formatting of everything else in the document stay as they are.
 */
export const syncIn = (doc: Document, path: Path, value: unknown): void => {
  const node = doc.getIn(path, true);
  if (isPlainObject(value) && isMap(node)) {
    const gone = node.items.filter(
      ({ key }) => !Object.hasOwn(value, String(isScalar(key) ? key.value : key)),
    );
    for (const { key } of gone) node.delete(key);
    for (const [key, item] of Object.entries(value)) syncIn(doc, [...path, key], item);
    return;
  }
  if (Array.isArray(value) && isSeq(node)) {
    node.items.splice(value.length);
    value.forEach((item, i) => syncIn(doc, [...path, i], item));
    return;
  }
  if (isScalar(node) && node.value === value) return;
  if (isScalar(node) && typeof node.value === typeof value && typeof value !== 'object') {
    node.value = value;
    return;
  }
  doc.setIn(path, createNode(doc, value));
};

// Lamp states stay on one line, like `state: { green: on }` in config.example.yaml.
const FLOW_KEYS = new Set(['state']);

const createNode = (doc: Document, value: unknown) => {
  const node = doc.createNode(value);
  visit(node, {
    Pair(_, pair) {
      if (isScalar(pair.key) && FLOW_KEYS.has(String(pair.key.value)) && isMap(pair.value)) {
        pair.value.flow = true;
      }
    },
  });
  return node;
};

export interface ConfigFile {
  // SHA-256 of the file
  version: string;
  // As written in the file, ${VAR} not replaced
  raw: Record<string, unknown>;
  // As the server uses it, ${VAR} replaced
  config: AppConfig;
}

const STRINGIFY = { lineWidth: 0 };

const writeKey = (doc: Document, text: string, key: string, value: unknown): string => {
  if (value === undefined) {
    if (!doc.has(key)) return text;
    doc.delete(key);
    return doc.toString(STRINGIFY);
  }
  if (isDeepStrictEqual(valueAt(doc.toJS(), [key]), value)) return text;
  syncIn(doc, [key], value);
  return render(text, doc, [key]);
};

export const render = (original: string, doc: Document, path: Path): string => {
  const full = doc.toString(STRINGIFY);
  const before = parseDocument(original).getIn(path, true);
  const after = parseDocument(full).getIn(path, true);
  if (!isNode(before) || !isNode(after) || !before.range || !after.range) return full;

  const spliced =
    original.slice(0, before.range[0]) +
    full.slice(after.range[0], after.range[2]) +
    original.slice(before.range[2]);
  const check = parseDocument(spliced);
  return check.errors.length === 0 && isDeepStrictEqual(check.toJS(), doc.toJS()) ? spliced : full;
};

// Reads config.yaml (see CONFIG_FILE) and writes its top-level sections.
@Injectable()
export class ConfigFileService implements OnModuleDestroy {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly saved = new Subject<AppConfig>();

  // Emits the config after every write, so services can take it over without a restart.
  readonly changes: Observable<AppConfig> = this.saved.asObservable();

  private get path() {
    return configFile();
  }

  onModuleDestroy() {
    this.saved.complete();
  }

  async read(): Promise<ConfigFile> {
    const text = await this.readText();
    const raw: unknown = this.parse(text).toJS();
    let config: AppConfig;
    try {
      config = parseConfiguration(text);
    } catch (error) {
      throw new InternalServerErrorException(this.withoutPath(error));
    }
    return { version: sha256(text), raw: isPlainObject(raw) ? raw : {}, config };
  }

  /**
   * Replaces the given top-level sections, `undefined` removes one. Sections left out stay byte
   * for byte as they are, and so do comments and unchanged values within the written ones.
   */
  write(version: string, sections: Record<string, unknown>): Promise<AppConfig> {
    return this.exclusive(async () => {
      const text = await this.readText();
      if (sha256(text) !== version) throw conflict();
      let newText = text;
      for (const [key, value] of Object.entries(sections)) {
        newText = writeKey(this.parse(newText), newText, key, value);
      }
      let config: AppConfig;
      try {
        config = parseConfiguration(newText);
      } catch (error) {
        throw new BadRequestException(this.withoutPath(error));
      }
      if (newText !== text) await this.replaceFile(newText, text !== '');
      this.saved.next(config);
      return config;
    });
  }

  // Names the file, not where it lies on the server.
  private withoutPath(error: unknown) {
    return (error as Error).message.replace(this.path, fileName());
  }

  private parse(text: string) {
    const doc = parseDocument(text);
    if (doc.errors.length > 0) {
      throw new InternalServerErrorException(
        `${fileName()} is not valid YAML: ${doc.errors[0].message}`,
      );
    }
    return doc;
  }

  private async readText(): Promise<string> {
    try {
      return await readFile(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  }

  private async replaceFile(text: string, keepBackup: boolean) {
    const path = this.path;
    const temp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
    const handle = await open(temp, 'w', 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      if (keepBackup) {
        await copyFile(path, `${path}.bak`);
        await chmod(`${path}.bak`, 0o600);
      }
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  // One write at a time, so two saves cannot both pass the version check.
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}
