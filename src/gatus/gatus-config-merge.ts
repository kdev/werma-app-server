import type { z } from 'zod';
import type { GatusConfig, GatusConfigSchema } from './gatus-config.js';
import type { GatusConfigUpdate, GatusConfigView } from './gatus-config.dto.js';

const PLACEHOLDER = '${';

export type RawGatusConfig = z.input<typeof GatusConfigSchema>;

export const toGatusView = (config: GatusConfig): GatusConfigView => ({
  pollIntervalSeconds: config.pollIntervalSeconds,
  requestTimeoutSeconds: config.requestTimeoutSeconds,
  manualPauseMinutes: config.manualPauseMinutes,
  instances: config.instances.map(({ name, url, headers }) => ({
    name,
    url,
    headers: Object.entries(headers).map(([header, value]) => ({
      name: header,
      fromEnv: value.includes(PLACEHOLDER),
    })),
  })),
  thresholds: config.thresholds,
  onError: config.onError,
});

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

// allowedHosts exactly as written in the file. Read without validating the rest of the section,
// so that a broken section elsewhere can never drop the allowlist.
const storedAllowedHosts = (storedRaw: unknown): string[] => {
  const hosts =
    storedRaw !== null && typeof storedRaw === 'object'
      ? (storedRaw as { allowedHosts?: unknown }).allowedHosts
      : undefined;
  return Array.isArray(hosts)
    ? hosts.filter((host) => typeof host === 'string').map((host) => host.trim().toLowerCase())
    : [];
};

// "status.example.com" matches exactly, "*.lan" matches every host ending in ".lan".
const hostAllowed = (url: string, allowedHosts: string[]) => {
  const host = new URL(url).hostname.toLowerCase();
  return allowedHosts.some((pattern) =>
    pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern,
  );
};

const isStoredInstance = (
  value: unknown,
): value is { name: string; url: string; headers?: Record<string, string> } =>
  value !== null &&
  typeof value === 'object' &&
  typeof (value as { name?: unknown }).name === 'string' &&
  typeof (value as { url?: unknown }).url === 'string';

/**
 * Turns the Gatus part of an update into the section for config.yaml. Reports (paths relative to
 * the section) if the update
 * - keeps a stored header value although the URL now points to another server (origin)
 * - keeps a header value that was never stored
 * - uses a host outside allowedHosts (if config.yaml sets it)
 * "${" and allowedHosts itself are handled for the whole config in src/config/config-editor.ts.
 */
export const mergeGatusUpdate = (
  storedRaw: unknown,
  update: GatusConfigUpdate,
): { gatus: RawGatusConfig; errors: string[] } => {
  const allowedHosts = storedAllowedHosts(storedRaw);
  const storedInstances = (storedRaw as { instances?: unknown } | null | undefined)?.instances;
  const stored = new Map(
    (Array.isArray(storedInstances) ? storedInstances.filter(isStoredInstance) : []).map(
      (instance) => [instance.name, instance],
    ),
  );
  const errors: string[] = [];

  const instances = update.instances.map((instance, i) => {
    const path = `instances.${i}`;
    const previous = stored.get(instance.previousName ?? instance.name);
    const urlUnchanged = instance.url === previous?.url;
    if (!urlUnchanged && allowedHosts.length > 0 && !hostAllowed(instance.url, allowedHosts)) {
      errors.push(`${path}.url: the host is not in allowedHosts (config.yaml)`);
    }
    // Stored secrets only ever go to the server they were entered for.
    const sameServer =
      previous !== undefined && (urlUnchanged || originOf(previous.url) === originOf(instance.url));

    const headers: Record<string, string> = {};
    instance.headers.forEach(({ name, value }, j) => {
      if (value !== undefined) {
        headers[name] = value;
        return;
      }
      const headerPath = `${path}.headers.${j}.value`;
      const kept = previous?.headers?.[name];
      if (typeof kept !== 'string') {
        errors.push(`${headerPath}: "${name}" has no stored value, enter one`);
      } else if (!sameServer) {
        errors.push(`${headerPath}: the URL points to another server, enter "${name}" again`);
      } else {
        headers[name] = kept;
      }
    });

    return Object.keys(headers).length > 0
      ? { name: instance.name, url: instance.url, headers }
      : { name: instance.name, url: instance.url };
  });

  return {
    gatus: {
      pollIntervalSeconds: update.pollIntervalSeconds,
      requestTimeoutSeconds: update.requestTimeoutSeconds,
      manualPauseMinutes: update.manualPauseMinutes,
      instances,
      thresholds: update.thresholds,
      onError: update.onError,
    },
    errors,
  };
};
