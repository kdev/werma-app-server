import { z } from 'zod';
import type { GatusInstance } from './gatus-config.js';

export interface UpCount {
  up: number;
  total: number;
}

const StatusesSchema = z.array(
  z.object({
    results: z.array(z.object({ success: z.boolean() })).nullish(),
  }),
);

// Counts the monitors whose latest result succeeded. Monitors without any result yet are skipped.
export const countUp = (statuses: z.infer<typeof StatusesSchema>): UpCount => {
  let up = 0;
  let total = 0;
  for (const { results } of statuses) {
    const latest = results?.at(-1);
    if (!latest) continue;
    total++;
    if (latest.success) up++;
  }
  return { up, total };
};

export const fetchUpCount = async (
  instance: GatusInstance,
  timeoutMs: number,
): Promise<UpCount> => {
  const url = new URL('api/v1/endpoints/statuses?page=1&pageSize=1', withSlash(instance.url));
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: 'application/json', ...instance.headers },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
  } catch (error) {
    throw new Error(`${instance.name}: ${(error as Error).message}`);
  }
  if (!response.ok) {
    throw new Error(`${instance.name}: HTTP ${response.status}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`${instance.name}: response is not JSON`);
  }
  const statuses = StatusesSchema.safeParse(body);
  if (!statuses.success) {
    throw new Error(`${instance.name}: unexpected response format`);
  }
  return countUp(statuses.data);
};

const withSlash = (url: string) => (url.endsWith('/') ? url : `${url}/`);