import { isDeepStrictEqual } from 'node:util';
import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { mergeGatusUpdate, toGatusView } from '../gatus/gatus-config-merge.js';
import type { ConfigUpdate, ConfigView } from './config-editor.dto.js';
import { AppConfigSchema } from './configuration.js';
import {
  deleteAt,
  isPlainObject,
  toPath,
  valueAt,
  type Path,
} from './object-path.js';

/**
 * Settings the editor API (GET/PUT /config) never reads or writes. They can only be changed in
 * config.yaml itself. The list is kept in code on purpose, so the config cannot unlock itself.
 * Changing it also needs ConfigViewSchema and ConfigUpdateSchema (config-editor.dto.ts) adjusted.
 */
export const FILE_ONLY = ['admin', 'statusPages.gatus.allowedHosts'] as const;

// Only read on startup: saved right away, but in use after a restart of the server.
export const RESTART_REQUIRED = [
  'server.port',
  'signalTower.serialPort',
  'signalTower.simulator',
] as const;

// The top-level sections the editor writes. A section that is entirely file-only stays untouched.
export const EDITABLE_SECTIONS = Object.keys(AppConfigSchema.shape).filter(
  (key) => !(FILE_ONLY as readonly string[]).includes(key),
);

export type RawSections = Record<string, unknown>;

const NO_PLACEHOLDER =
  '"${" is not allowed here, environment variables can only be set in config.yaml';

const invalid = (error: z.ZodError) => new Error(`invalid:\n${z.prettifyError(error)}`);

const withoutFileOnly = (raw: unknown): unknown => {
  const copy = structuredClone(raw ?? {});
  for (const path of FILE_ONLY) deleteAt(copy, toPath(path));
  return copy;
};

// What GET /config returns: defaults filled in, file-only settings and header values left out.
export const toView = (raw: unknown): ConfigView => {
  const result = AppConfigSchema.safeParse(withoutFileOnly(raw));
  if (!result.success) throw invalid(result.error);
  const { server, signalTower, statusPages, webhooks } = result.data;
  const gatus = statusPages?.gatus;
  return {
    server,
    signalTower,
    statusPages: { gatus: gatus ? toGatusView(gatus) : null },
    webhooks,
  };
};

/**
 * "${" reads an environment variable (see substituteEnv in configuration.ts). The API must not add
 * one: it could read any variable into a value that is sent elsewhere or shown. A value may keep
 * its "${...}" only if the file has exactly this value at the same place.
 */
const placeholderErrors = (value: unknown, stored: unknown, path: Path = []): string[] => {
  if (typeof value === 'string') {
    return value.includes('${') && valueAt(stored, path) !== value
      ? [`${path.join('.')}: ${NO_PLACEHOLDER}`]
      : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => placeholderErrors(item, stored, [...path, i]));
  }
  if (isPlainObject(value)) {
    return Object.entries(value).flatMap(([key, item]) =>
      placeholderErrors(item, stored, [...path, key]),
    );
  }
  return [];
};

// Puts the file-only values back into the sections that are written.
const restoreFileOnly = (stored: unknown, sections: RawSections): string[] =>
  FILE_ONLY.map(toPath).flatMap((path) => {
    const kept = valueAt(stored, path);
    if (kept === undefined || !EDITABLE_SECTIONS.includes(String(path[0]))) return [];
    const parentPath = path.slice(0, -1);
    const parent = valueAt(sections, parentPath);
    if (!isPlainObject(parent)) {
      return [
        `${parentPath.join('.')}: config.yaml sets ${String(path.at(-1))} here, which can only be changed in the file. Remove it there first.`,
      ];
    }
    parent[String(path.at(-1))] = kept;
    return [];
  });

/**
 * Leaves out values the file did not have, as long as that does not change the config (they are
 * the defaults). Saving then keeps config.yaml as short as it was.
 */
const pruneDefaults = (sections: RawSections, stored: unknown): RawSections => {
  const target = AppConfigSchema.safeParse(sections);
  if (!target.success) return sections; // reported when the file is written
  let result = structuredClone(sections);

  const visit = (path: Path) => {
    const value = valueAt(result, path);
    if (isPlainObject(value)) for (const key of Object.keys(value)) visit([...path, key]);
    if (path.length === 0 || valueAt(stored, path) !== undefined) return;
    const current = valueAt(result, path);
    if (isPlainObject(current) && Object.keys(current).length > 0) return;
    const candidate = structuredClone(result);
    deleteAt(candidate, path);
    const parsed = AppConfigSchema.safeParse(candidate);
    if (parsed.success && isDeepStrictEqual(parsed.data, target.data)) result = candidate;
  };
  visit([]);
  return result;
};

/**
 * Turns an update from the editor into the sections for config.yaml (see EDITABLE_SECTIONS).
 * Fails with 400 if the update adds a "${", breaks a Gatus rule (see mergeGatusUpdate) or would
 * drop a file-only setting.
 */
export const mergeUpdate = (stored: Record<string, unknown>, update: ConfigUpdate): RawSections => {
  const errors = placeholderErrors(update, stored);

  let statusPages: RawSections | undefined;
  if (update.statusPages.gatus) {
    const { gatus, errors: gatusErrors } = mergeGatusUpdate(
      valueAt(stored, ['statusPages', 'gatus']),
      update.statusPages.gatus,
    );
    errors.push(...gatusErrors.map((error) => `statusPages.gatus.${error}`));
    statusPages = { gatus };
  }

  const sections: RawSections = {
    server: update.server,
    signalTower: update.signalTower,
    statusPages,
    // Every editable section has to be here, a missing one would be removed from the file.
    webhooks: update.webhooks,
  };
  errors.push(...restoreFileOnly(stored, sections));
  if (errors.length > 0) throw new BadRequestException(errors);
  return pruneDefaults(sections, stored);
};

// The RESTART_REQUIRED settings whose saved value differs from the one the server runs with.
export const pendingRestart = (saved: unknown, running: unknown): string[] =>
  RESTART_REQUIRED.filter(
    (path) => !isDeepStrictEqual(valueAt(saved, toPath(path)), valueAt(running, toPath(path))),
  );
