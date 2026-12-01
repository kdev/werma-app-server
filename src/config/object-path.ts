import { isDeepStrictEqual } from 'node:util';

// Helpers for plain values as read from YAML (objects, arrays, scalars).

export type Path = (string | number)[];

export const toPath = (dotted: string): Path => dotted.split('.');

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const valueAt = (value: unknown, path: Path): unknown =>
  path.reduce<unknown>(
    (current, key) =>
      current !== null && typeof current === 'object'
        ? (current as Record<string | number, unknown>)[key]
        : undefined,
    value,
  );

// Removes the key at `path` in place, if its parent is an object.
export const deleteAt = (value: unknown, path: Path): void => {
  const parent = valueAt(value, path.slice(0, -1));
  if (isPlainObject(parent)) delete parent[path.at(-1)!];
};

// The dotted paths whose values differ. Objects are compared key by key, arrays as a whole.
export const changedPaths = (before: unknown, after: unknown, path: Path = []): string[] => {
  if (isDeepStrictEqual(before, after)) return [];
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].flatMap((key) => changedPaths(before[key], after[key], [...path, key]));
  }
  return [path.join('.')];
};
