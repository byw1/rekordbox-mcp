/** Per-plugin JSON storage in <companion folder>/plugin-data/<id>.json. */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PluginState } from './types.js';

const MAX_BYTES = 1_000_000;

export function pluginState(file: string): PluginState {
  // Read every time: Claude and the Stream Deck share this file.
  const read = (): Record<string, unknown> => {
    try {
      const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  return {
    get: <T>(key: string) => {
      const all = read();
      return Object.hasOwn(all, key) ? (all[key] as T) : undefined;
    },
    set: (key, value) => {
      const all = new Map(Object.entries(read()));
      if (value === undefined) all.delete(key);
      else all.set(key, value);
      const json = JSON.stringify(Object.fromEntries(all), null, 2);
      if (json.length > MAX_BYTES) throw new Error('A plugin can store at most 1 MB.');
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, json);
      renameSync(tmp, file);
    },
  };
}
