/**
 * The edit operations that can be applied to a Rekordbox library, and the code
 * that applies them to a writable in-memory copy of master.db.
 *
 * Rows are written the way Rekordbox (and pyrekordbox, MIT © Dylan Jones) write
 * them: random 28-bit numeric playlist/tag ids, UUIDs for link rows, contiguous
 * Seq/TrackNo numbering, fresh `updated_at` and a bumped local USN
 * (`agentRegistry.localUpdateCount`) for every change so Rekordbox's sync sees it.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { BindValue, MemoryDatabase, Row } from './sqlite.js';
import { KIND_TO_SLOT, SLOT_TO_KIND } from './anlzcues.js';

const NAME_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

export type EditOp =
  | { op: 'createPlaylist'; name: string; parent?: string | null; folder?: boolean; trackIds?: string[]; ref?: string }
  | { op: 'renamePlaylist'; playlist: string; name: string }
  | { op: 'deletePlaylist'; playlist: string }
  | { op: 'movePlaylist'; playlist: string; parent?: string | null; position?: number }
  | { op: 'addTracks'; playlist: string; trackIds: string[]; position?: number; allowDuplicates?: boolean }
  | { op: 'removeTracks'; playlist: string; trackIds: string[] }
  | { op: 'reorderPlaylist'; playlist: string; trackIds: string[] }
  | { op: 'setRating'; trackIds: string[]; rating: number }
  | { op: 'setColor'; trackIds: string[]; color: string | null }
  | { op: 'setComment'; trackIds: string[]; comment: string }
  | { op: 'addMyTag'; trackIds: string[]; tag: string; group?: string }
  | { op: 'removeMyTag'; trackIds: string[]; tag: string }
  /** Folds duplicate copies into one track: playlists, play history, My Tags, play count, rating, comment and colour move to `keep`. The other copies stay in the collection, out of every playlist. */
  | { op: 'mergeTracks'; keep: string; remove: string[] }
  /** Sets the genre of tracks (creating the genre if it is new); empty or null clears it. */
  | { op: 'setGenre'; trackIds: string[]; genre: string | null }
  /** Moves every track of one genre (and its spelling variants) to another, e.g. "Tech-House" → "Tech House". */
  | { op: 'renameGenre'; from: string; to: string }
  /** Makes sure a folder path like "Gigs/2026/December" exists, creating missing folders. */
  | { op: 'ensureFolder'; path: string; ref?: string }
  /** Sorts the playlists and folders inside a folder (or the top level) by name. */
  | { op: 'sortFolder'; folder?: string | null; descending?: boolean; foldersFirst?: boolean }
  /** Sets a hot cue (slot A–H, replacing what is there) or adds a memory cue ("memory"), optionally as a loop. */
  | { op: 'setCue'; trackId: string; slot: string; timeMs: number; loopEndMs?: number | null; comment?: string }
  /** Removes a hot cue by slot, a memory cue by time, or all hot/memory cues of a track. */
  | { op: 'deleteCue'; trackId: string; slot?: string; timeMs?: number; all?: 'hot' | 'memory' | 'all' }
  /** Sets the release year (null clears it). */
  | { op: 'setYear'; trackIds: string[]; year: number | null }
  /** Sets the record label (creating it if new); empty or null clears it. */
  | { op: 'setLabel'; trackIds: string[]; label: string | null }
  /** Points a track at the place its audio file moved to. The file type must stay the same, so the analysis and cues still fit. */
  | { op: 'relocateTrack'; trackId: string; path: string };

export interface Change {
  area: 'playlist' | 'track' | 'tag';
  action: string;
  /** What changed, in words: a playlist name or "Artist – Title" */
  target: string;
  before?: string;
  after?: string;
}

/** Edits to masterPlaylists6.xml that go with the database changes. */
export type PlaylistXmlEdit =
  | { kind: 'add'; id: string; parentId: string; attribute: number; ms: number }
  | { kind: 'remove'; id: string }
  | { kind: 'update'; id: string; parentId?: string; ms: number };

export class EditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EditError';
  }
}

/** Rekordbox's DATETIME text format. */
export function rbTimestamp(d: Date): string {
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}.${p(d.getUTCMilliseconds(), 3)} +00:00`;
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const num = (v: unknown): number => {
  const n = typeof v === 'bigint' ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const norm = (s: string): string => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

interface PlaylistRow {
  ID: string;
  Name: string;
  Attribute: number;
  ParentID: string;
  Seq: number;
}

/** Applies edit operations to a writable library database and describes what changed. */
export class EditRunner {
  readonly changes: Change[] = [];
  readonly xml: PlaylistXmlEdit[] = [];
  readonly warnings: string[] = [];
  /** Tracks whose cues changed (their analysis files must be updated to match). */
  readonly cueTracks = new Set<string>();
  /** Tracks whose audio file moved: id → old and new path (their analysis files name the path too). */
  readonly movedTracks = new Map<string, { from: string; to: string }>();
  private usn: number | null = null;
  private readonly now: Date;
  private readonly ts: string;
  private readonly colsCache = new Map<string, Set<string>>();
  private readonly refs = new Map<string, string>();

  constructor(
    private readonly db: MemoryDatabase,
    now: Date = new Date(),
  ) {
    this.now = now;
    this.ts = rbTimestamp(now);
    if (this.cols('agentRegistry').size) {
      const r = db.get<{ V: unknown }>("SELECT int_1 AS V FROM agentRegistry WHERE registry_id='localUpdateCount'");
      if (r) this.usn = num(r.V);
    }
  }

  /** Runs all ops inside one transaction; throws (and rolls back) on the first invalid op. */
  run(ops: EditOp[]): void {
    if (!ops.length) throw new EditError('No changes were given.');
    this.db.exec('BEGIN');
    try {
      for (const op of ops) this.apply(op);
      if (this.usn !== null) {
        this.db.run("UPDATE agentRegistry SET int_1=?, updated_at=? WHERE registry_id='localUpdateCount'", [this.usn, this.ts]);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ------------------------------------------------------------------ helpers

  private cols(table: string): Set<string> {
    let c = this.colsCache.get(table);
    if (!c) {
      c = new Set(this.db.columns(table));
      this.colsCache.set(table, c);
    }
    return c;
  }

  private alive(alias: string, table: string): string {
    return this.cols(table).has('rb_local_deleted') ? `COALESCE(${alias}.rb_local_deleted,0)=0` : '1=1';
  }

  private bump(): number | null {
    if (this.usn === null) return null;
    this.usn += 1;
    return this.usn;
  }

  private insert(table: string, values: Record<string, BindValue>): void {
    const have = this.cols(table);
    const v: Record<string, BindValue> = { created_at: this.ts, updated_at: this.ts, ...values };
    const keys = Object.keys(v).filter((k) => have.has(k));
    this.db.run(`INSERT INTO ${table} (${keys.map((k) => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map((k) => v[k]!));
  }

  /** Updates columns of rows by primary key, stamping updated_at and the row USN. */
  private touch(table: string, ids: string[], values: Record<string, BindValue>, usn = this.bump()): void {
    if (!ids.length) return;
    const have = this.cols(table);
    const v: Record<string, BindValue> = { ...values, updated_at: this.ts };
    if (usn !== null && have.has('rb_local_usn')) v.rb_local_usn = usn;
    const keys = Object.keys(v).filter((k) => have.has(k));
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400);
      this.db.run(
        `UPDATE ${table} SET ${keys.map((k) => `"${k}"=?`).join(',')} WHERE ID IN (${chunk.map(() => '?').join(',')})`,
        [...keys.map((k) => v[k]!), ...chunk],
      );
    }
  }

  private newNumericId(table: string): string {
    for (let i = 0; i < 1000; i++) {
      const id = randomBytes(4).readUInt32BE(0) >>> 4;
      if (id < 100) continue;
      if (!this.db.get(`SELECT 1 FROM ${table} WHERE ID=?`, [String(id)])) return String(id);
    }
    throw new EditError('Could not allocate a new id.');
  }

  private playlist(ref: string): PlaylistRow {
    const fromRef = this.refs.get(ref);
    const sel = `SELECT ID, Name, Attribute, ParentID, Seq FROM djmdPlaylist p WHERE ${this.alive('p', 'djmdPlaylist')}`;
    const toRow = (r: Row): PlaylistRow => ({ ID: str(r.ID), Name: str(r.Name), Attribute: num(r.Attribute), ParentID: str(r.ParentID) || 'root', Seq: num(r.Seq) });
    const byId = this.db.get(`${sel} AND ID=?`, [fromRef ?? ref]);
    if (byId) return toRow(byId);
    const matches = this.db.all(`${sel} AND Attribute IN (0,1,4)`).filter((r) => norm(str(r.Name)) === norm(ref));
    if (matches.length === 1) return toRow(matches[0]!);
    if (matches.length > 1) throw new EditError(`More than one playlist is called "${ref}"; use its id.`);
    throw new EditError(`No playlist matches "${ref}".`);
  }

  private parentId(ref: string | null | undefined): string {
    if (ref === null || ref === undefined || ref === '' || ref === 'root') return 'root';
    if (!this.refs.has(ref) && /[\/]/.test(ref) && !this.db.get('SELECT 1 FROM djmdPlaylist WHERE ID=?', [ref])) return this.folderPath(ref, false);
    const p = this.playlist(ref);
    if (p.Attribute !== 1) throw new EditError(`"${p.Name}" is not a folder.`);
    return p.ID;
  }

  private trackLabels(ids: string[]): Map<string, string> {
    const out = new Map<string, string>();
    const artistCol = this.cols('djmdArtist').size ? '(SELECT Name FROM djmdArtist a WHERE a.ID=c.ArtistID)' : "''";
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400);
      for (const r of this.db.all(`SELECT c.ID AS ID, c.Title AS T, ${artistCol} AS A FROM djmdContent c WHERE ${this.alive('c', 'djmdContent')} AND c.ID IN (${chunk.map(() => '?').join(',')})`, chunk)) {
        out.set(str(r.ID), str(r.A) ? `${str(r.A)} – ${str(r.T)}` : str(r.T));
      }
    }
    return out;
  }

  private tracks(ids: string[]): Array<{ id: string; label: string }> {
    const uniq = [...new Set(ids.map(String))];
    if (!uniq.length) throw new EditError('No tracks were given.');
    const labels = this.trackLabels(uniq);
    const missing = uniq.filter((id) => !labels.has(id));
    if (missing.length) throw new EditError(`Unknown track id${missing.length > 1 ? 's' : ''}: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`);
    return uniq.map((id) => ({ id, label: labels.get(id)! }));
  }

  private songs(playlistId: string): Array<{ ID: string; ContentID: string; TrackNo: number }> {
    return this.db
      .all(`SELECT ID, ContentID, TrackNo FROM djmdSongPlaylist s WHERE PlaylistID=? AND ${this.alive('s', 'djmdSongPlaylist')} ORDER BY TrackNo, rowid`, [playlistId])
      .map((r) => ({ ID: str(r.ID), ContentID: str(r.ContentID), TrackNo: num(r.TrackNo) }));
  }

  /** Rewrites TrackNo 1..n for the given ordered song rows, touching only rows that moved. */
  private renumberSongs(rows: Array<{ ID: string; TrackNo: number }>): number {
    const usn = this.bump();
    let moved = 0;
    rows.forEach((r, i) => {
      if (r.TrackNo !== i + 1) {
        this.touch('djmdSongPlaylist', [r.ID], { TrackNo: i + 1 }, usn);
        moved++;
      }
    });
    return moved;
  }

  private siblings(parentId: string, exceptId?: string): PlaylistRow[] {
    return this.db
      .all(`SELECT ID, Name, Attribute, ParentID, Seq FROM djmdPlaylist p WHERE ParentID=? AND ${this.alive('p', 'djmdPlaylist')} ORDER BY Seq, rowid`, [parentId])
      .map((r) => ({ ID: str(r.ID), Name: str(r.Name), Attribute: num(r.Attribute), ParentID: str(r.ParentID), Seq: num(r.Seq) }))
      .filter((r) => r.ID !== exceptId);
  }

  private renumberPlaylists(rows: PlaylistRow[]): void {
    rows.forEach((r, i) => {
      if (r.Seq !== i + 1) this.touch('djmdPlaylist', [r.ID], { Seq: i + 1 }, null);
    });
  }

  private playlistMs(): number {
    return this.now.getTime();
  }

  // ---------------------------------------------------------------------- ops

  private apply(op: EditOp): void {
    switch (op.op) {
      case 'createPlaylist': return this.createPlaylist(op);
      case 'renamePlaylist': return this.renamePlaylist(op.playlist, op.name);
      case 'deletePlaylist': return this.deletePlaylist(op.playlist);
      case 'movePlaylist': return this.movePlaylist(op.playlist, op.parent, op.position);
      case 'addTracks': return this.addTracks(op.playlist, op.trackIds, op.position, op.allowDuplicates);
      case 'removeTracks': return this.removeTracks(op.playlist, op.trackIds);
      case 'reorderPlaylist': return this.reorderPlaylist(op.playlist, op.trackIds);
      case 'setRating': return this.setRating(op.trackIds, op.rating);
      case 'setColor': return this.setColor(op.trackIds, op.color);
      case 'setComment': return this.setComment(op.trackIds, op.comment);
      case 'addMyTag': return this.addMyTag(op.trackIds, op.tag, op.group);
      case 'removeMyTag': return this.removeMyTag(op.trackIds, op.tag);
      case 'mergeTracks': return this.mergeTracks(op.keep, op.remove);
      case 'setGenre': return this.setGenre(op.trackIds, op.genre);
      case 'renameGenre': return this.renameGenre(op.from, op.to);
      case 'ensureFolder': return void this.ensureFolder(op.path, op.ref);
      case 'sortFolder': return this.sortFolder(op.folder, op.descending, op.foldersFirst);
      case 'setCue': return this.setCue(op);
      case 'deleteCue': return this.deleteCue(op);
      case 'setYear': return this.setYear(op.trackIds, op.year);
      case 'setLabel': return this.setLabel(op.trackIds, op.label);
      case 'relocateTrack': return this.relocateTrack(op.trackId, op.path);
      default: throw new EditError(`Unknown change "${(op as { op: string }).op}".`);
    }
  }

  private createPlaylist(op: Extract<EditOp, { op: 'createPlaylist' }>): void {
    const name = op.name.trim();
    if (!name) throw new EditError('A playlist needs a name.');
    const parentId = this.parentId(op.parent);
    const attribute = op.folder ? 1 : 0;
    const sibs = this.siblings(parentId);
    if (sibs.some((s) => norm(s.Name) === norm(name) && s.Attribute === attribute)) {
      this.warnings.push(`There is already a ${op.folder ? 'folder' : 'playlist'} called "${name}" in the same place; a second one will be created.`);
    }
    const id = this.newNumericId('djmdPlaylist');
    this.insert('djmdPlaylist', {
      ID: id,
      Seq: sibs.length + 1,
      Name: name,
      ImagePath: null,
      Attribute: attribute,
      ParentID: parentId,
      SmartList: null,
      UUID: randomUUID(),
      rb_local_usn: this.bump(),
    });
    if (op.ref) this.refs.set(op.ref, id);
    this.xml.push({ kind: 'add', id, parentId, attribute, ms: this.playlistMs() });
    const where = parentId === 'root' ? '' : ` in "${this.playlist(parentId).Name}"`;
    this.changes.push({ area: 'playlist', action: op.folder ? 'new folder' : 'new playlist', target: name, after: `${name}${where}` });
    if (op.trackIds?.length) {
      if (op.folder) throw new EditError('Folders cannot hold tracks.');
      this.addTracks(id, op.trackIds);
    }
  }

  private renamePlaylist(ref: string, name: string): void {
    const p = this.playlist(ref);
    const next = name.trim();
    if (!next) throw new EditError('A playlist needs a name.');
    if (next === p.Name) return;
    this.touch('djmdPlaylist', [p.ID], { Name: next });
    this.xml.push({ kind: 'update', id: p.ID, ms: this.playlistMs() });
    this.changes.push({ area: 'playlist', action: 'rename', target: p.Name, before: p.Name, after: next });
  }

  private deletePlaylist(ref: string): void {
    const p = this.playlist(ref);
    const ids = [p.ID];
    for (let i = 0; i < ids.length; i++) {
      for (const r of this.db.all(`SELECT ID FROM djmdPlaylist WHERE ParentID=?`, [ids[i]!])) ids.push(str(r.ID));
    }
    let songs = 0;
    for (const id of ids) {
      songs += this.db.run('DELETE FROM djmdSongPlaylist WHERE PlaylistID=?', [id]);
      this.db.run('DELETE FROM djmdPlaylist WHERE ID=?', [id]);
      this.xml.push({ kind: 'remove', id });
    }
    this.bump();
    this.renumberPlaylists(this.siblings(p.ParentID));
    const extra = ids.length > 1 ? ` (and ${ids.length - 1} playlist${ids.length > 2 ? 's' : ''} inside it)` : '';
    this.changes.push({ area: 'playlist', action: p.Attribute === 1 ? 'delete folder' : 'delete playlist', target: p.Name, before: `${p.Name}: ${songs} track entr${songs === 1 ? 'y' : 'ies'}${extra}` });
  }

  private movePlaylist(ref: string, parent: string | null | undefined, position?: number): void {
    const p = this.playlist(ref);
    const newParent = parent === undefined ? p.ParentID : this.parentId(parent);
    // Refuse to move a folder into itself or one of its own subfolders.
    for (let cur = newParent; cur !== 'root'; ) {
      if (cur === p.ID) throw new EditError(`Can't move "${p.Name}" inside itself.`);
      const row = this.db.get('SELECT ParentID FROM djmdPlaylist WHERE ID=?', [cur]);
      cur = str(row?.ParentID) || 'root';
    }
    const dest = this.siblings(newParent, p.ID);
    const at = Math.min(Math.max(1, position ?? dest.length + 1), dest.length + 1);
    dest.splice(at - 1, 0, { ...p, Seq: -1 });
    const usn = this.bump();
    this.touch('djmdPlaylist', [p.ID], { ParentID: newParent, Seq: at }, usn);
    if (newParent !== p.ParentID) this.renumberPlaylists(this.siblings(p.ParentID, p.ID));
    this.renumberPlaylists(dest.map((r) => (r.ID === p.ID ? { ...r, Seq: at } : r)));
    this.xml.push({ kind: 'update', id: p.ID, parentId: newParent, ms: this.playlistMs() });
    const name = (id: string): string => (id === 'root' ? 'top level' : `"${this.playlist(id).Name}"`);
    this.changes.push({ area: 'playlist', action: 'move', target: p.Name, before: `${name(p.ParentID)} #${p.Seq}`, after: `${name(newParent)} #${at}` });
  }

  private requireNormal(p: PlaylistRow): void {
    if (p.Attribute === 1) throw new EditError(`"${p.Name}" is a folder; pick a playlist inside it.`);
    if (p.Attribute === 4) throw new EditError(`"${p.Name}" is a smart playlist; its tracks come from its rules.`);
    if (p.Attribute !== 0) throw new EditError(`"${p.Name}" can't be edited.`);
  }

  private addTracks(ref: string, ids: string[], position?: number, allowDuplicates = false): void {
    const p = this.playlist(ref);
    this.requireNormal(p);
    const want = this.tracks(ids);
    const current = this.songs(p.ID);
    const have = new Set(current.map((s) => s.ContentID));
    const add = allowDuplicates ? want : want.filter((t) => !have.has(t.id));
    const skipped = want.length - add.length;
    if (skipped) this.warnings.push(`${skipped} track${skipped > 1 ? 's are' : ' is'} already in "${p.Name}" and ${skipped > 1 ? 'were' : 'was'} skipped.`);
    if (!add.length) return;
    const at = Math.min(Math.max(1, position ?? current.length + 1), current.length + 1);
    const usn = this.bump();
    // Shift the tail down to make room, then insert.
    const tail = current.slice(at - 1);
    for (const s of tail) this.touch('djmdSongPlaylist', [s.ID], { TrackNo: s.TrackNo + add.length }, usn);
    add.forEach((t, i) => {
      const id = randomUUID();
      this.insert('djmdSongPlaylist', { ID: id, PlaylistID: p.ID, ContentID: t.id, TrackNo: at + i, UUID: randomUUID(), rb_local_usn: usn });
    });
    this.renumberSongs(this.songs(p.ID));
    this.xml.push({ kind: 'update', id: p.ID, ms: this.playlistMs() });
    this.changes.push({
      area: 'playlist',
      action: 'add tracks',
      target: p.Name,
      after: `${add.length} track${add.length > 1 ? 's' : ''}${position ? ` at #${at}` : ''}: ${add.slice(0, 8).map((t) => t.label).join('; ')}${add.length > 8 ? '; …' : ''}`,
    });
  }

  private removeTracks(ref: string, ids: string[]): void {
    const p = this.playlist(ref);
    this.requireNormal(p);
    const drop = new Set(ids.map(String));
    const current = this.songs(p.ID);
    const gone = current.filter((s) => drop.has(s.ContentID));
    if (!gone.length) {
      this.warnings.push(`None of those tracks are in "${p.Name}".`);
      return;
    }
    for (const s of gone) this.db.run('DELETE FROM djmdSongPlaylist WHERE ID=?', [s.ID]);
    this.renumberSongs(current.filter((s) => !drop.has(s.ContentID)));
    this.xml.push({ kind: 'update', id: p.ID, ms: this.playlistMs() });
    const labels = this.trackLabels([...new Set(gone.map((g) => g.ContentID))]);
    this.changes.push({ area: 'playlist', action: 'remove tracks', target: p.Name, before: `${gone.length} track${gone.length > 1 ? 's' : ''}: ${[...labels.values()].slice(0, 8).join('; ')}${labels.size > 8 ? '; …' : ''}` });
  }

  private reorderPlaylist(ref: string, ids: string[]): void {
    const p = this.playlist(ref);
    this.requireNormal(p);
    const current = this.songs(p.ID);
    const order = ids.map(String);
    const a = current.map((s) => s.ContentID).sort();
    const b = [...order].sort();
    if (a.length !== b.length || a.some((x, i) => x !== b[i])) {
      throw new EditError(`The new order must list exactly the ${current.length} tracks already in "${p.Name}" (each once).`);
    }
    const pool = new Map<string, typeof current>();
    for (const s of current) pool.set(s.ContentID, [...(pool.get(s.ContentID) ?? []), s]);
    const next = order.map((cid) => pool.get(cid)!.shift()!);
    const moved = this.renumberSongs(next);
    if (!moved) return;
    this.xml.push({ kind: 'update', id: p.ID, ms: this.playlistMs() });
    const labels = this.trackLabels(order.slice(0, 5));
    this.changes.push({ area: 'playlist', action: 'reorder', target: p.Name, after: `${moved} track${moved > 1 ? 's' : ''} moved; now starts ${order.slice(0, 5).map((x) => labels.get(x)).join('; ')}${order.length > 5 ? '; …' : ''}` });
  }

  private contentField(ids: string[], column: string, value: BindValue, describe: (v: unknown) => string, action: string): void {
    const list = this.tracks(ids);
    const before = new Map<string, unknown>();
    for (const t of list) before.set(t.id, this.db.get(`SELECT "${column}" AS V FROM djmdContent WHERE ID=?`, [t.id])?.V);
    const changed = list.filter((t) => str(before.get(t.id)) !== str(value));
    if (!changed.length) return;
    this.touch('djmdContent', changed.map((t) => t.id), { [column]: value });
    for (const t of changed) this.changes.push({ area: 'track', action, target: t.label, before: describe(before.get(t.id)), after: describe(value) });
  }

  private setRating(ids: string[], rating: number): void {
    const r = Math.round(rating);
    if (!(r >= 0 && r <= 5)) throw new EditError('Rating must be 0–5 stars.');
    const stars = (v: unknown): string => (num(v) ? '★'.repeat(Math.min(5, num(v))) : 'no rating');
    this.contentField(ids, 'Rating', r, stars, 'rating');
  }

  private colorTable(): Array<{ id: string; name: string }> {
    if (!this.cols('djmdColor').size) return [];
    return this.db.all('SELECT ID, Commnt FROM djmdColor ORDER BY SortKey, ID').map((r) => ({ id: str(r.ID), name: str(r.Commnt) }));
  }

  private setColor(ids: string[], color: string | null): void {
    const table = this.colorTable();
    const nameOf = (v: unknown): string => table.find((c) => c.id === str(v))?.name || 'no colour';
    let value: BindValue;
    if (color === null || /^(none|no colou?r|clear|)$/i.test(color.trim())) {
      // Use whatever this library already uses for "no colour" (NULL or a sentinel like 0).
      const known = table.map((c) => c.id);
      const r = this.db.get(
        `SELECT ColorID AS V, COUNT(*) AS N FROM djmdContent WHERE ColorID IS NULL OR ColorID NOT IN (${known.map(() => '?').join(',') || "''"}) GROUP BY ColorID ORDER BY N DESC LIMIT 1`,
        known,
      );
      value = r ? (r.V as BindValue) : null;
    } else {
      const hit = table.find((c) => norm(c.name) === norm(color));
      if (!hit) throw new EditError(`Unknown colour "${color}". Rekordbox colours: ${table.map((c) => c.name).join(', ')}.`);
      value = hit.id;
    }
    this.contentField(ids, 'ColorID', value, nameOf, 'colour');
  }

  private setComment(ids: string[], comment: string): void {
    this.contentField(ids, 'Commnt', comment, (v) => (str(v) ? `“${str(v)}”` : 'no comment'), 'comment');
  }

  private myTag(name: string, group: string | undefined, create: boolean): { id: string; name: string } | null {
    if (!this.cols('djmdMyTag').size) throw new EditError('This library has no My Tag table.');
    const tags = this.db.all(`SELECT ID, Name, Attribute, ParentID, Seq FROM djmdMyTag t WHERE ${this.alive('t', 'djmdMyTag')}`);
    const groups = tags.filter((t) => num(t.Attribute) === 1);
    const inGroup = group ? groups.find((g) => norm(str(g.Name)) === norm(group)) : undefined;
    if (group && !inGroup) throw new EditError(`No My Tag group called "${group}". Groups: ${groups.map((g) => str(g.Name)).join(', ') || 'none'}.`);
    const hit = tags.find((t) => num(t.Attribute) === 0 && norm(str(t.Name)) === norm(name) && (!inGroup || str(t.ParentID) === str(inGroup.ID)));
    if (hit) return { id: str(hit.ID), name: str(hit.Name) };
    if (!create) return null;
    const parent = inGroup ? str(inGroup.ID) : groups.length ? str([...groups].sort((a, b) => num(a.Seq) - num(b.Seq))[0]!.ID) : 'root';
    const seq = tags.filter((t) => (str(t.ParentID) || 'root') === parent).length + 1;
    const id = this.newNumericId('djmdMyTag');
    this.insert('djmdMyTag', { ID: id, Seq: seq, Name: name.trim(), Attribute: 0, ParentID: parent, UUID: randomUUID(), rb_local_usn: this.bump() });
    const groupName = parent === 'root' ? '' : ` in group "${str(groups.find((g) => str(g.ID) === parent)?.Name)}"`;
    this.changes.push({ area: 'tag', action: 'new My Tag', target: name.trim(), after: `${name.trim()}${groupName}` });
    return { id, name: name.trim() };
  }

  private addMyTag(ids: string[], tagName: string, group?: string): void {
    if (!tagName.trim()) throw new EditError('Give the My Tag name.');
    const list = this.tracks(ids);
    const tag = this.myTag(tagName, group, true)!;
    const have = new Set(this.db.all(`SELECT ContentID FROM djmdSongMyTag s WHERE MyTagID=? AND ${this.alive('s', 'djmdSongMyTag')}`, [tag.id]).map((r) => str(r.ContentID)));
    const add = list.filter((t) => !have.has(t.id));
    if (!add.length) return;
    const usn = this.bump();
    let n = have.size;
    for (const t of add) this.insert('djmdSongMyTag', { ID: randomUUID(), MyTagID: tag.id, ContentID: t.id, TrackNo: ++n, UUID: randomUUID(), rb_local_usn: usn });
    for (const t of add) this.changes.push({ area: 'track', action: 'add My Tag', target: t.label, after: tag.name });
  }

  private cueCount(id: string): number {
    if (!this.cols('djmdCue').size) return 0;
    return num(this.db.get(`SELECT COUNT(*) AS N FROM djmdCue c WHERE ContentID=? AND ${this.alive('c', 'djmdCue')}`, [id])?.N);
  }

  private mergeTracks(keepId: string, removeIds: string[]): void {
    const keep = this.tracks([keepId])[0]!;
    const drop = this.tracks(removeIds.filter((id) => String(id) !== keep.id));
    if (!drop.length) throw new EditError('Give at least one other copy to merge into the one you keep.');
    // Cues live in the analysis files too, so they are never moved between tracks: keep the copy that has them.
    const keepCues = this.cueCount(keep.id);
    const cued = drop.filter((d) => this.cueCount(d.id) > 0);
    if (!keepCues && cued.length) throw new EditError(`"${cued[0]!.label}" (id ${cued[0]!.id}) has cues and the copy you're keeping has none. Keep that copy instead so your cues stay.`);
    if (cued.length) this.warnings.push(`${cued.length} merged cop${cued.length > 1 ? 'ies have' : 'y has'} cues of ${cued.length > 1 ? 'their' : 'its'} own; only the cues of the kept copy remain in use.`);

    const row = (id: string) => this.db.get('SELECT Rating, DJPlayCount, Commnt, ColorID FROM djmdContent WHERE ID=?', [id]) ?? {};
    const k = row(keep.id);
    let rating = num(k.Rating);
    let plays = num(k.DJPlayCount);
    let comment = str(k.Commnt);
    let color = k.ColorID ?? null;
    const usn = this.bump();

    for (const d of drop) {
      // Playlists: point the copy's entries at the kept track (or drop them where it's already there).
      const entries = this.db.all(`SELECT s.ID AS ID, s.PlaylistID AS P FROM djmdSongPlaylist s WHERE ContentID=? AND ${this.alive('s', 'djmdSongPlaylist')}`, [d.id]);
      const names: string[] = [];
      for (const e of entries) {
        const pid = str(e.P);
        const has = this.db.get(`SELECT 1 FROM djmdSongPlaylist s WHERE PlaylistID=? AND ContentID=? AND ${this.alive('s', 'djmdSongPlaylist')}`, [pid, keep.id]);
        if (has) {
          this.db.run('DELETE FROM djmdSongPlaylist WHERE ID=?', [str(e.ID)]);
          this.renumberSongs(this.songs(pid));
        } else this.touch('djmdSongPlaylist', [str(e.ID)], { ContentID: keep.id }, usn);
        this.xml.push({ kind: 'update', id: pid, ms: this.playlistMs() });
        names.push(str(this.db.get('SELECT Name FROM djmdPlaylist WHERE ID=?', [pid])?.Name));
      }
      if (names.length) this.changes.push({ area: 'playlist', action: 'merge duplicate', target: d.label, before: `in ${names.length} playlist${names.length > 1 ? 's' : ''}`, after: `kept copy takes its place in ${names.slice(0, 5).join('; ')}${names.length > 5 ? '; …' : ''}` });

      // Play history
      if (this.cols('djmdSongHistory').size) {
        const hist = this.db.all(`SELECT ID FROM djmdSongHistory s WHERE ContentID=? AND ${this.alive('s', 'djmdSongHistory')}`, [d.id]).map((r) => str(r.ID));
        if (hist.length) {
          this.touch('djmdSongHistory', hist, { ContentID: keep.id }, usn);
          this.changes.push({ area: 'track', action: 'move play history', target: d.label, after: `${hist.length} play${hist.length > 1 ? 's' : ''} now count for the kept copy` });
        }
      }

      // My Tags
      if (this.cols('djmdSongMyTag').size) {
        const keepTags = new Set(this.db.all(`SELECT MyTagID FROM djmdSongMyTag s WHERE ContentID=? AND ${this.alive('s', 'djmdSongMyTag')}`, [keep.id]).map((r) => str(r.MyTagID)));
        for (const r of this.db.all(`SELECT MyTagID FROM djmdSongMyTag s WHERE ContentID=? AND ${this.alive('s', 'djmdSongMyTag')}`, [d.id])) {
          const tag = str(r.MyTagID);
          if (keepTags.has(tag)) continue;
          const n = num(this.db.get('SELECT COUNT(*) AS N FROM djmdSongMyTag WHERE MyTagID=?', [tag])?.N);
          this.insert('djmdSongMyTag', { ID: randomUUID(), MyTagID: tag, ContentID: keep.id, TrackNo: n + 1, UUID: randomUUID(), rb_local_usn: usn });
          keepTags.add(tag);
          this.changes.push({ area: 'track', action: 'add My Tag', target: keep.label, after: str(this.db.get('SELECT Name FROM djmdMyTag WHERE ID=?', [tag])?.Name) });
        }
      }

      const r = row(d.id);
      rating = Math.max(rating, num(r.Rating));
      plays += num(r.DJPlayCount);
      if (!comment && str(r.Commnt)) comment = str(r.Commnt);
      if ((color === null || color === '' || color === 0) && r.ColorID) color = r.ColorID;
    }

    const before = row(keep.id);
    const updates: Record<string, BindValue> = {};
    if (rating !== num(before.Rating)) updates.Rating = rating;
    if (plays !== num(before.DJPlayCount)) updates.DJPlayCount = plays;
    if (comment !== str(before.Commnt)) updates.Commnt = comment;
    if (str(color) !== str(before.ColorID)) updates.ColorID = color as BindValue;
    if (Object.keys(updates).length) {
      this.touch('djmdContent', [keep.id], updates, usn);
      this.changes.push({ area: 'track', action: 'merge details', target: keep.label, after: Object.entries({ rating: updates.Rating !== undefined ? `${rating}★` : '', plays: updates.DJPlayCount !== undefined ? `${plays} plays` : '', comment: updates.Commnt !== undefined ? 'comment' : '', colour: updates.ColorID !== undefined ? 'colour' : '' }).map(([, v]) => v).filter(Boolean).join(', ') });
    }
    this.warnings.push(`The merged cop${drop.length > 1 ? 'ies stay' : 'y stays'} in your collection but in no playlist. Delete ${drop.length > 1 ? 'them' : 'it'} in Rekordbox (right-click → Remove from Collection) when you're happy.`);
  }

  // ------------------------------------------------------------- genres

  private genreRows(): Array<{ ID: string; Name: string }> {
    if (!this.cols('djmdGenre').size) throw new EditError('This library has no genre table.');
    return this.db.all(`SELECT ID, Name FROM djmdGenre g WHERE ${this.alive('g', 'djmdGenre')}`).map((r) => ({ ID: str(r.ID), Name: str(r.Name) }));
  }

  /** Finds a genre by name (ignoring case, accents, spaces and dashes) or creates it. */
  private genreId(name: string): { id: string; name: string } {
    const key = (x: string) => norm(x).replace(/[\s\-_/&.]+/g, '');
    const want = name.trim();
    const exact = this.genreRows().find((g) => g.Name === want) ?? this.genreRows().find((g) => key(g.Name) === key(want));
    if (exact) return { id: exact.ID, name: exact.Name };
    const id = this.newNumericId('djmdGenre');
    this.insert('djmdGenre', { ID: id, Name: want, UUID: randomUUID(), rb_local_usn: this.bump() });
    this.changes.push({ area: 'tag', action: 'new genre', target: want, after: want });
    return { id, name: want };
  }

  private setGenre(ids: string[], genre: string | null): void {
    const clear = genre === null || !genre.trim();
    const g = clear ? null : this.genreId(genre!);
    const names = new Map(this.genreRows().map((r) => [r.ID, r.Name]));
    this.contentField(ids, 'GenreID', g ? g.id : null, (v) => names.get(str(v)) || 'no genre', 'genre');
  }

  private renameGenre(from: string, to: string): void {
    if (!to.trim()) throw new EditError('Give the new genre name.');
    const key = (x: string) => norm(x).replace(/[\s\-_/&.]+/g, '');
    const src = this.genreRows().filter((g) => key(g.Name) === key(from) || norm(g.Name) === norm(from));
    if (!src.length) throw new EditError(`No genre called "${from}".`);
    const ids = src.map((g) => g.ID);
    const tracks = this.db.all(`SELECT ID FROM djmdContent c WHERE ${this.alive('c', 'djmdContent')} AND GenreID IN (${ids.map(() => '?').join(',')})`, ids).map((r) => str(r.ID));
    if (!tracks.length) {
      this.warnings.push(`No tracks have the genre "${from}".`);
      return;
    }
    const target = this.genreId(to);
    const moving = tracks.filter((id) => !(src.length === 1 && src[0]!.ID === target.id && src[0]!.Name === target.name));
    if (!moving.length) return;
    this.touch('djmdContent', moving, { GenreID: target.id });
    this.changes.push({ area: 'track', action: 'retag genre', target: `${moving.length} track${moving.length > 1 ? 's' : ''}`, before: [...new Set(src.map((g) => g.Name))].join(', '), after: target.name });
  }

  // ------------------------------------------------------------- year and label

  private setYear(ids: string[], year: number | null): void {
    if (year !== null && !(Number.isInteger(year) && year >= 1900 && year <= 2100)) throw new EditError('Give a four-digit year, like 2019.');
    this.contentField(ids, 'ReleaseYear', year, (v) => (num(v) ? String(num(v)) : 'no year'), 'year');
  }

  private setLabel(ids: string[], label: string | null): void {
    if (!this.cols('djmdLabel').size) throw new EditError('This library has no label table.');
    const rows = this.db.all(`SELECT ID, Name FROM djmdLabel l WHERE ${this.alive('l', 'djmdLabel')}`).map((r) => ({ id: str(r.ID), name: str(r.Name) }));
    const want = label?.trim() ?? '';
    let id: string | null = null;
    if (want) {
      id = (rows.find((r) => r.name === want) ?? rows.find((r) => norm(r.name) === norm(want)))?.id ?? null;
      if (!id) {
        id = this.newNumericId('djmdLabel');
        this.insert('djmdLabel', { ID: id, Name: want, UUID: randomUUID(), rb_local_usn: this.bump() });
        rows.push({ id, name: want });
      }
    }
    const names = new Map(rows.map((r) => [r.id, r.name]));
    this.contentField(ids, 'LabelID', id, (v) => names.get(str(v)) || 'no label', 'label');
  }

  // ------------------------------------------------------------- moved files

  private relocateTrack(trackId: string, path: string): void {
    const t = this.tracks([trackId])[0]!;
    // Rekordbox stores forward slashes on every system.
    const to = path.trim().replace(/\\/g, '/');
    if (!/^(\/|[A-Za-z]:\/)/.test(to) || to.endsWith('/')) throw new EditError(`"${path}" is not a full path to a file.`);
    const row = this.db.get('SELECT FolderPath, FileNameL, OrgFolderPath FROM djmdContent WHERE ID=?', [t.id]) ?? {};
    const from = str(row.FolderPath);
    if (from === to) return;
    const ext = (p: string): string => /\.([A-Za-z0-9]+)$/.exec(p)?.[1]?.toLowerCase() ?? '';
    const same = (a: string, b: string): boolean => a === b || [a, b].every((x) => x === 'aif' || x === 'aiff');
    if (!same(ext(from), ext(to))) throw new EditError(`"${t.label}" is a .${ext(from)} file and the new one is .${ext(to)}. A different format would put the beat grid and cues out of place, so import it as a new track instead.`);
    const other = this.db.get(`SELECT ID FROM djmdContent c WHERE ${this.alive('c', 'djmdContent')} AND FolderPath=? AND ID<>?`, [to, t.id]);
    if (other) throw new EditError(`The file for "${t.label}" is already in your library as another track (id ${str(other.ID)}). Merge the two copies instead.`);
    const values: Record<string, BindValue> = { FolderPath: to };
    const name = to.split('/').pop()!;
    if (str(row.FileNameL) !== name) values.FileNameL = name;
    if (str(row.OrgFolderPath) === from && from) values.OrgFolderPath = to;
    this.touch('djmdContent', [t.id], values);
    this.movedTracks.set(t.id, { from: this.movedTracks.get(t.id)?.from ?? from, to });
    this.changes.push({ area: 'track', action: 'relink file', target: t.label, before: from || 'no file', after: to });
  }

  // ------------------------------------------------------------- folders

  /** Resolves (and with create=true, builds) a folder path like "Gigs/2026". */
  private folderPath(path: string, create: boolean): string {
    const parts = path.split(/[\\/]+/).map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return 'root';
    let parent = 'root';
    for (const name of parts) {
      const hit = this.siblings(parent).find((s) => s.Attribute === 1 && norm(s.Name) === norm(name));
      if (hit) {
        parent = hit.ID;
        continue;
      }
      if (!create) throw new EditError(`No folder "${name}" in "${path}". Create it first with ensureFolder.`);
      const ref = `__path_${parent}_${name}`;
      this.createPlaylist({ op: 'createPlaylist', name, parent, folder: true, ref });
      parent = this.refs.get(ref)!;
    }
    return parent;
  }

  private ensureFolder(path: string, ref?: string): string {
    const id = this.folderPath(path, true);
    if (id === 'root') throw new EditError('Give a folder path, like "Gigs/2026".');
    if (ref) this.refs.set(ref, id);
    return id;
  }

  private sortFolder(folder: string | null | undefined, descending = false, foldersFirst = true): void {
    const parent = this.parentId(folder);
    const sibs = this.siblings(parent);
    const sorted = [...sibs].sort((a, b) => (foldersFirst ? Number(b.Attribute === 1) - Number(a.Attribute === 1) : 0) || NAME_COLLATOR.compare(a.Name, b.Name) * (descending ? -1 : 1));
    if (sorted.every((r, i) => r.ID === sibs[i]!.ID)) return;
    this.renumberPlaylists(sorted);
    for (const r of sorted) this.xml.push({ kind: 'update', id: r.ID, ms: this.playlistMs() });
    const where = parent === 'root' ? 'top level' : this.playlist(parent).Name;
    this.changes.push({ area: 'playlist', action: 'sort', target: where, after: `${sorted.length} items A–Z${descending ? ' (reversed)' : ''}: ${sorted.slice(0, 6).map((r) => r.Name).join(', ')}${sorted.length > 6 ? ', …' : ''}` });
  }

  // ------------------------------------------------------------- cues

  private cueRows(trackId: string): Array<{ ID: string; InMsec: number; OutMsec: number; Kind: number; Comment: string }> {
    if (!this.cols('djmdCue').size) throw new EditError('This library has no cue table.');
    return this.db
      .all(`SELECT ID, InMsec, OutMsec, Kind, Comment FROM djmdCue c WHERE ContentID=? AND ${this.alive('c', 'djmdCue')} ORDER BY Kind, InMsec`, [trackId])
      .map((r) => ({ ID: str(r.ID), InMsec: num(r.InMsec), OutMsec: num(r.OutMsec), Kind: num(r.Kind), Comment: str(r.Comment) }));
  }

  private cueLabel(kind: number, ms: number, out: number): string {
    const t = (x: number) => `${Math.floor(x / 60000)}:${String(Math.floor((x % 60000) / 1000)).padStart(2, '0')}.${String(Math.floor((x % 1000) / 100))}`;
    const slot = KIND_TO_SLOT[kind];
    return `${slot ? `hot cue ${slot}` : 'memory cue'} at ${t(ms)}${out > ms ? ` (loop to ${t(out)})` : ''}`;
  }

  private setCue(op: Extract<EditOp, { op: 'setCue' }>): void {
    const t = this.tracks([op.trackId])[0]!;
    const slot = op.slot.trim().toUpperCase();
    const memory = /^(MEMORY|MEM|M)$/.test(slot);
    const kind = memory ? 0 : SLOT_TO_KIND[slot];
    if (kind === undefined) throw new EditError(`Cue slot must be A–H or "memory", not "${op.slot}".`);
    const lengthMs = num(this.db.get('SELECT Length AS L FROM djmdContent WHERE ID=?', [t.id])?.L) * 1000;
    const ms = Math.round(op.timeMs);
    if (!(ms >= 0) || (lengthMs > 0 && ms >= lengthMs)) throw new EditError(`Cue time ${ms} ms is outside "${t.label}" (0–${Math.round(lengthMs)} ms).`);
    const out = op.loopEndMs === undefined || op.loopEndMs === null ? -1 : Math.round(op.loopEndMs);
    if (out !== -1 && (out <= ms || (lengthMs > 0 && out > lengthMs))) throw new EditError('A loop must end after it starts and before the track ends.');
    const rows = this.cueRows(t.id);
    const existing = memory ? rows.find((r) => r.Kind === 0 && Math.abs(r.InMsec - ms) <= 50) : rows.find((r) => r.Kind === kind);
    const comment = op.comment ?? existing?.Comment ?? '';
    const usn = this.bump();
    const frame = (x: number) => (x < 0 ? -1 : Math.round(x * 0.15));
    if (existing) {
      if (existing.InMsec === ms && existing.OutMsec === out && existing.Comment === comment) return;
      this.touch('djmdCue', [existing.ID], { InMsec: ms, InFrame: frame(ms), OutMsec: out, OutFrame: frame(out), Comment: comment }, usn);
    } else {
      const content = this.db.get('SELECT UUID FROM djmdContent WHERE ID=?', [t.id]);
      this.insert('djmdCue', {
        ID: this.newNumericId('djmdCue'),
        ContentID: t.id,
        InMsec: ms,
        InFrame: frame(ms),
        InMpegFrame: 0,
        InMpegAbs: 0,
        OutMsec: out,
        OutFrame: frame(out),
        OutMpegFrame: 0,
        OutMpegAbs: 0,
        Kind: kind,
        Color: -1,
        ColorTableIndex: memory ? null : 0,
        ActiveLoop: 0,
        Comment: comment,
        BeatLoopSize: 0,
        ContentUUID: str(content?.UUID) || null,
        UUID: randomUUID(),
        rb_local_usn: usn,
      });
    }
    this.cueTracks.add(t.id);
    this.changes.push({
      area: 'track',
      action: existing ? 'move cue' : 'add cue',
      target: t.label,
      before: existing ? this.cueLabel(existing.Kind, existing.InMsec, existing.OutMsec) : undefined,
      after: this.cueLabel(kind, ms, out) + (comment ? ` “${comment}”` : ''),
    });
  }

  private deleteCue(op: Extract<EditOp, { op: 'deleteCue' }>): void {
    const t = this.tracks([op.trackId])[0]!;
    const rows = this.cueRows(t.id);
    let gone: typeof rows;
    if (op.all) gone = rows.filter((r) => op.all === 'all' || (op.all === 'hot' ? r.Kind > 0 : r.Kind === 0));
    else if (op.slot && !/^(memory|mem|m)$/i.test(op.slot.trim())) {
      const kind = SLOT_TO_KIND[op.slot.trim().toUpperCase()];
      if (kind === undefined) throw new EditError(`Cue slot must be A–H, not "${op.slot}".`);
      gone = rows.filter((r) => r.Kind === kind);
    } else if (op.timeMs !== undefined) {
      gone = rows.filter((r) => r.Kind === 0 && Math.abs(r.InMsec - op.timeMs!) <= 500).slice(0, 1);
    } else throw new EditError('Say which cue to delete: a hot cue slot, a memory cue time, or all.');
    if (!gone.length) {
      this.warnings.push(`"${t.label}" has no such cue.`);
      return;
    }
    for (const r of gone) this.db.run('DELETE FROM djmdCue WHERE ID=?', [r.ID]);
    this.bump();
    this.cueTracks.add(t.id);
    for (const r of gone) this.changes.push({ area: 'track', action: 'delete cue', target: t.label, before: this.cueLabel(r.Kind, r.InMsec, r.OutMsec) + (r.Comment ? ` “${r.Comment}”` : '') });
  }

  private removeMyTag(ids: string[], tagName: string): void {
    const list = this.tracks(ids);
    const tag = this.myTag(tagName, undefined, false);
    if (!tag) throw new EditError(`No My Tag called "${tagName}".`);
    const removed: string[] = [];
    for (const t of list) if (this.db.run('DELETE FROM djmdSongMyTag WHERE MyTagID=? AND ContentID=?', [tag.id, t.id])) removed.push(t.label);
    if (!removed.length) return;
    this.bump();
    for (const label of removed) this.changes.push({ area: 'track', action: 'remove My Tag', target: label, before: tag.name });
  }
}

/** Applies playlist XML edits to the text of masterPlaylists6.xml. */
export function applyPlaylistXml(text: string, edits: PlaylistXmlEdit[]): string {
  const hex = (id: string): string => (id === 'root' ? '0' : Number(id).toString(16).toUpperCase());
  let out = text;
  const nodeRe = (id: string): RegExp => new RegExp(`[ \\t]*<NODE\\b[^>]*\\bId="${hex(id)}"[^>]*/>\\r?\\n?`, 'i');
  for (const e of edits) {
    if (!/^\d+$/.test(e.id)) continue;
    if (e.kind === 'add') {
      const node = `<NODE Id="${hex(e.id)}" ParentId="${hex(e.parentId)}" Attribute="${e.attribute}" Timestamp="${e.ms}" Lib_Type="0" CheckType="0"/>`;
      if (nodeRe(e.id).test(out)) continue;
      const m = /([ \t]*)<\/PLAYLISTS>/i.exec(out);
      if (!m) continue;
      const indent = /\n([ \t]*)<NODE\b/.exec(out)?.[1] ?? `${m[1]}  `;
      out = out.slice(0, m.index) + `${indent}${node}\n` + out.slice(m.index);
    } else if (e.kind === 'remove') {
      out = out.replace(nodeRe(e.id), '');
    } else {
      out = out.replace(nodeRe(e.id), (node) => {
        let n = node.replace(/\bTimestamp="\d*"/, `Timestamp="${e.ms}"`);
        if (e.parentId !== undefined) n = n.replace(/\bParentId="[^"]*"/, `ParentId="${hex(e.parentId)}"`);
        return n;
      });
    }
  }
  return out;
}
