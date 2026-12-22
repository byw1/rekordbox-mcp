/**
 * Small per-computer preferences shared by the Claude extension and the
 * Stream Deck plugin: whether the first-run tour has been done, the panel
 * look (booth mode), and short voice-friendly replies.
 */
import { promises as fsp, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { companionDir } from './locate.js';

export type PanelTheme = 'auto' | 'booth';

export interface CompanionPrefs {
  /** When the first-run tour was finished (ISO), or null */
  onboardedAt: string | null;
  /** Panel look: follow Claude ("auto") or the dark, big-button booth theme */
  theme: PanelTheme;
  /** Short replies that are easy to glance at or hear while mixing */
  shortReplies: boolean;
  /** The DJ agreed to send artist and title to MusicBrainz to look up missing tags */
  onlineLookup: boolean;
}

export const DEFAULT_PREFS: CompanionPrefs = { onboardedAt: null, theme: 'auto', shortReplies: false, onlineLookup: false };

const FILE = 'prefs.json';

function clean(raw: unknown): CompanionPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    onboardedAt: typeof r.onboardedAt === 'string' ? r.onboardedAt : null,
    theme: r.theme === 'booth' ? 'booth' : 'auto',
    shortReplies: r.shortReplies === true,
    onlineLookup: r.onlineLookup === true,
  };
}

/** Reads preferences (defaults when missing or unreadable). Synchronous so every tool call can check them cheaply. */
export function readPrefs(dir: string = companionDir()): CompanionPrefs {
  try {
    return clean(JSON.parse(readFileSync(join(dir, FILE), 'utf8')));
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Changes some preferences and returns the result. */
export async function updatePrefs(patch: Partial<CompanionPrefs>, dir: string = companionDir()): Promise<CompanionPrefs> {
  const next = clean({ ...readPrefs(dir), ...patch });
  await fsp.mkdir(dir, { recursive: true });
  const file = join(dir, FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(next, null, 2));
  await fsp.rename(tmp, file);
  return next;
}
