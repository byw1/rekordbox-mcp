/**
 * Small shared state between the Claude extension and the Stream Deck plugin.
 * Stored as JSON files in the companion folder; never inside Rekordbox's data.
 * Sets built in Claude show up on the Stream Deck through this.
 */
import { promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PublicTrack } from './library.js';
import { companionDir } from './locate.js';

export interface SetTrack {
  id: string;
  title: string;
  artist: string;
  bpm: number;
  key: string;
  camelot: string | null;
  durationSec: number;
  path: string;
}

export interface SavedSet {
  id: string;
  name: string;
  createdAt: string;
  notes?: string;
  tracks: SetTrack[];
}

export interface ActiveSet {
  setId: string;
  position: number;
  updatedAt: string;
}

function slug(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'set';
}

async function writeAtomic(file: string, data: string): Promise<void> {
  await fsp.mkdir(join(file, '..'), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, data, 'utf8');
  await fsp.rename(tmp, file);
}

export function toSetTrack(t: PublicTrack): SetTrack {
  return { id: t.id, title: t.title, artist: t.artist, bpm: t.bpm, key: t.key, camelot: t.camelot, durationSec: t.durationSec, path: t.path };
}

export class SharedStore {
  constructor(readonly dir: string = companionDir()) {}

  private setsDir(): string {
    return join(this.dir, 'sets');
  }

  async saveSet(name: string, tracks: SetTrack[], notes?: string): Promise<SavedSet> {
    const id = `${new Date().toISOString().slice(0, 10)}-${slug(name)}`;
    const set: SavedSet = { id, name, createdAt: new Date().toISOString(), notes, tracks };
    await writeAtomic(join(this.setsDir(), `${id}.json`), JSON.stringify(set, null, 2));
    return set;
  }

  async listSets(): Promise<Array<Pick<SavedSet, 'id' | 'name' | 'createdAt'> & { trackCount: number }>> {
    const files = await fsp.readdir(this.setsDir()).catch(() => [] as string[]);
    const sets = await Promise.all(
      files.filter((f) => f.endsWith('.json')).map(async (f) => {
        try {
          const s = JSON.parse(await fsp.readFile(join(this.setsDir(), f), 'utf8')) as SavedSet;
          return { id: s.id, name: s.name, createdAt: s.createdAt, trackCount: s.tracks.length };
        } catch {
          return null;
        }
      }),
    );
    return sets.filter((s): s is NonNullable<typeof s> => !!s).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getSet(id: string): Promise<SavedSet | null> {
    if (!/^[\w.-]+$/.test(id)) return null;
    try {
      return JSON.parse(await fsp.readFile(join(this.setsDir(), `${id}.json`), 'utf8')) as SavedSet;
    } catch {
      return null;
    }
  }

  async setActive(setId: string, position = 0): Promise<ActiveSet> {
    const a: ActiveSet = { setId, position, updatedAt: new Date().toISOString() };
    await writeAtomic(join(this.dir, 'active-set.json'), JSON.stringify(a, null, 2));
    return a;
  }

  async getActive(): Promise<(ActiveSet & { set: SavedSet }) | null> {
    try {
      const a = JSON.parse(await fsp.readFile(join(this.dir, 'active-set.json'), 'utf8')) as ActiveSet;
      const set = await this.getSet(a.setId);
      if (!set) return null;
      return { ...a, position: Math.min(Math.max(0, a.position), Math.max(0, set.tracks.length - 1)), set };
    } catch {
      return null;
    }
  }

  async step(delta: number): Promise<(ActiveSet & { set: SavedSet }) | null> {
    const a = await this.getActive();
    if (!a) return null;
    const position = Math.min(Math.max(0, a.position + delta), a.set.tracks.length - 1);
    await this.setActive(a.setId, position);
    return { ...a, position };
  }

  /** Path of the file to watch for changes (Stream Deck). */
  activeFile(): string {
    return join(this.dir, 'active-set.json');
  }
}

/**
 * Writes an .m3u8 playlist that Rekordbox can import (File → Import → Import
 * Playlist). This is the zero-risk way to get a set into Rekordbox.
 */
export async function exportM3u8(set: SavedSet, folder: string = join(homedir(), 'Music', 'Rekordbox Companion')): Promise<string> {
  const lines = ['#EXTM3U', `#PLAYLIST:${set.name}`];
  for (const t of set.tracks) {
    lines.push(`#EXTINF:${Math.round(t.durationSec)},${t.artist ? `${t.artist} - ` : ''}${t.title}`);
    lines.push(t.path);
  }
  const file = join(folder, `${slug(set.name)}.m3u8`);
  await writeAtomic(file, lines.join('\n') + '\n');
  return file;
}

export async function exportText(set: SavedSet, folder = join(homedir(), 'Music', 'Rekordbox Companion')): Promise<string> {
  const lines = set.tracks.map(({ artist, title }, i) =>
    `${i + 1}. ${artist ? artist + ' - ' : ''}${title}`.replace(/[\r\n]+/g, ' '));
  const file = join(folder, `${slug(set.name)}.txt`);
  await writeAtomic(file, lines.join('\n') + '\n');
  return file;
}

export async function exportCsv(set: SavedSet, folder = join(homedir(), 'Music', 'Rekordbox Companion')): Promise<string> {
  const quote = (value: string) => '"' + value.replace(/"/g, '""') + '"';
  const rows = set.tracks.map(({ artist, title }, i) => `${i + 1},${quote(artist)},${quote(title)}`);
  const file = join(folder, `${slug(set.name)}.csv`);
  await writeAtomic(file, ['Position,Artist,Title', ...rows].join('\r\n') + '\r\n');
  return file;
}
