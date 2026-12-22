/**
 * Finds plugins in <companion folder>/plugins, keeps track of which ones the
 * DJ turned on, and loads those. Used by the Claude extension and the Stream
 * Deck plugin.
 *
 * Nothing in a plugin folder runs until the DJ turns it on. Turning it on
 * records a fingerprint of its files, so a plugin that changes afterwards
 * stays off until the DJ says yes again.
 */
import { createHash } from 'node:crypto';
import { existsSync, promises as fsp, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { companionDir, type RekordboxLibrary } from '@rekordbox-companion/core';
import * as z from 'zod/v4';
import { lockedLibrary, readonlyLibrary } from './facade.js';
import { pluginState } from './state.js';
import type { BaseContext, PluginModule } from './types.js';
import { checkDefinition, parseManifest, PluginError, type LoadedDefinition, type PluginManifest } from './validate.js';

export * from './types.js';
export { PluginError, type LoadedDefinition, type PluginManifest } from './validate.js';

const MAX_FILES = 500;
const MAX_BYTES = 20 * 1024 * 1024;
const LOAD_TIMEOUT_MS = 5000;

export interface LoadedPlugin {
  manifest: PluginManifest;
  def: LoadedDefinition;
}

/** on: running (or will run after a restart) · off · changed: files changed since it was turned on · broken: can't be used */
export type PluginStatus = 'on' | 'off' | 'changed' | 'broken';

export interface PluginInfo {
  id: string;
  status: PluginStatus;
  manifest: PluginManifest | null;
  problem: string | null;
}

export interface HostOptions {
  /** The companion folder (tests) */
  dir?: string;
  log?: (message: string) => void;
}

type Enabled = Record<string, { hash: string; enabledAt: string }>;

export class PluginHost {
  readonly dir: string;
  readonly loaded = new Map<string, LoadedPlugin>();
  /** Plugins that were on but failed to load, with the reason */
  readonly failures = new Map<string, string>();
  private log: (message: string) => void;

  constructor(opts: HostOptions = {}) {
    this.dir = opts.dir ?? companionDir();
    this.log = opts.log ?? (() => {});
  }

  /** Where plugin folders go. */
  get folder(): string {
    return join(this.dir, 'plugins');
  }

  private get file(): string {
    return join(this.dir, 'plugins.json');
  }

  /** Changes whenever a plugin is turned on or off (to notice changes made by the other app). */
  stamp(): string {
    try {
      const s = statSync(this.file);
      return `${s.mtimeMs}:${s.size}`;
    } catch {
      return '';
    }
  }

  private enabled(): Enabled {
    try {
      const raw = (JSON.parse(readFileSync(this.file, 'utf8')) as { enabled?: unknown }).enabled;
      const entries = Object.entries((raw && typeof raw === 'object' ? raw : {}) as Enabled);
      return Object.fromEntries(entries.filter(([, v]) => typeof v?.hash === 'string'));
    } catch {
      return {};
    }
  }

  private async inspect(id: string): Promise<{ manifest: PluginManifest; hash: string; entry: string }> {
    const root = join(this.folder, id);
    let raw: unknown;
    try {
      raw = JSON.parse(await fsp.readFile(join(root, 'package.json'), 'utf8'));
    } catch {
      throw new PluginError('Its package.json is missing or not valid JSON.');
    }
    const manifest = parseManifest(raw, id);
    const real = await fsp.realpath(root);
    const entry = await fsp.realpath(join(root, manifest.entry)).catch(() => null);
    if (!entry) throw new PluginError(`Its main file "${manifest.entry}" is missing.`);
    const rel = relative(real, entry);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new PluginError('Its main file must be inside the plugin folder.');
    return { manifest, entry, hash: await fingerprint(real) };
  }

  /** Every plugin folder and whether it is on. Runs no plugin code. */
  async list(): Promise<PluginInfo[]> {
    const names = (await fsp.readdir(this.folder).catch(() => [] as string[])).filter((n) => !n.startsWith('.') && existsSync(join(this.folder, n, 'package.json')));
    const enabled = this.enabled();
    return Promise.all(
      names.sort().map(async (id): Promise<PluginInfo> => {
        try {
          const { manifest, hash } = await this.inspect(id);
          const on = Object.hasOwn(enabled, id) ? enabled[id]! : null;
          const status: PluginStatus = !on ? 'off' : on.hash === hash ? 'on' : 'changed';
          const failure = status === 'on' ? (this.failures.get(id) ?? null) : null;
          return { id, status: failure ? 'broken' : status, manifest, problem: failure };
        } catch (e) {
          return { id, status: 'broken', manifest: null, problem: (e as Error).message };
        }
      }),
    );
  }

  /**
   * Turns a plugin on or off. It is loaded the next time the app starts (the
   * Stream Deck picks it up by itself). `seen` is the fingerprint the DJ was
   * asked about, so files swapped in between are refused.
   */
  async setEnabled(id: string, on: boolean, seen?: string): Promise<void> {
    const enabled = this.enabled();
    if (on) {
      const { hash } = await this.inspect(id);
      if (seen !== undefined && seen !== hash) throw new PluginError('Its files changed while you were deciding. Look at it again first.');
      enabled[id] = { hash, enabledAt: new Date().toISOString() };
    } else delete enabled[id];
    await fsp.mkdir(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify({ enabled }, null, 2));
    await fsp.rename(tmp, this.file);
  }

  /** Name, permissions and fingerprint, to ask the DJ about before turning it on. */
  async describe(id: string): Promise<{ manifest: PluginManifest; hash: string }> {
    if (!(await this.list()).some((p) => p.id === id)) throw new PluginError(`There is no plugin called "${id}" in the plugins folder.`);
    const { manifest, hash } = await this.inspect(id);
    return { manifest, hash };
  }

  /** Loads every plugin that is on and unchanged. One bad plugin never stops the others or the app. */
  async load(): Promise<void> {
    this.loaded.clear();
    this.failures.clear();
    if (process.env.RBC_NO_PLUGINS === '1') return;
    const enabled = this.enabled();
    for (const id of Object.keys(enabled).sort()) {
      if (!existsSync(join(this.folder, id))) continue;
      try {
        const { manifest, hash, entry } = await this.inspect(id);
        if (hash !== enabled[id]!.hash) {
          this.log(`plugin ${id}: files changed since it was turned on; not loaded`);
          continue;
        }
        const def = await loadEntry(entry, hash, manifest);
        this.loaded.set(id, { manifest, def });
        this.log(`plugin ${id} ${manifest.version} loaded`);
      } catch (e) {
        this.failures.set(id, (e as Error).message);
        this.log(`plugin ${id} not loaded: ${(e as Error).message}`);
      }
    }
  }

  /** What a plugin's functions receive. */
  context(p: LoadedPlugin, lib: RekordboxLibrary): BaseContext {
    const { id, permissions } = p.manifest;
    return {
      library: permissions.includes('library:read') ? readonlyLibrary(lib) : lockedLibrary(id),
      state: pluginState(join(this.dir, 'plugin-data', `${id}.json`)),
      log: { info: (m) => this.log(`plugin ${id}: ${m}`), warn: (m) => this.log(`plugin ${id} warning: ${m}`) },
    };
  }
}

async function loadEntry(entry: string, hash: string, manifest: PluginManifest): Promise<LoadedDefinition> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PluginError('It took too long to start.')), LOAD_TIMEOUT_MS);
  });
  try {
    // The fingerprint in the URL makes Node load a changed file again.
    const mod = (await Promise.race([import(`${pathToFileURL(entry).href}?v=${hash.slice(0, 16)}`), timeout])) as { default?: PluginModule };
    const exported = mod.default;
    return checkDefinition(typeof exported === 'function' ? exported({ z }) : exported, manifest);
  } finally {
    clearTimeout(timer);
  }
}

/** SHA-256 over every file in the plugin folder (names and contents). */
async function fingerprint(root: string): Promise<string> {
  const files: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      if (e.name === '.git' || e.name === '.DS_Store') continue;
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) throw new PluginError(`It contains a link (${e.name}). Plugins must be plain files.`);
      if (e.isDirectory()) {
        if (e.name === 'node_modules') throw new PluginError('It contains a node_modules folder. Bundle the plugin into one file instead.');
        await walk(p);
      } else if (e.isFile()) files.push(p);
      if (files.length > MAX_FILES) throw new PluginError(`It has more than ${MAX_FILES} files.`);
    }
  };
  await walk(root);
  const h = createHash('sha256');
  let bytes = 0;
  for (const f of files.map((p) => relative(root, p).split(sep).join('/')).sort()) {
    const data = await fsp.readFile(join(root, f));
    bytes += data.length;
    if (bytes > MAX_BYTES) throw new PluginError('It is larger than 20 MB.');
    h.update(`${f}\0${data.length}\0`).update(data);
  }
  return h.digest('hex');
}
