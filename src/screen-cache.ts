import type { Connection } from './types';

const LIMIT = 80;
let scope = '', entries = new Map<string, unknown>();

export function clearScreens(): void { entries = new Map(); }
export function scopeScreens(next: string): void {
  if (next === scope) return;
  scope = next;
  clearScreens();
}

export const screenKey = (name: string, connection: Connection, ...parts: string[]) => JSON.stringify([name, connection, ...parts]);
export const recall = <T>(key: string) => entries.get(key) as T | undefined;

export function screenWriter() {
  const own = entries;
  return {
    keep<T>(key: string, value: T): T {
      const before = own.get(key), kept = before !== undefined && JSON.stringify(before) === JSON.stringify(value) ? before as T : value;
      own.delete(key);
      own.set(key, kept);
      if (own.size > LIMIT) own.delete(own.keys().next().value!);
      return kept;
    },
    refused(key: string, error: unknown): boolean {
      const refused = [401, 403, 404].includes((error as { status?: number } | null)?.status || 0);
      if (refused) own.delete(key);
      return refused;
    },
  };
}
