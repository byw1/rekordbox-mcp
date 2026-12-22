/** Checks a plugin's package.json and its definition, with errors a plugin author can act on. */
import { API_VERSION, PERMISSIONS, type Permission, type PluginDefinition } from './types.js';

export class PluginError extends Error {}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string | null;
  entry: string;
  permissions: Permission[];
}

const ID = /^[a-z][a-z0-9-]{1,23}$/;
// Claude's tool names are at most 64 characters: <plugin id>__<name>, or <plugin id>__export_<id>.
const TOOL = /^[a-z][a-z0-9_]{0,35}$/;
const EXPORTER = /^[a-z][a-z0-9_]{0,27}$/;

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function parseManifest(raw: unknown, folder: string): PluginManifest {
  const pkg = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rc = pkg.rekordboxCompanion as Record<string, unknown> | undefined;
  if (!rc || typeof rc !== 'object') throw new PluginError('package.json has no "rekordboxCompanion" section.');
  const id = String(pkg.name ?? '');
  if (!ID.test(id)) throw new PluginError(`"${id}" is not a valid plugin name: use 2–24 lowercase letters, digits and dashes, starting with a letter.`);
  if (id !== folder) throw new PluginError(`The folder must have the same name as the plugin: rename "${folder}" to "${id}".`);
  if (rc.apiVersion !== API_VERSION) throw new PluginError(`It needs plugin API version ${String(rc.apiVersion)}, and this app has version ${API_VERSION}.`);
  const entry = rc.entry ?? 'index.mjs';
  if (typeof entry !== 'string' || !/\.m?js$/.test(entry)) throw new PluginError('"entry" must be a .js or .mjs file.');
  const permissions = rc.permissions ?? [];
  if (!Array.isArray(permissions)) throw new PluginError('"permissions" must be a list.');
  for (const p of permissions) if (!Object.hasOwn(PERMISSIONS, String(p))) throw new PluginError(`Unknown permission "${String(p)}". Use: ${Object.keys(PERMISSIONS).join(', ')}.`);
  const author = pkg.author && typeof pkg.author === 'object' ? (pkg.author as { name?: unknown }).name : pkg.author;
  return {
    id,
    name: text(rc.name, 60) || id,
    version: text(pkg.version, 20) || '0.0.0',
    description: text(pkg.description, 300),
    author: text(author, 60) || null,
    entry,
    permissions: [...new Set(permissions as Permission[])],
  };
}

function list<T extends object>(def: Record<string, unknown>, key: string, idKey: string, pattern: RegExp, fns: string[], strings: string[]): T[] {
  const v = def[key];
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new PluginError(`"${key}" must be a list.`);
  const seen = new Set<string>();
  for (const [i, x] of (v as Array<Record<string, unknown>>).entries()) {
    const id = x?.[idKey];
    if (typeof id !== 'string' || !pattern.test(id)) throw new PluginError(`${key}[${i}].${idKey} is missing or not valid (${String(id)}).`);
    if (seen.has(id)) throw new PluginError(`${key} has two entries called "${id}".`);
    seen.add(id);
    for (const s of strings) if (typeof x[s] !== 'string' || !x[s]) throw new PluginError(`${key} "${id}" needs "${s}".`);
    for (const f of fns) if (typeof x[f] !== 'function') throw new PluginError(`${key} "${id}" needs a ${f}() function.`);
  }
  return v as T[];
}

export type LoadedDefinition = Required<Omit<PluginDefinition, 'streamDeck'>> & { keys: NonNullable<NonNullable<PluginDefinition['streamDeck']>['keys']> };

export function checkDefinition(raw: unknown, manifest: PluginManifest): LoadedDefinition {
  if (!raw || typeof raw !== 'object') throw new PluginError('The plugin file must have a default export (an object, or a function that returns one).');
  const d = raw as Record<string, unknown>;
  const def: LoadedDefinition = {
    tools: list(d, 'tools', 'name', TOOL, ['run'], ['title', 'description']),
    prompts: list(d, 'prompts', 'name', ID, ['text'], ['title', 'description']),
    crates: list(d, 'crates', 'id', ID, ['build'], ['name', 'description']),
    setShapes: list(d, 'setShapes', 'id', ID, ['curve'], ['description']),
    exporters: list(d, 'exporters', 'id', EXPORTER, ['write'], ['title', 'description', 'extension']),
    keys: list((d.streamDeck ?? {}) as Record<string, unknown>, 'keys', 'id', ID, ['face'], ['name']),
  };
  for (const e of def.exporters) if (!/^[a-z0-9]{1,8}$/.test(e.extension)) throw new PluginError(`exporters "${e.id}": "${e.extension}" is not a valid file ending.`);
  const need = (p: Permission, what: string): void => {
    if (!manifest.permissions.includes(p)) throw new PluginError(`${what} needs the "${p}" permission in package.json.`);
  };
  if (def.crates.length) need('library:read', '"crates"');
  if (def.exporters.length) {
    need('library:read', '"exporters"');
    need('files:export', '"exporters"');
  }
  return def;
}
