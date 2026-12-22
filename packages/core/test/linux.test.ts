/** Linux: libraries copied from another computer, mounted drives, Wine, and CDJ USB sticks opened as the library. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findLibraries, hostEnv, LibraryEditor, locateDevice, locateLibrary, locateOnLinux, linuxDrives, processListHasRekordbox, RekordboxLibrary, runNaturalQuery, writeExportPdb } from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');
const DB = join(FIX, 'small', 'master.db');
const tmp = () => mkdtempSync(join(tmpdir(), 'rbc-linux-'));

function put(folder: string): string {
  mkdirSync(folder, { recursive: true });
  cpSync(DB, join(folder, 'master.db'));
  return join(folder, 'master.db');
}

/** A stick as Rekordbox lays it out, with one playlist inside a folder. */
function stick(root: string): string {
  const track = (id: number, title: string, bpm: number, key: string) => ({
    id, title, artist: 'Test Artist', album: '', genre: 'House', label: '', remixer: '', key, bpm, durationSec: 300, rating: 4, colorId: 0, bitrate: 320,
    sampleRate: 44100, sampleDepth: 16, fileSize: 1000, playCount: 0, year: 2024, trackNumber: 1, comment: '', dateAdded: '2024-05-01',
    path: `/Contents/${title}.mp3`, anlzPath: '/PIONEER/USBANLZ/P016/0000875E/ANLZ0000.DAT', analyzeDate: '2024-05-02', fileType: 'mp3' as const,
  });
  cpSync(join(FIX, 'usb', 'PIONEER'), join(root, 'PIONEER'), { recursive: true });
  writeFileSync(
    join(root, 'PIONEER', 'rekordbox', 'export.pdb'),
    writeExportPdb({
      tracks: [track(1, 'One', 124, 'Am'), track(2, 'Two', 125, 'Em')],
      playlists: [
        { id: 1, name: 'Gigs', parentId: 0, folder: true, sortOrder: 0, trackIds: [] },
        { id: 2, name: 'Friday', parentId: 1, folder: false, sortOrder: 0, trackIds: [2, 1] },
      ],
    } as Parameters<typeof writeExportPdb>[0]),
  );
  return root;
}

describe.skipIf(process.platform === 'win32')('finding a library on Linux', () => {
  it('finds a copied "rekordbox" folder in the home folder', () => {
    const home = tmp();
    const db = put(join(home, 'Music', 'rekordbox'));
    expect(locateOnLinux(home, [])).toMatchObject({ dbPath: db, source: 'scan' });
  });

  it('finds libraries under Wine and on mounted Windows and Mac drives', () => {
    const home = tmp();
    expect(locateOnLinux(home, [])).toBeNull();
    const media = tmp();
    const mac = put(join(media, 'dj', 'MacDisk', 'Users', 'dj', 'Library', 'Pioneer', 'rekordbox'));
    expect(locateOnLinux(home, linuxDrives([media]))?.dbPath).toBe(mac);
    const wine = put(join(home, '.wine', 'drive_c', 'users', 'dj', 'AppData', 'Roaming', 'Pioneer', 'rekordbox'));
    expect(locateOnLinux(home, linuxDrives([media]))?.dbPath).toBe(wine);
  });

  it('prefers a full library over a USB stick, and falls back to the stick', () => {
    const media = tmp();
    const usb = stick(join(media, 'dj', 'GIGS'));
    const drives = linuxDrives([media]);
    expect(locateOnLinux(tmp(), drives)).toMatchObject({ source: 'scan', device: { root: usb } });
    const db = put(join(media, 'dj', 'SSD', 'rekordbox'));
    expect(locateOnLinux(tmp(), linuxDrives([media]))?.dbPath).toBe(db);
  });

  it('lists them in the library switcher, where a stick can be opened', () => {
    const media = tmp();
    const db = put(join(media, 'dj', 'WinDisk', 'Users', 'dj', 'AppData', 'Roaming', 'Pioneer', 'rekordbox'));
    const usb = stick(join(media, 'dj', 'GIGS'));
    const env = { ...hostEnv(), platform: 'linux' as const, home: tmp() };
    const list = findLibraries({ env, volumeRoots: [media] });
    expect(list.find((l) => l.path === db)).toMatchObject({ kind: 'drive', name: 'WinDisk', browseOnly: false });
    expect(list.find((l) => l.path === usb)).toMatchObject({ kind: 'usb', browseOnly: false });
    expect(findLibraries({ env: { ...env, platform: 'darwin' }, volumeRoots: [join(media, 'dj')] }).find((l) => l.kind === 'usb')?.browseOnly).toBe(true);
  });
});

it('notices Rekordbox running under Wine, so writes stay blocked', () => {
  expect(processListHasRekordbox('systemd\nrekordbox.exe\n', 'linux')).toBe(true);
  expect(processListHasRekordbox('systemd\nrekordboxAgent.exe\n', 'linux')).toBe(false);
});

describe('a USB stick opened as the library', () => {
  it('reads tracks, playlists and searches, from the stick root or its export.pdb', async () => {
    const root = stick(tmp());
    expect(locateLibrary(join(root, 'PIONEER', 'rekordbox', 'export.pdb'))).toEqual(locateDevice(root));
    const lib = await RekordboxLibrary.open({ path: root });
    expect(lib.isDevice).toBe(true);
    expect(lib.stats()).toMatchObject({ tracks: 2, playlists: 1, historySessions: 0 });
    const friday = lib.findPlaylist('Friday')!;
    expect(lib.playlistTracks(friday.id).map((t) => t.title)).toEqual(['Two', 'One']);
    expect(lib.playlists()[0]).toMatchObject({ name: 'Gigs', kind: 'folder' });
    expect(lib.track('1')).toMatchObject({ camelot: '8A', path: join(root, 'Contents', 'One.mp3'), dateAdded: '2024-05-01' });
    expect(runNaturalQuery(lib, 'house 124-126 8A').tracks.map((t) => t.title)).toContain('One');
    expect(lib.suggestNext('1')[0]?.track.title).toBe('Two');
  });

  it('reads beat grids and cues from the analysis files on the stick', async () => {
    const lib = await RekordboxLibrary.open({ path: join(FIX, 'usb') });
    const id = lib.allTracks()[0]!.id;
    expect((await lib.analysis(id))!.beats.length).toBeGreaterThan(0);
    expect(Array.isArray(lib.cues(id))).toBe(true);
  });

  it('loads again from the cache, and notices a new export', async () => {
    const root = stick(tmp());
    const cacheDir = tmp();
    const first = await RekordboxLibrary.open({ path: root, cacheDir });
    await first.whenIdle();
    const again = await RekordboxLibrary.open({ path: root, cacheDir });
    expect(again.lastLoad?.mode).toBe('cache');
    writeFileSync(join(root, 'PIONEER', 'rekordbox', 'export.pdb'), readFileSync(join(FIX, 'usb', 'PIONEER', 'rekordbox', 'export.pdb')));
    expect(await again.refresh()).toBe(true);
    expect(again.allTracks()[0]!.artist).toBe('Loopmasters');
  });

  it('can never be edited', () => {
    expect(() => new LibraryEditor(locateDevice(join(FIX, 'usb'))!)).toThrow(/read-only/);
  });

  it('explains that raw SQL is not available', async () => {
    const lib = await RekordboxLibrary.open({ path: join(FIX, 'usb') });
    await expect(lib.ready()).rejects.toThrow(/isn't a SQL database/);
  });
});
