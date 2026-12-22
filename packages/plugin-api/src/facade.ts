/** The read-only library a plugin sees: copies only, and an empty library without the permission. */
import { DjBrain, toPublic, type RekordboxLibrary, type Track } from '@rekordbox-companion/core';
import type { PluginTrack, ReadonlyLibrary } from './types.js';

const cache = new WeakMap<readonly Track[], { list: readonly PluginTrack[]; byId: Map<string, PluginTrack> }>();

/** Frozen copies of every track, made once per library snapshot. */
function copies(lib: RekordboxLibrary) {
  const all = lib.allTracks();
  let c = cache.get(all);
  if (!c) {
    const list = Object.freeze(
      all.filter((t) => !t.isSample).map((t) => {
        const p = toPublic(t);
        return Object.freeze({ ...p, myTags: Object.freeze([...p.myTags]) as unknown as string[] });
      }),
    );
    c = { list, byId: new Map(list.map((t) => [t.id, t])) };
    cache.set(all, c);
  }
  return c;
}

export function readonlyLibrary(lib: RekordboxLibrary): ReadonlyLibrary {
  const pick = (list: ReadonlyArray<{ id: string }>): PluginTrack[] => {
    const { byId } = copies(lib);
    return list.map((t) => byId.get(t.id)).filter((t): t is PluginTrack => !!t);
  };
  const idOf = (t: PluginTrack | string): string => (typeof t === 'string' ? t : t.id);
  return Object.freeze<ReadonlyLibrary>({
    get tracks() {
      return copies(lib).list;
    },
    track: (id) => copies(lib).byId.get(id),
    find: (text) => {
      const t = lib.findTrack(text);
      return t && copies(lib).byId.get(t.id);
    },
    search: (query) => pick(lib.search({ limit: 200, ...query }).tracks),
    playlists: () => structuredClone(lib.playlistList()),
    playlistTracks: (ref) => {
      const p = lib.findPlaylist(ref);
      return p && p.kind !== 'folder' ? pick(lib.playlistTracks(p.id)) : [];
    },
    sessions: () => structuredClone(lib.histories()),
    sessionTracks: (id) => pick(lib.historyTracks(id)),
    lastPlayed: () => {
      const lp = lib.lastPlayed();
      return lp ? copies(lib).byId.get(lp.track.id) : undefined;
    },
    cues: (id) => structuredClone(lib.cues(id)),
    energy: (t) => {
      const full = lib.track(idOf(t));
      return full ? DjBrain.for(lib).energy(full).level : 5;
    },
    suggestNext: (t, opts = {}) => pick(lib.suggestNext(idOf(t), opts).map((s) => s.track)),
  });
}

/** What a plugin without library:read gets: every call explains itself. */
export function lockedLibrary(id: string): ReadonlyLibrary {
  return new Proxy({} as ReadonlyLibrary, {
    get() {
      throw new Error(`Plugin "${id}" has to ask for the "library:read" permission in its package.json.`);
    },
  });
}
