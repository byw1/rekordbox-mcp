import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  applyPlaylistXml,
  exportRekordboxXml,
  LibraryEditor,
  locationToPath,
  parseRekordboxXml,
  pathToLocation,
  planXmlImport,
  RekordboxLibrary,
  RekordboxRunningError,
  StalePlanError,
} from '../src/index.js';

const FIX = join(import.meta.dirname, 'fixtures');
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<MASTER_PLAYLIST Version="1.0.0" AutomaticSync="0">
  <PRODUCT Name="rekordbox" Version="7.3.0" Company="AlphaTheta"/>
  <PLAYLISTS>
    <NODE Id="A" ParentId="0" Attribute="1" Timestamp="1704067200000" Lib_Type="0" CheckType="0"/>
    <NODE Id="B" ParentId="A" Attribute="0" Timestamp="1704067200000" Lib_Type="0" CheckType="0"/>
    <NODE Id="C" ParentId="0" Attribute="0" Timestamp="1704067200000" Lib_Type="0" CheckType="0"/>
  </PLAYLISTS>
</MASTER_PLAYLIST>
`;

const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex');

function setup(fixture: 'small' | 'wal' = 'small', running = false) {
  const dir = mkdtempSync(join(tmpdir(), 'rbc-edit-'));
  copyFileSync(join(FIX, fixture, 'master.db'), join(dir, 'master.db'));
  if (fixture === 'wal') copyFileSync(join(FIX, 'wal', 'master.db-wal'), join(dir, 'master.db-wal'));
  writeFileSync(join(dir, 'masterPlaylists6.xml'), XML);
  const state = { running };
  const editor = new LibraryEditor({ dbPath: join(dir, 'master.db'), dataDir: dir, source: 'override' }, { dir: join(dir, 'companion'), isRunning: async () => state.running });
  const open = () => RekordboxLibrary.openFile(join(dir, 'master.db'), dir);
  return { dir, editor, state, open, db: join(dir, 'master.db') };
}

describe('LibraryEditor', () => {
  it('previews without touching any file', async () => {
    const { editor, db } = setup();
    const before = sha(db);
    const plan = await editor.preview([
      { op: 'createPlaylist', name: 'Sunday Set', trackIds: ['1', '2', '3'] },
      { op: 'setRating', trackIds: ['1'], rating: 3 },
    ]);
    expect(plan.changes.map((c) => c.action)).toEqual(['new playlist', 'add tracks', 'rating']);
    expect(plan.changes[2]).toMatchObject({ target: 'Bicep – Glue', after: '★★★' });
    expect(plan.summary).toContain('new playlist');
    expect(sha(db)).toBe(before);
  });

  it('applies playlist, rating, colour, comment and My Tag edits that Rekordbox data shows', async () => {
    const { editor, open, dir } = setup();
    const plan = await editor.preview([
      { op: 'createPlaylist', name: 'Crate', folder: true, ref: 'f' },
      { op: 'createPlaylist', name: 'Sunday Set', parent: 'f', trackIds: ['1', '2', '3'] },
      { op: 'addTracks', playlist: 'Sunday Set', trackIds: ['4'], position: 1 },
      { op: 'renamePlaylist', playlist: 'Bangers', name: 'Big Bangers' },
      { op: 'setRating', trackIds: ['1', '2'], rating: 5 },
      { op: 'setColor', trackIds: ['2'], color: 'red' },
      { op: 'setComment', trackIds: ['3'], comment: 'Great opener' },
      { op: 'addMyTag', trackIds: ['2'], tag: 'Closing' },
      { op: 'removeMyTag', trackIds: ['1'], tag: 'Vocal' },
    ]);
    const rec = await editor.apply(plan.id);
    expect(existsSync(join(rec.backupDir, 'master.db'))).toBe(true);

    const lib = await open();
    const set = lib.findPlaylist('Sunday Set')!;
    expect(lib.playlistTracks(set.id).map((t) => t.id)).toEqual(['4', '1', '2', '3']);
    expect(lib.playlists().find((p) => p.name === 'Crate')!.children!.map((c) => c.name)).toEqual(['Sunday Set']);
    expect(lib.findPlaylist('Big Bangers')).toBeTruthy();
    expect(lib.track('1')).toMatchObject({ rating: 5, myTags: ['Peak time'] });
    expect(lib.track('2')).toMatchObject({ rating: 5, color: 'Red' });
    expect(lib.track('2')!.myTags).toContain('Closing');
    expect(lib.track('3')!.comment).toBe('Great opener');
    // masterPlaylists6.xml gets nodes for the new playlist and folder
    const xml = readFileSync(join(dir, 'masterPlaylists6.xml'), 'utf8');
    expect(xml.match(/<NODE /g)!.length).toBe(5);
    expect(xml).toContain(`Id="${Number(set.id).toString(16).toUpperCase()}"`);
    expect((await editor.history()).length).toBe(1);
    lib.close();
  });

  it('merges duplicates, keeping cues, playlists, history, tags and plays', async () => {
    const { editor, open } = setup();
    await expect(editor.preview([{ op: 'mergeTracks', keep: '2', remove: ['1'] }])).rejects.toThrow(/has cues/);
    const plan = await editor.preview([
      { op: 'addTracks', playlist: 'Bangers', trackIds: ['2'], position: 1 },
      { op: 'mergeTracks', keep: '1', remove: ['2'] },
    ]);
    expect(plan.changes.map((c) => c.action)).toEqual(expect.arrayContaining(['merge duplicate', 'move play history', 'merge details']));
    expect(plan.warnings.join(' ')).toMatch(/Remove from Collection/);
    await editor.apply(plan.id);
    const lib = await open();
    const bangers = lib.playlistTracks(lib.findPlaylist('Bangers')!.id).map((t) => t.id);
    expect(bangers.slice(0, 3)).toEqual(['1', '11', '12']);
    expect(bangers).not.toContain('2');
    expect(lib.historyTracks('h1').map((t) => t.id)).toEqual(['1', '1', '3']);
    expect(lib.track('1')).toMatchObject({ rating: 4, playCount: 26 });
    expect(lib.cues('1')).toHaveLength(3);
    expect(lib.track('2')).toBeTruthy();
    expect(lib.playlistsContaining('2')).toEqual([]);
    lib.close();
  });

  it('reorders, removes, moves and deletes playlists', async () => {
    const { editor, open } = setup();
    await editor.apply((await editor.preview([
      { op: 'reorderPlaylist', playlist: '11', trackIds: ['1', '9', '3', '5'] },
      { op: 'removeTracks', playlist: '11', trackIds: ['9'] },
      { op: 'movePlaylist', playlist: 'Bangers', parent: 'Gigs', position: 1 },
    ])).id);
    let lib = await open();
    expect(lib.playlistTracks('11').map((t) => t.id)).toEqual(['1', '3', '5']);
    expect(lib.playlists().find((p) => p.name === 'Gigs')!.children!.map((c) => c.name)).toEqual(['Bangers', 'Friday Warmup']);
    lib.close();
    await editor.apply((await editor.preview([{ op: 'deletePlaylist', playlist: 'Gigs' }])).id);
    lib = await open();
    expect(lib.findPlaylist('Friday Warmup')).toBeUndefined();
    expect(lib.findPlaylist('Gigs')).toBeUndefined();
    lib.close();
  });

  it('rejects invalid edits with a clear message and changes nothing', async () => {
    const { editor } = setup();
    await expect(editor.preview([{ op: 'addTracks', playlist: 'Top rated', trackIds: ['1'] }])).rejects.toThrow(/smart playlist/);
    await expect(editor.preview([{ op: 'setRating', trackIds: ['nope'], rating: 2 }])).rejects.toThrow(/Unknown track/);
    await expect(editor.preview([{ op: 'reorderPlaylist', playlist: '11', trackIds: ['1'] }])).rejects.toThrow(/exactly/);
    await expect(editor.preview([{ op: 'movePlaylist', playlist: 'Gigs', parent: 'Gigs' }])).rejects.toThrow(/inside itself/);
  });

  it('refuses to write while Rekordbox is running, or if the library changed since the preview', async () => {
    const { editor, state, db } = setup();
    const before = sha(db);
    const plan = await editor.preview([{ op: 'setComment', trackIds: ['1'], comment: 'changed' }]);
    state.running = true;
    await expect(editor.apply(plan.id)).rejects.toBeInstanceOf(RekordboxRunningError);
    expect(sha(db)).toBe(before);
    state.running = false;
    copyFileSync(join(FIX, 'wal', 'master.db'), db); // different library state
    await expect(editor.apply(plan.id)).rejects.toBeInstanceOf(StalePlanError);
  });

  it('undoes an edit back to the exact original files, and protects newer changes', async () => {
    const { editor, db, dir } = setup();
    const before = sha(db);
    const xmlBefore = readFileSync(join(dir, 'masterPlaylists6.xml'), 'utf8');
    await editor.apply((await editor.preview([{ op: 'createPlaylist', name: 'Temp', trackIds: ['1'] }])).id);
    expect(sha(db)).not.toBe(before);
    const r = await editor.undo();
    expect(r.undone).toHaveLength(1);
    expect(sha(db)).toBe(before);
    expect(readFileSync(join(dir, 'masterPlaylists6.xml'), 'utf8')).toBe(xmlBefore);
    await expect(editor.undo()).rejects.toThrow(/no edits/);

    await editor.apply((await editor.preview([{ op: 'setRating', trackIds: ['1'], rating: 2 }])).id);
    copyFileSync(join(FIX, 'small', 'master.db'), db); // "Rekordbox" saved something else since
    await expect(editor.undo()).rejects.toThrow(/changed in Rekordbox/);
    await editor.undo({ force: true });
  });

  it('merges a pending WAL into the written library and removes the stale WAL', async () => {
    const { editor, open, dir } = setup('wal');
    await editor.apply((await editor.preview([{ op: 'setRating', trackIds: ['999999'], rating: 4 }])).id);
    expect(existsSync(join(dir, 'master.db-wal'))).toBe(false);
    const lib = await open();
    expect(lib.track('1')!.title).toBe('Glue (WAL edit)');
    expect(lib.track('999999')!.rating).toBe(4);
    lib.close();
    await editor.undo();
    expect(existsSync(join(dir, 'master.db-wal'))).toBe(true);
  });
});

describe('Rekordbox XML', () => {
  it('converts paths and locations both ways', () => {
    expect(pathToLocation('/Users/dj/Music/Café #1.mp3')).toBe('file://localhost/Users/dj/Music/Caf%C3%A9%20%231.mp3');
    expect(locationToPath('file://localhost/Users/dj/Music/Caf%C3%A9%20%231.mp3')).toBe('/Users/dj/Music/Café #1.mp3');
    expect(pathToLocation('C:\\Music\\a b.mp3')).toBe('file://localhost/C:/Music/a%20b.mp3');
    expect(locationToPath('file://localhost/C:/Music/a%20b.mp3')).toBe('C:/Music/a b.mp3');
  });

  it('exports playlists with tracks and cues, and imports them back into a new folder', async () => {
    const lib = await RekordboxLibrary.openFile(join(FIX, 'small', 'master.db'));
    const out = exportRekordboxXml(lib, { playlistIds: ['10', '12'] });
    expect(out.playlists).toBe(2);
    expect(out.xml).toContain('<NODE Type="0" Name="Gigs" Count="1">');
    expect(out.xml).toContain('<POSITION_MARK');
    const parsed = parseRekordboxXml(out.xml);
    expect(parsed.root.children.map((c) => c.name)).toEqual(['Gigs', 'Bangers']);
    const plan = planXmlImport(parsed, lib, { folderName: 'From XML' });
    expect(plan.unmatched).toEqual([]);
    expect(plan.matched).toBeGreaterThan(0);
    expect(plan.ops[0]).toMatchObject({ op: 'createPlaylist', name: 'From XML', folder: true });
    const friday = plan.ops.find((o) => o.op === 'createPlaylist' && o.name === 'Friday Warmup') as { trackIds: string[] };
    expect(friday.trackIds).toEqual(['5', '3', '9', '1']);
    const whole = exportRekordboxXml(lib);
    expect(parseRekordboxXml(whole.xml).collection).toBe(lib.tracks.filter((t) => !t.isSample).length);
    lib.close();
  });

  it('edits masterPlaylists6.xml nodes', () => {
    const out = applyPlaylistXml(XML, [
      { kind: 'add', id: '255', parentId: '10', attribute: 0, ms: 5 },
      { kind: 'remove', id: '12' },
      { kind: 'update', id: '11', parentId: 'root', ms: 9 },
    ]);
    expect(out).toContain('<NODE Id="FF" ParentId="A" Attribute="0" Timestamp="5" Lib_Type="0" CheckType="0"/>');
    expect(out).not.toContain('Id="C"');
    expect(out).toContain('<NODE Id="B" ParentId="0" Attribute="0" Timestamp="9"');
  });
});
