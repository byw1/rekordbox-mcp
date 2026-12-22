import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);

// ../core/src/engine-worker.ts
import { parentPort, workerData } from "node:worker_threads";

// ../core/src/engine.ts
import { createHash } from "node:crypto";
import { existsSync, promises as fsp } from "node:fs";
import { join as join2 } from "node:path";
import { deserialize, serialize } from "node:v8";

// ../core/src/keys.ts
var NOTE_TO_PC = {
  C: 0,
  "B#": 0,
  "C#": 1,
  DB: 1,
  D: 2,
  "D#": 3,
  EB: 3,
  E: 4,
  FB: 4,
  F: 5,
  "E#": 5,
  "F#": 6,
  GB: 6,
  G: 7,
  "G#": 8,
  AB: 8,
  A: 9,
  "A#": 10,
  BB: 10,
  B: 11,
  CB: 11
};
var MINOR_PC_TO_CAMELOT = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
var MAJOR_PC_TO_CAMELOT = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1];
function parseKey(raw) {
  if (!raw) return null;
  const s = raw.trim().replace(/♯/g, "#").replace(/♭/g, "b");
  if (!s) return null;
  let m = /^(1[0-2]|[1-9])\s*([ABab])$/.exec(s);
  if (m) return { number: Number(m[1]), letter: m[2].toUpperCase() };
  m = /^(1[0-2]|[1-9])\s*([mdMD])$/.exec(s);
  if (m) {
    const open = Number(m[1]);
    const number = (open + 6) % 12 + 1;
    return { number, letter: m[2].toLowerCase() === "m" ? "A" : "B" };
  }
  m = /^([A-Ga-g])([#b]?)\s*(m|min|minor|maj|major)?$/.exec(s);
  if (m) {
    const note = (m[1].toUpperCase() + (m[2] ?? "")).toUpperCase();
    const pc = NOTE_TO_PC[note];
    if (pc === void 0) return null;
    const minor = m[3] !== void 0 && m[3].toLowerCase().startsWith("m") && !m[3].toLowerCase().startsWith("maj");
    return minor ? { number: MINOR_PC_TO_CAMELOT[pc], letter: "A" } : { number: MAJOR_PC_TO_CAMELOT[pc], letter: "B" };
  }
  return null;
}
function camelotCode(k2) {
  return k2 ? `${k2.number}${k2.letter}` : null;
}

// ../core/src/locate.ts
import { homedir, platform } from "node:os";
function toLocalPath(stored, os = platform()) {
  if (!stored) return stored;
  let p = stored;
  if (/^file:\/\//i.test(p)) {
    p = safeDecode(p.replace(/^file:\/\/(localhost)?/i, ""));
    if (/^\/[A-Za-z]:[\\/]/.test(p)) p = p.slice(1);
  }
  if (os === "win32" && /^[A-Za-z]:[\\/]/.test(p)) p = p.replace(/\//g, "\\");
  return p;
}
function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s.replace(/%[0-9A-Fa-f]{2}/g, (m) => {
      try {
        return decodeURIComponent(m);
      } catch {
        return m;
      }
    });
  }
}

// ../core/src/device-snapshot.ts
import { dirname, join } from "node:path";

// ../core/src/pdb.ts
var PAGE_HEADER = 40;
function dstr(buf, at) {
  if (at <= 0 || at >= buf.length) return "";
  const h = buf[at];
  if (h & 1) {
    const len2 = (h >> 1) - 1;
    return len2 > 0 && at + 1 + len2 <= buf.length ? buf.toString("latin1", at + 1, at + 1 + len2) : "";
  }
  if (at + 4 > buf.length) return "";
  const len = buf.readUInt16LE(at + 1) - 4;
  if (len <= 0 || at + 4 + len > buf.length) return "";
  if (h === 64) return buf.toString("latin1", at + 4, at + 4 + len);
  if (h === 144) return buf.toString("utf16le", at + 4, at + 4 + len);
  return "";
}
function* rows(buf, table) {
  if (buf.length < 28) return;
  const pageSize = buf.readUInt32LE(4);
  const numTables = buf.readUInt32LE(8);
  if (pageSize < 512 || pageSize > 65536 || numTables > 64) return;
  for (let t2 = 0; t2 < numTables; t2++) {
    const p = 28 + t2 * 16;
    if (p + 16 > buf.length) return;
    if (buf.readUInt32LE(p) !== table) continue;
    let page = buf.readUInt32LE(p + 8);
    const last2 = buf.readUInt32LE(p + 12);
    const seen = /* @__PURE__ */ new Set();
    while (!seen.has(page) && (page + 1) * pageSize <= buf.length) {
      seen.add(page);
      const base = page * pageSize;
      const next = buf.readUInt32LE(base + 12);
      const flags = buf[base + 27];
      if ((flags & 64) === 0 && buf.readUInt32LE(base + 8) === table) {
        const n = buf.readUIntLE(base + 24, 3) & 8191;
        const groups = Math.ceil(n / 16);
        const end = base + pageSize;
        for (let g = 0; g < groups; g++) {
          const gEnd = end - g * 36;
          const present = buf.readUInt16LE(gEnd - 4);
          for (let i = 0; i < 16 && g * 16 + i < n; i++) {
            if (!(present & 1 << i)) continue;
            const ofs = buf.readUInt16LE(gEnd - 6 - i * 2);
            const at = base + PAGE_HEADER + ofs;
            if (at < end) yield at;
          }
        }
      }
      if (page === last2) break;
      page = next;
    }
  }
}
function idNameTable(buf, table, nameAt) {
  const m = /* @__PURE__ */ new Map();
  for (const r of rows(buf, table)) m.set(buf.readUInt32LE(r), dstr(buf, r + nameAt));
  return m;
}
function nearFarName(buf, r, nearAt) {
  const subtype = buf.readUInt16LE(r);
  const ofs = subtype === 100 ? buf.readUInt16LE(r + nearAt + 1) : buf[r + nearAt];
  return dstr(buf, r + ofs);
}
function parseExportPdb(buf) {
  const genres = idNameTable(buf, 1 /* Genres */, 4);
  const labels = idNameTable(buf, 4 /* Labels */, 4);
  const keys = idNameTable(buf, 5 /* Keys */, 8);
  const artists = /* @__PURE__ */ new Map();
  for (const r of rows(buf, 2 /* Artists */)) artists.set(buf.readUInt32LE(r + 4), nearFarName(buf, r, 9));
  const albums = /* @__PURE__ */ new Map();
  for (const r of rows(buf, 3 /* Albums */)) albums.set(buf.readUInt32LE(r + 12), nearFarName(buf, r, 21));
  const tracks = [];
  for (const r of rows(buf, 0 /* Tracks */)) {
    if (r + 94 + 42 > buf.length) continue;
    const s = (i) => dstr(buf, r + buf.readUInt16LE(r + 94 + i * 2));
    const keyName = keys.get(buf.readUInt32LE(r + 32)) ?? "";
    const k2 = parseKey(keyName);
    const year = buf.readUInt16LE(r + 80);
    tracks.push({
      id: String(buf.readUInt32LE(r + 72)),
      title: s(17),
      artist: artists.get(buf.readUInt32LE(r + 68)) ?? "",
      album: albums.get(buf.readUInt32LE(r + 64)) ?? "",
      genre: genres.get(buf.readUInt32LE(r + 60)) ?? "",
      label: labels.get(buf.readUInt32LE(r + 40)) ?? "",
      remixer: artists.get(buf.readUInt32LE(r + 44)) ?? "",
      key: keyName,
      camelot: camelotCode(k2),
      _key: k2,
      bpm: buf.readUInt32LE(r + 56) / 100,
      durationSec: buf.readUInt16LE(r + 84),
      rating: Math.min(5, buf[r + 89]),
      bitrate: buf.readUInt32LE(r + 48),
      sampleRate: buf.readUInt32LE(r + 8),
      fileSize: buf.readUInt32LE(r + 16),
      playCount: buf.readUInt16LE(r + 78),
      year: year || null,
      comment: s(16),
      dateAdded: s(10) || null,
      path: s(20),
      filename: s(19),
      anlzPath: s(14)
    });
  }
  const entries = /* @__PURE__ */ new Map();
  for (const r of rows(buf, 8 /* PlaylistEntries */)) {
    const pl = String(buf.readUInt32LE(r + 8));
    (entries.get(pl) ?? entries.set(pl, []).get(pl)).push({ i: buf.readUInt32LE(r), t: String(buf.readUInt32LE(r + 4)) });
  }
  const playlists = [];
  for (const r of rows(buf, 7 /* PlaylistTree */)) {
    const id = String(buf.readUInt32LE(r + 12));
    playlists.push({
      id,
      name: dstr(buf, r + 20),
      parentId: String(buf.readUInt32LE(r)),
      folder: buf.readUInt32LE(r + 16) !== 0,
      sortOrder: buf.readUInt32LE(r + 8),
      trackIds: (entries.get(id) ?? []).sort((a, b) => a.i - b.i).map((e) => e.t)
    });
  }
  playlists.sort((a, b) => a.sortOrder - b.sortOrder);
  return { tracks, playlists };
}

// ../core/src/device-snapshot.ts
function isDeviceExport(dbPath) {
  return /[\\/]export\.pdb$/i.test(dbPath);
}
function toTrack(d, root) {
  const dateAdded = dateOnly(d.dateAdded);
  const t2 = {
    id: d.id,
    title: d.title || d.filename,
    artist: d.artist,
    album: d.album,
    genre: d.genre,
    label: d.label,
    remixer: d.remixer,
    key: d.key,
    camelot: d.camelot,
    bpm: d.bpm,
    durationSec: d.durationSec,
    rating: d.rating,
    color: null,
    comment: d.comment,
    year: d.year,
    dateAdded,
    playCount: d.playCount,
    path: d.path ? join(root, d.path) : "",
    fileType: "",
    bitrate: d.bitrate,
    myTags: [],
    analysed: !!d.anlzPath,
    isSample: false,
    source: "local",
    anlzPath: d.anlzPath || null,
    _key: d._key,
    _text: "",
    _smart: {
      title: d.title,
      artist: d.artist,
      album: d.album,
      albumArtist: "",
      originalArtist: "",
      composer: "",
      remixer: d.remixer,
      genre: d.genre,
      label: d.label,
      key: d.key,
      comment: d.comment,
      fileName: d.filename,
      bpm100: Math.round(d.bpm * 100),
      rating: d.rating,
      playCount: d.playCount,
      durationSec: d.durationSec,
      year: d.year ?? 0,
      colorId: "",
      myTagIds: [],
      stockDate: dateAdded,
      createdAt: dateAdded,
      releaseDate: null
    }
  };
  t2._text = normalise([t2.title, t2.artist, t2.album, t2.genre, t2.label, t2.remixer, t2.comment].join("  "));
  return t2;
}
function deviceSnapshot(pdb, base) {
  const t0 = performance.now();
  const data = parseExportPdb(pdb);
  const root = dirname(dirname(dirname(base.dbPath)));
  const tracks = data.tracks.map((d) => toTrack(d, root));
  const ids = new Set(tracks.map((t2) => t2.id));
  const folders = new Set(data.playlists.filter((p) => p.folder).map((p) => p.id));
  const members = data.playlists.map((p) => [p.id, p.trackIds.filter((id) => ids.has(id))]);
  const counts = new Map(members.map(([id, list]) => [id, list.length]));
  const playlists = data.playlists.map(
    (p) => ({ id: p.id, name: p.name, kind: p.folder ? "folder" : "playlist", parentId: folders.has(p.parentId) ? p.parentId : null, trackCount: counts.get(p.id) ?? 0 })
  );
  return {
    format: SNAPSHOT_FORMAT,
    dbPath: base.dbPath,
    stamp: base.stamp,
    dbVersion: null,
    walPages: 0,
    tracks,
    sigs: tracks.map(() => 0),
    playlists,
    playlistMembers: members,
    histories: [],
    historyMembers: [],
    historyLastAt: [],
    cues: [],
    hasHistory: false,
    builtAt: (/* @__PURE__ */ new Date()).toISOString(),
    buildMs: Math.round(performance.now() - t0)
  };
}

// ../core/src/smartlist.ts
function decode(s) {
  return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&");
}
function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/(\w+)\s*=\s*"([^"]*)"/g)) out[m[1]] = decode(m[2]);
  return out;
}
function parseSmartList(xml) {
  if (!xml) return null;
  const node = /<NODE\b[^>]*>/i.exec(xml);
  if (!node) return null;
  const root = attrs(node[0]);
  const conditions = [];
  for (const m of xml.matchAll(/<CONDITION\b[^>]*\/?>/gi)) {
    const a = attrs(m[0]);
    conditions.push({
      property: a.PropertyName ?? "",
      operator: Number(a.Operator ?? 0),
      unit: a.ValueUnit ?? "",
      left: a.ValueLeft ?? "",
      right: a.ValueRight ?? ""
    });
  }
  return { matchAll: Number(root.LogicalOperator ?? 1) !== 2, conditions };
}
var STRING_PROPS = {
  artist: "artist",
  album: "album",
  albumArtist: "albumArtist",
  originalArtist: "originalArtist",
  comments: "comment",
  producer: "composer",
  fileName: "fileName",
  genre: "genre",
  key: "key",
  label: "label",
  remixedBy: "remixer",
  name: "title"
};
var NUMBER_PROPS = {
  bpm: "bpm100",
  counter: "playCount",
  rating: "rating",
  duration: "durationSec",
  year: "year"
};
var DATE_PROPS = {
  stockDate: "stockDate",
  dateCreated: "createdAt",
  dateReleased: "releaseDate"
};
function daysAgo(n, unit) {
  if (!Number.isFinite(n) || Math.abs(n) > 1e6) return null;
  const d = /* @__PURE__ */ new Date();
  if (unit === "month") d.setMonth(d.getMonth() - n);
  else d.setDate(d.getDate() - n);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}
function testCondition(c, t2) {
  const op = c.operator;
  if (c.property in STRING_PROPS) {
    const v2 = String(t2[STRING_PROPS[c.property]] ?? "").toLowerCase();
    const x = c.left.toLowerCase();
    switch (op) {
      case 1:
        return v2 === x;
      case 2:
        return v2 !== x;
      case 8:
        return v2.includes(x);
      case 9:
        return !v2.includes(x);
      case 10:
        return v2.startsWith(x);
      case 11:
        return v2.endsWith(x);
      default:
        return false;
    }
  }
  if (c.property in NUMBER_PROPS) {
    const v2 = Number(t2[NUMBER_PROPS[c.property]] ?? 0);
    const a = Number(c.left);
    const b = Number(c.right);
    switch (op) {
      case 1:
        return v2 === a;
      case 2:
        return v2 !== a;
      case 3:
        return v2 > a;
      case 4:
        return v2 < a;
      case 5:
        return v2 >= Math.min(a, b) && v2 <= Math.max(a, b);
      default:
        return false;
    }
  }
  if (c.property in DATE_PROPS) {
    const v2 = t2[DATE_PROPS[c.property]] ?? "";
    if (!v2) return false;
    const d = v2.slice(0, 10);
    switch (op) {
      case 1:
        return d === c.left;
      case 2:
        return d !== c.left;
      case 3:
        return d > c.left;
      case 4:
        return d < c.left;
      case 5:
        return d >= c.left && d <= c.right;
      case 6: {
        const since = daysAgo(Number(c.left), c.unit);
        return since !== null && d >= since;
      }
      case 7: {
        const since = daysAgo(Number(c.left), c.unit);
        return since !== null && d < since;
      }
      default:
        return false;
    }
  }
  if (c.property === "grouping") {
    return op === 2 ? t2.colorId !== c.left : t2.colorId === c.left;
  }
  if (c.property === "myTag") {
    let id = Number(c.left);
    if (id < 0) id += 2 ** 32;
    const has = t2.myTagIds.includes(String(id));
    return op === 9 ? !has : has;
  }
  return true;
}
function matchesSmartList(def, t2) {
  if (!def.conditions.length) return false;
  return def.matchAll ? def.conditions.every((c) => testCondition(c, t2)) : def.conditions.some((c) => testCondition(c, t2));
}

// ../core/src/sqlcipher.ts
import { createCipheriv, createDecipheriv, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { inflateSync } from "node:zlib";
var SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");
var SALT_LEN = 16;
var IV_LEN = 16;
var HMAC_LEN = 64;
var RESERVE = IV_LEN + HMAC_LEN;
var KDF_ITER = 256e3;
var HMAC_SALT_MASK = 58;
var DEFAULT_PAGE_SIZE = 4096;
var KEY_BLOB = "PN_Pq^*N>(JYe*u^8;Yg76HuZ<mR13S?=>)b9;DpoTXV(6ItkU`}8*m6tx_I{Solh_N#dfe{v=";
var KEY_BLOB_XOR = Buffer.from("657f48f84c437cc1", "latin1");
var B85_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~";
function base85Decode(input) {
  const pad = (5 - input.length % 5) % 5;
  const s = input + "~".repeat(pad);
  const out = Buffer.alloc(s.length / 5 * 4);
  let o = 0;
  for (let i = 0; i < s.length; i += 5) {
    let v2 = 0;
    for (let j = 0; j < 5; j++) {
      const idx = B85_ALPHABET.indexOf(s[i + j]);
      if (idx < 0) throw new Error("invalid base85 input");
      v2 = v2 * 85 + idx;
    }
    out.writeUInt32BE(v2 >>> 0, o);
    o += 4;
  }
  return out.subarray(0, out.length - pad);
}
var cachedPassphrase;
function rekordboxPassphrase() {
  if (cachedPassphrase) return cachedPassphrase;
  const data = base85Decode(KEY_BLOB);
  for (let i = 0; i < data.length; i++) data[i] ^= KEY_BLOB_XOR[i % KEY_BLOB_XOR.length];
  cachedPassphrase = inflateSync(data).toString("utf8");
  return cachedPassphrase;
}
var DecryptError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "DecryptError";
  }
};
var keyCache = /* @__PURE__ */ new Map();
function deriveKeys(passphrase, salt) {
  const cacheKey = passphrase + ":" + salt.toString("hex");
  const hit = keyCache.get(cacheKey);
  if (hit) return hit;
  const key = pbkdf2Sync(passphrase, salt, KDF_ITER, 32, "sha512");
  const hmacSalt = Buffer.from(salt.map((b) => b ^ HMAC_SALT_MASK));
  const hmacKey = pbkdf2Sync(key, hmacSalt, 2, 32, "sha512");
  const keys = { key, hmacKey };
  keyCache.set(cacheKey, keys);
  return keys;
}
function decryptPage(page, pgno, pageSize, keys, out, outOffset) {
  const off = pgno === 1 ? SALT_LEN : 0;
  const encEnd = pageSize - RESERVE;
  const iv = page.subarray(encEnd, encEnd + IV_LEN);
  const mac = page.subarray(encEnd + IV_LEN, encEnd + RESERVE);
  const h = createHmac("sha512", keys.hmacKey);
  h.update(page.subarray(off, encEnd + IV_LEN));
  const pn = Buffer.alloc(4);
  pn.writeUInt32LE(pgno);
  h.update(pn);
  if (!timingSafeEqual(h.digest(), mac)) return false;
  const d = createDecipheriv("aes-256-cbc", keys.key, iv);
  d.setAutoPadding(false);
  const plain = Buffer.concat([d.update(page.subarray(off, encEnd)), d.final()]);
  plain.copy(out, outOffset + off);
  if (pgno === 1) SQLITE_HEADER.copy(out, outOffset);
  return true;
}
function walChecksum(buf, start, end, bigEndian, s) {
  let s0 = s[0];
  let s1 = s[1];
  for (let i = start; i < end; i += 8) {
    const x0 = bigEndian ? buf.readUInt32BE(i) : buf.readUInt32LE(i);
    const x1 = bigEndian ? buf.readUInt32BE(i + 4) : buf.readUInt32LE(i + 4);
    s0 = s0 + x0 + s1 >>> 0;
    s1 = s1 + x1 + s0 >>> 0;
  }
  return [s0, s1];
}
function readWal(wal, pageSize, filePages) {
  if (wal.length < 32) return null;
  const magic = wal.readUInt32BE(0);
  if (magic !== 931071618 && magic !== 931071619) return null;
  const bigEndian = (magic & 1) === 1;
  const walPageSize = wal.readUInt32BE(8);
  if (walPageSize !== pageSize) return null;
  const salt1 = wal.readUInt32BE(16);
  const salt2 = wal.readUInt32BE(20);
  let ck = walChecksum(wal, 0, 24, bigEndian, [0, 0]);
  if (ck[0] !== wal.readUInt32BE(24) || ck[1] !== wal.readUInt32BE(28)) return null;
  const frameSize = 24 + pageSize;
  const pending = /* @__PURE__ */ new Map();
  const committed = /* @__PURE__ */ new Map();
  let nPages = 0;
  for (let off = 32; off + frameSize <= wal.length; off += frameSize) {
    if (wal.readUInt32BE(off + 8) !== salt1 || wal.readUInt32BE(off + 12) !== salt2) break;
    ck = walChecksum(wal, off, off + 8, bigEndian, ck);
    ck = walChecksum(wal, off + 24, off + frameSize, bigEndian, ck);
    if (ck[0] !== wal.readUInt32BE(off + 16) || ck[1] !== wal.readUInt32BE(off + 20)) break;
    const pgno = wal.readUInt32BE(off);
    if (pgno < 1) break;
    pending.set(pgno, { pgno, offset: off + 24 });
    const commit = wal.readUInt32BE(off + 4);
    if (commit > 0) {
      let maxPg = filePages;
      for (const k2 of committed.keys()) if (k2 > maxPg) maxPg = k2;
      for (const k2 of pending.keys()) if (k2 > maxPg) maxPg = k2;
      if (commit > maxPg) break;
      for (const [k2, v2] of pending) committed.set(k2, v2);
      pending.clear();
      nPages = commit;
    }
  }
  if (nPages === 0) return null;
  return { frames: committed, nPages };
}
function decryptDatabase(db, wal, passphrase = rekordboxPassphrase(), opts = {}) {
  const pageSize = DEFAULT_PAGE_SIZE;
  let salt;
  let filePages;
  let plain = null;
  if (opts.plainMain) {
    salt = opts.plainMain.salt;
    plain = opts.plainMain.buf;
    filePages = Math.floor(plain.length / pageSize);
  } else {
    if (db.length < DEFAULT_PAGE_SIZE) throw new DecryptError("Database file is too small to be a Rekordbox library.");
    if (db.subarray(0, 16).equals(SQLITE_HEADER)) {
      throw new DecryptError("This database is not encrypted; it does not look like a Rekordbox 6/7 library.");
    }
    salt = Buffer.from(db.subarray(0, SALT_LEN));
    filePages = Math.floor(db.length / pageSize);
  }
  const keys = deriveKeys(passphrase, salt);
  if (!plain && opts.keepPlainMain) {
    plain = Buffer.alloc(filePages * pageSize);
    for (let pgno = 1; pgno <= filePages; pgno++) {
      if (!decryptPage(db.subarray((pgno - 1) * pageSize, pgno * pageSize), pgno, pageSize, keys, plain, (pgno - 1) * pageSize)) {
        if (pgno === 1) {
          throw new DecryptError(
            "Could not unlock the Rekordbox library. This Rekordbox version may use a new key; please report it."
          );
        }
        throw new DecryptError(`Library page ${pgno} failed its integrity check (file may be mid-write).`);
      }
    }
  }
  const walInfo = wal && wal.length ? readWal(wal, pageSize, filePages) : null;
  const pageCount = walInfo ? walInfo.nPages : filePages;
  const out = Buffer.alloc(pageCount * pageSize);
  if (plain) plain.copy(out, 0, 0, Math.min(plain.length, out.length));
  let walPages = 0;
  for (let pgno = 1; pgno <= pageCount; pgno++) {
    const frame = walInfo?.frames.get(pgno);
    let page;
    if (frame && wal) {
      page = wal.subarray(frame.offset, frame.offset + pageSize);
      walPages++;
    } else if (plain) {
      continue;
    } else if (pgno <= filePages) {
      page = db.subarray((pgno - 1) * pageSize, pgno * pageSize);
    } else {
      continue;
    }
    if (!decryptPage(page, pgno, pageSize, keys, out, (pgno - 1) * pageSize)) {
      if (pgno === 1) {
        throw new DecryptError(
          "Could not unlock the Rekordbox library. This Rekordbox version may use a new key; please report it."
        );
      }
      throw new DecryptError(`Library page ${pgno} failed its integrity check (file may be mid-write).`);
    }
  }
  const fileFormat = [out[18], out[19]];
  out[18] = 1;
  out[19] = 1;
  out.writeUInt32BE(pageCount, 28);
  out.writeUInt32BE(out.readUInt32BE(24), 92);
  return {
    bytes: new Uint8Array(out.buffer, out.byteOffset, out.length),
    pageSize,
    pageCount,
    walPages,
    salt,
    fileFormat,
    ...opts.keepPlainMain && plain ? { plainMain: { buf: plain, salt } } : {}
  };
}

// ../../node_modules/@sqlite.org/sqlite-wasm/dist/node.mjs
async function sqlite3InitModule$1(moduleArg = {}) {
  var Module = moduleArg;
  {
    const { createRequire } = await import("node:module");
    var require2 = createRequire(import.meta.url);
  }
  var thisProgram = "./this.program";
  var _scriptName = import.meta.url;
  var scriptDirectory = "";
  function locateFile(path) {
    if (Module["locateFile"]) return Module["locateFile"](path, scriptDirectory);
    return scriptDirectory + path;
  }
  var readAsync, readBinary;
  var fs = require2("node:fs");
  if (_scriptName.startsWith("file:")) scriptDirectory = require2("node:path").dirname(require2("node:url").fileURLToPath(_scriptName)) + "/";
  readBinary = (filename) => {
    filename = isFileURI(filename) ? new URL(filename) : filename;
    return fs.readFileSync(filename);
  };
  readAsync = async (filename, binary = true) => {
    filename = isFileURI(filename) ? new URL(filename) : filename;
    return fs.readFileSync(filename, binary ? void 0 : "utf8");
  };
  if (process.argv.length > 1) thisProgram = process.argv[1].replace(/\\/g, "/");
  process.argv.slice(2);
  var out = console.log.bind(console);
  var err = console.error.bind(console);
  var wasmBinary;
  var ABORT = false;
  var isFileURI = (filename) => filename.startsWith("file://");
  function getMemoryBuffer() {
    return wasmMemory.buffer;
  }
  function updateMemoryViews() {
    if (HEAP8?.buffer?.resizable) return;
    var b = getMemoryBuffer();
    HEAP8 = new Int8Array(b);
    HEAP16 = new Int16Array(b);
    HEAPU8 = new Uint8Array(b);
    HEAP32 = new Int32Array(b);
    HEAPU32 = new Uint32Array(b);
    HEAPF32 = new Float32Array(b);
    HEAPF64 = new Float64Array(b);
    HEAP64 = new BigInt64Array(b);
  }
  function initMemory() {
    if (Module["wasmMemory"]) wasmMemory = Module["wasmMemory"];
    else {
      var INITIAL_MEMORY = Module["INITIAL_MEMORY"] || 8388608;
      wasmMemory = new WebAssembly.Memory({
        "initial": INITIAL_MEMORY / 65536,
        "maximum": 32768
      });
    }
    updateMemoryViews();
  }
  function preRun() {
    var preRun2 = Module["preRun"];
    if (preRun2) {
      if (typeof preRun2 === "function") preRun2 = [preRun2];
      onPreRuns.push(...preRun2);
    }
    callRuntimeCallbacks(onPreRuns);
  }
  function initRuntime() {
    if (!Module["noFSInit"] && !FS.initialized) FS.init();
    TTY.init();
    wasmExports["__wasm_call_ctors"]();
    FS.ignorePermissions = false;
  }
  function postRun() {
    var postRun2 = Module["postRun"];
    if (postRun2) {
      if (typeof postRun2 === "function") postRun2 = [postRun2];
      onPostRuns.push(...postRun2);
    }
    callRuntimeCallbacks(onPostRuns);
  }
  function abort(what) {
    Module["onAbort"]?.(what);
    what = `Aborted(${what})`;
    err(what);
    ABORT = true;
    what += ". Build with -sASSERTIONS for more info.";
    throw new WebAssembly.RuntimeError(what);
  }
  var wasmBinaryFile;
  function findWasmBinary() {
    if (Module["locateFile"]) return locateFile("sqlite3.wasm");
    return new URL("sqlite3.wasm", import.meta.url).href;
  }
  function getBinarySync(file) {
    if (readBinary) return readBinary(file);
    throw "both async and sync fetching of the wasm failed";
  }
  async function getWasmBinary(binaryFile) {
    if (!wasmBinary) try {
      var response = await readAsync(binaryFile);
      return new Uint8Array(response);
    } catch {
    }
    return getBinarySync(binaryFile);
  }
  async function instantiateArrayBuffer(binaryFile, imports) {
    try {
      var binary = await getWasmBinary(binaryFile);
      return await WebAssembly.instantiate(binary, imports);
    } catch (reason) {
      err(`failed to asynchronously prepare wasm: ${reason}`);
      abort(reason);
    }
  }
  async function instantiateAsync(binary, binaryFile, imports) {
    return instantiateArrayBuffer(binaryFile, imports);
  }
  function getWasmImports() {
    return {
      "env": wasmImports,
      "wasi_snapshot_preview1": wasmImports
    };
  }
  async function createWasm() {
    function receiveInstance(instance) {
      wasmExports = instance.exports;
      assignWasmExports(wasmExports);
      return wasmExports;
    }
    function receiveInstantiationResult(result) {
      return receiveInstance(result["instance"]);
    }
    var info = getWasmImports();
    var instantiateWasm = Module["instantiateWasm"];
    if (instantiateWasm) return new Promise((resolve) => {
      instantiateWasm(info, (inst) => resolve(receiveInstance(inst)));
    });
    wasmBinaryFile ??= findWasmBinary();
    return receiveInstantiationResult(await instantiateAsync(wasmBinary, wasmBinaryFile, info));
  }
  var HEAP8;
  var callRuntimeCallbacks = (callbacks) => {
    while (callbacks.length > 0) callbacks.shift()(Module);
  };
  var onPostRuns = [];
  var onPreRuns = [];
  var wasmMemory;
  var PATH = {
    isAbs: (path) => path.charAt(0) === "/",
    splitPath: (filename) => {
      return /^(\/?|)([\s\S]*?)((?:\.{1,2}|[^\/]+?|)(\.[^.\/]*|))(?:[\/]*)$/.exec(filename).slice(1);
    },
    normalizeArray: (parts, allowAboveRoot) => {
      var up = 0;
      for (var i = parts.length - 1; i >= 0; i--) {
        var last2 = parts[i];
        if (last2 === ".") parts.splice(i, 1);
        else if (last2 === "..") {
          parts.splice(i, 1);
          up++;
        } else if (up) {
          parts.splice(i, 1);
          up--;
        }
      }
      if (allowAboveRoot) for (; up; up--) parts.unshift("..");
      return parts;
    },
    normalize: (path) => {
      var isAbsolute = PATH.isAbs(path), trailingSlash = path.slice(-1) === "/";
      path = PATH.normalizeArray(path.split("/").filter((p) => !!p), !isAbsolute).join("/");
      if (!path && !isAbsolute) path = ".";
      if (path && trailingSlash) path += "/";
      return (isAbsolute ? "/" : "") + path;
    },
    dirname: (path) => {
      var result = PATH.splitPath(path), root = result[0], dir = result[1];
      if (!root && !dir) return ".";
      if (dir) dir = dir.slice(0, -1);
      return root + dir;
    },
    basename: (path) => path && path.match(/([^\/]+|\/)\/*$/)[1],
    join: (...paths) => PATH.normalize(paths.join("/")),
    join2: (l, r) => PATH.normalize(l + "/" + r)
  };
  var initRandomFill = () => {
    var nodeCrypto = require2("node:crypto");
    return (view) => (nodeCrypto.randomFillSync(view), 0);
  };
  var randomFill = (view) => (randomFill = initRandomFill())(view);
  var PATH_FS = {
    resolve: (...args) => {
      var resolvedPath = "", resolvedAbsolute = false;
      for (var i = args.length - 1; i >= -1 && !resolvedAbsolute; i--) {
        var path = i >= 0 ? args[i] : FS.cwd();
        if (typeof path !== "string") throw new TypeError("Arguments to path.resolve must be strings");
        else if (!path) return "";
        resolvedPath = path + "/" + resolvedPath;
        resolvedAbsolute = PATH.isAbs(path);
      }
      resolvedPath = PATH.normalizeArray(resolvedPath.split("/").filter((p) => !!p), !resolvedAbsolute).join("/");
      return (resolvedAbsolute ? "/" : "") + resolvedPath || ".";
    },
    relative: (from, to) => {
      from = PATH_FS.resolve(from).slice(1);
      to = PATH_FS.resolve(to).slice(1);
      function trim(arr) {
        var start = 0;
        for (; start < arr.length; start++) if (arr[start] !== "") break;
        var end = arr.length - 1;
        for (; end >= 0; end--) if (arr[end] !== "") break;
        if (start > end) return [];
        return arr.slice(start, end - start + 1);
      }
      var fromParts = trim(from.split("/"));
      var toParts = trim(to.split("/"));
      var length = Math.min(fromParts.length, toParts.length);
      var samePartsLength = length;
      for (var i = 0; i < length; i++) if (fromParts[i] !== toParts[i]) {
        samePartsLength = i;
        break;
      }
      var outputParts = [];
      for (var i = samePartsLength; i < fromParts.length; i++) outputParts.push("..");
      outputParts = outputParts.concat(toParts.slice(samePartsLength));
      return outputParts.join("/");
    }
  };
  var UTF8Decoder = new TextDecoder();
  var findStringEnd = (heapOrArray, idx, maxBytesToRead, ignoreNul) => {
    var maxIdx = idx + maxBytesToRead;
    if (ignoreNul) return maxIdx;
    while (heapOrArray[idx] && !(idx >= maxIdx)) ++idx;
    return idx;
  };
  var UTF8ArrayToString = (heapOrArray, idx = 0, maxBytesToRead, ignoreNul) => {
    var endPtr = findStringEnd(heapOrArray, idx, maxBytesToRead, ignoreNul);
    return UTF8Decoder.decode(heapOrArray.buffer ? heapOrArray.subarray(idx, endPtr) : new Uint8Array(heapOrArray.slice(idx, endPtr)));
  };
  var FS_stdin_getChar_buffer = [];
  var lengthBytesUTF8 = (str2) => {
    var len = 0;
    for (var i = 0; i < str2.length; ++i) {
      var c = str2.charCodeAt(i);
      if (c <= 127) len++;
      else if (c <= 2047) len += 2;
      else if (c >= 55296 && c <= 57343) {
        len += 4;
        ++i;
      } else len += 3;
    }
    return len;
  };
  var stringToUTF8Array = (str2, heap, outIdx, maxBytesToWrite) => {
    if (!(maxBytesToWrite > 0)) return 0;
    var startIdx = outIdx;
    var endIdx = outIdx + maxBytesToWrite - 1;
    for (var i = 0; i < str2.length; ++i) {
      var u = str2.codePointAt(i);
      if (u <= 127) {
        if (outIdx >= endIdx) break;
        heap[outIdx++] = u;
      } else if (u <= 2047) {
        if (outIdx + 1 >= endIdx) break;
        heap[outIdx++] = 192 | u >> 6;
        heap[outIdx++] = 128 | u & 63;
      } else if (u <= 65535) {
        if (outIdx + 2 >= endIdx) break;
        heap[outIdx++] = 224 | u >> 12;
        heap[outIdx++] = 128 | u >> 6 & 63;
        heap[outIdx++] = 128 | u & 63;
      } else {
        if (outIdx + 3 >= endIdx) break;
        heap[outIdx++] = 240 | u >> 18;
        heap[outIdx++] = 128 | u >> 12 & 63;
        heap[outIdx++] = 128 | u >> 6 & 63;
        heap[outIdx++] = 128 | u & 63;
        i++;
      }
    }
    heap[outIdx] = 0;
    return outIdx - startIdx;
  };
  var intArrayFromString = (stringy, dontAddNull, length) => {
    var len = length > 0 ? length : lengthBytesUTF8(stringy) + 1;
    var u8array = new Array(len);
    var numBytesWritten = stringToUTF8Array(stringy, u8array, 0, u8array.length);
    if (dontAddNull) u8array.length = numBytesWritten;
    return u8array;
  };
  var FS_stdin_getChar = () => {
    if (!FS_stdin_getChar_buffer.length) {
      var result = null;
      var BUFSIZE = 256;
      var buf = Buffer.alloc(BUFSIZE);
      var bytesRead = 0;
      try {
        bytesRead = fs.readSync(process.stdin.fd, buf, 0, BUFSIZE);
      } catch (e) {
        if (e.toString().includes("EOF")) bytesRead = 0;
        else throw e;
      }
      if (bytesRead > 0) result = buf.toString("utf-8", 0, bytesRead);
      if (!result) return null;
      FS_stdin_getChar_buffer = intArrayFromString(result, true);
    }
    return FS_stdin_getChar_buffer.shift();
  };
  var TTY = {
    ttys: [],
    init() {
    },
    shutdown() {
    },
    register(dev, ops) {
      TTY.ttys[dev] = {
        input: [],
        output: [],
        ops
      };
      FS.registerDevice(dev, TTY.stream_ops);
    },
    stream_ops: {
      open(stream) {
        var tty = TTY.ttys[stream.node.rdev];
        if (!tty) throw new FS.ErrnoError(43);
        stream.tty = tty;
        stream.seekable = false;
      },
      close(stream) {
        stream.tty.ops.fsync(stream.tty);
      },
      fsync(stream) {
        stream.tty.ops.fsync(stream.tty);
      },
      read(stream, buffer, offset, length, pos) {
        if (!stream.tty || !stream.tty.ops.get_char) throw new FS.ErrnoError(60);
        var bytesRead = 0;
        for (var i = 0; i < length; i++) {
          var result;
          try {
            result = stream.tty.ops.get_char(stream.tty);
          } catch (e) {
            throw new FS.ErrnoError(29);
          }
          if (result === void 0 && !bytesRead) throw new FS.ErrnoError(6);
          if (result === null || result === void 0) break;
          bytesRead++;
          buffer[offset + i] = result;
          if (result === 10) break;
        }
        if (bytesRead) stream.node.atime = Date.now();
        return bytesRead;
      },
      write(stream, buffer, offset, length, pos) {
        if (!stream.tty || !stream.tty.ops.put_char) throw new FS.ErrnoError(60);
        try {
          for (var i = 0; i < length; i++) stream.tty.ops.put_char(stream.tty, buffer[offset + i]);
        } catch (e) {
          throw new FS.ErrnoError(29);
        }
        if (length) stream.node.mtime = stream.node.ctime = Date.now();
        return i;
      }
    },
    default_tty_ops: {
      get_char(tty) {
        return FS_stdin_getChar();
      },
      put_char(tty, val) {
        if (val === null || val === 10) {
          out(UTF8ArrayToString(tty.output));
          tty.output = [];
        } else if (val != 0) tty.output.push(val);
      },
      fsync(tty) {
        if (tty.output?.length > 0) {
          out(UTF8ArrayToString(tty.output));
          tty.output = [];
        }
      },
      ioctl_tcgets(tty) {
        return {
          c_iflag: 25856,
          c_oflag: 5,
          c_cflag: 191,
          c_lflag: 35387,
          c_cc: [
            3,
            28,
            127,
            21,
            4,
            0,
            1,
            0,
            17,
            19,
            26,
            0,
            18,
            15,
            23,
            22,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0
          ]
        };
      },
      ioctl_tcsets(tty, optional_actions, data) {
        return 0;
      },
      ioctl_tiocgwinsz(tty) {
        return [24, 80];
      }
    },
    default_tty1_ops: {
      put_char(tty, val) {
        if (val === null || val === 10) {
          err(UTF8ArrayToString(tty.output));
          tty.output = [];
        } else if (val != 0) tty.output.push(val);
      },
      fsync(tty) {
        if (tty.output?.length > 0) {
          err(UTF8ArrayToString(tty.output));
          tty.output = [];
        }
      }
    }
  };
  var HEAPU8;
  var zeroMemory = (ptr, size) => HEAPU8.fill(0, ptr, ptr + size);
  var alignMemory = (size, alignment) => {
    return Math.ceil(size / alignment) * alignment;
  };
  var mmapAlloc = (size) => {
    size = alignMemory(size, 65536);
    var ptr = _emscripten_builtin_memalign(65536, size);
    if (ptr) zeroMemory(ptr, size);
    return ptr;
  };
  var MEMFS = {
    ops_table: null,
    mount(mount) {
      return MEMFS.createNode(null, "/", 16895, 0);
    },
    createNode(parent, name, mode, dev = void 0) {
      if (FS.isBlkdev(mode) || FS.isFIFO(mode)) throw new FS.ErrnoError(63);
      MEMFS.ops_table ||= {
        dir: {
          node: {
            getattr: MEMFS.node_ops.getattr,
            setattr: MEMFS.node_ops.setattr,
            lookup: MEMFS.node_ops.lookup,
            mknod: MEMFS.node_ops.mknod,
            rename: MEMFS.node_ops.rename,
            unlink: MEMFS.node_ops.unlink,
            rmdir: MEMFS.node_ops.rmdir,
            readdir: MEMFS.node_ops.readdir,
            symlink: MEMFS.node_ops.symlink
          },
          stream: { llseek: MEMFS.stream_ops.llseek }
        },
        file: {
          node: {
            getattr: MEMFS.node_ops.getattr,
            setattr: MEMFS.node_ops.setattr
          },
          stream: {
            llseek: MEMFS.stream_ops.llseek,
            read: MEMFS.stream_ops.read,
            write: MEMFS.stream_ops.write,
            mmap: MEMFS.stream_ops.mmap,
            msync: MEMFS.stream_ops.msync
          }
        },
        link: {
          node: {
            getattr: MEMFS.node_ops.getattr,
            setattr: MEMFS.node_ops.setattr,
            readlink: MEMFS.node_ops.readlink
          },
          stream: {}
        },
        chrdev: {
          node: {
            getattr: MEMFS.node_ops.getattr,
            setattr: MEMFS.node_ops.setattr
          },
          stream: FS.chrdev_stream_ops
        }
      };
      var node = FS.createNode(parent, name, mode, dev);
      if (FS.isDir(node.mode)) {
        node.node_ops = MEMFS.ops_table.dir.node;
        node.stream_ops = MEMFS.ops_table.dir.stream;
        node.contents = {};
      } else if (FS.isFile(node.mode)) {
        node.node_ops = MEMFS.ops_table.file.node;
        node.stream_ops = MEMFS.ops_table.file.stream;
        node.usedBytes = 0;
        node.contents = MEMFS.emptyFileContents ??= /* @__PURE__ */ new Uint8Array(0);
      } else if (FS.isLink(node.mode)) {
        node.node_ops = MEMFS.ops_table.link.node;
        node.stream_ops = MEMFS.ops_table.link.stream;
      } else if (FS.isChrdev(node.mode)) {
        node.node_ops = MEMFS.ops_table.chrdev.node;
        node.stream_ops = MEMFS.ops_table.chrdev.stream;
      }
      node.atime = node.mtime = node.ctime = Date.now();
      if (parent) {
        parent.contents[name] = node;
        parent.atime = parent.mtime = parent.ctime = node.atime;
      }
      return node;
    },
    getFileDataAsTypedArray(node) {
      return node.contents.subarray(0, node.usedBytes);
    },
    expandFileStorage(node, newCapacity) {
      var prevCapacity = node.contents.length;
      if (prevCapacity >= newCapacity) return;
      newCapacity = Math.max(newCapacity, prevCapacity * (prevCapacity < 1048576 ? 2 : 1.125) >>> 0);
      if (prevCapacity) newCapacity = Math.max(newCapacity, 256);
      var oldContents = MEMFS.getFileDataAsTypedArray(node);
      node.contents = new Uint8Array(newCapacity);
      node.contents.set(oldContents);
    },
    resizeFileStorage(node, newSize) {
      if (node.usedBytes == newSize) return;
      var oldContents = node.contents;
      node.contents = new Uint8Array(newSize);
      node.contents.set(oldContents.subarray(0, Math.min(newSize, node.usedBytes)));
      node.usedBytes = newSize;
    },
    node_ops: {
      getattr(node) {
        var attr = {};
        attr.dev = FS.isChrdev(node.mode) ? node.id : 1;
        attr.ino = node.id;
        attr.mode = node.mode;
        attr.nlink = 1;
        attr.uid = 0;
        attr.gid = 0;
        attr.rdev = node.rdev;
        if (FS.isDir(node.mode)) attr.size = 4096;
        else if (FS.isFile(node.mode)) attr.size = node.usedBytes;
        else if (FS.isLink(node.mode)) attr.size = node.link.length;
        else attr.size = 0;
        attr.atime = new Date(node.atime);
        attr.mtime = new Date(node.mtime);
        attr.ctime = new Date(node.ctime);
        attr.blksize = 4096;
        attr.blocks = Math.ceil(attr.size / attr.blksize);
        return attr;
      },
      setattr(node, attr) {
        for (const key of [
          "mode",
          "atime",
          "mtime",
          "ctime"
        ]) if (attr[key] != null) node[key] = attr[key];
        if (attr.size !== void 0) MEMFS.resizeFileStorage(node, attr.size);
      },
      lookup(parent, name) {
        if (!MEMFS.doesNotExistError) {
          MEMFS.doesNotExistError = new FS.ErrnoError(44);
          MEMFS.doesNotExistError.stack = "<generic error, no stack>";
        }
        throw MEMFS.doesNotExistError;
      },
      mknod(parent, name, mode, dev = void 0) {
        return MEMFS.createNode(parent, name, mode, dev);
      },
      rename(old_node, new_dir, new_name) {
        var new_node;
        try {
          new_node = FS.lookupNode(new_dir, new_name);
        } catch (e) {
        }
        if (new_node && FS.isDir(old_node.mode)) for (var i in new_node.contents) throw new FS.ErrnoError(55);
        delete old_node.parent.contents[old_node.name];
        new_dir.contents[new_name] = old_node;
        old_node.name = new_name;
        new_dir.ctime = new_dir.mtime = old_node.parent.ctime = old_node.parent.mtime = Date.now();
      },
      unlink(parent, name) {
        delete parent.contents[name];
        parent.ctime = parent.mtime = Date.now();
      },
      rmdir(parent, name) {
        for (var i in FS.lookupNode(parent, name).contents) throw new FS.ErrnoError(55);
        delete parent.contents[name];
        parent.ctime = parent.mtime = Date.now();
      },
      readdir(node) {
        return [
          ".",
          "..",
          ...Object.keys(node.contents)
        ];
      },
      symlink(parent, newname, oldpath) {
        var node = MEMFS.createNode(parent, newname, 41471, 0);
        node.link = oldpath;
        return node;
      },
      readlink(node) {
        if (!FS.isLink(node.mode)) throw new FS.ErrnoError(28);
        return node.link;
      }
    },
    stream_ops: {
      read(stream, buffer, offset, length, position) {
        var contents = stream.node.contents;
        if (position >= stream.node.usedBytes) return 0;
        var size = Math.min(stream.node.usedBytes - position, length);
        buffer.set(contents.subarray(position, position + size), offset);
        return size;
      },
      write(stream, buffer, offset, length, position, canOwn) {
        if (buffer.buffer === HEAP8.buffer) canOwn = false;
        if (!length) return 0;
        var node = stream.node;
        node.mtime = node.ctime = Date.now();
        if (canOwn) {
          node.contents = buffer.subarray(offset, offset + length);
          node.usedBytes = length;
        } else if (!node.usedBytes && !position) {
          node.contents = buffer.slice(offset, offset + length);
          node.usedBytes = length;
        } else {
          MEMFS.expandFileStorage(node, position + length);
          node.contents.set(buffer.subarray(offset, offset + length), position);
          node.usedBytes = Math.max(node.usedBytes, position + length);
        }
        return length;
      },
      llseek(stream, offset, whence) {
        var position = offset;
        if (whence === 1) position += stream.position;
        else if (whence === 2) {
          if (FS.isFile(stream.node.mode)) position += stream.node.usedBytes;
        }
        if (position < 0) throw new FS.ErrnoError(28);
        return position;
      },
      mmap(stream, length, position, prot, flags) {
        if (!FS.isFile(stream.node.mode)) throw new FS.ErrnoError(43);
        var ptr;
        var allocated;
        var contents = stream.node.contents;
        if (!(flags & 2) && contents.buffer === HEAP8.buffer) {
          allocated = false;
          ptr = contents.byteOffset;
        } else {
          allocated = true;
          ptr = mmapAlloc(length);
          if (!ptr) throw new FS.ErrnoError(48);
          if (contents) {
            if (position > 0 || position + length < contents.length) {
              if (contents.subarray) contents = contents.subarray(position, position + length);
              else contents = Array.prototype.slice.call(contents, position, position + length);
            }
            HEAP8.set(contents, ptr);
          }
        }
        return {
          ptr,
          allocated
        };
      },
      msync(stream, buffer, offset, length, mmapFlags) {
        MEMFS.stream_ops.write(stream, buffer, 0, length, offset, false);
        return 0;
      }
    }
  };
  var FS_modeStringToFlags = (str2) => {
    if (typeof str2 !== "string") return str2;
    var flags = {
      "r": 0,
      "r+": 2,
      "w": 577,
      "w+": 578,
      "a": 1089,
      "a+": 1090
    }[str2];
    if (typeof flags === "undefined") throw new Error(`Unknown file open mode: ${str2}`);
    return flags;
  };
  var FS_fileDataToTypedArray = (data) => {
    if (typeof data === "string") data = intArrayFromString(data, true);
    if (!data.subarray) data = new Uint8Array(data);
    return data;
  };
  var FS_getMode = (canRead, canWrite) => {
    var mode = 0;
    if (canRead) mode |= 365;
    if (canWrite) mode |= 146;
    return mode;
  };
  var asyncLoad = async (url) => {
    var arrayBuffer = await readAsync(url);
    return new Uint8Array(arrayBuffer);
  };
  var FS_createDataFile = (...args) => FS.createDataFile(...args);
  var getUniqueRunDependency = (id) => {
    return id;
  };
  var dependenciesPromise = null;
  var resolveRunDependencies = async () => dependenciesPromise;
  var runDependencies = 0;
  var dependenciesPromiseResolve = null;
  var removeRunDependency = (id) => {
    runDependencies--;
    Module["monitorRunDependencies"]?.(runDependencies);
    if (!runDependencies) dependenciesPromiseResolve();
  };
  var addRunDependency = (id) => {
    if (!runDependencies) dependenciesPromise = new Promise((resolve) => dependenciesPromiseResolve = resolve);
    runDependencies++;
    Module["monitorRunDependencies"]?.(runDependencies);
  };
  var preloadPlugins = [];
  var FS_handledByPreloadPlugin = async (byteArray, fullname) => {
    if (typeof Browser !== "undefined") Browser.init();
    for (var plugin of preloadPlugins) if (plugin["canHandle"](fullname)) return plugin["handle"](byteArray, fullname);
    return byteArray;
  };
  var FS_preloadFile = async (parent, name, url, canRead, canWrite, dontCreateFile, canOwn, preFinish) => {
    var fullname = name ? PATH_FS.resolve(PATH.join2(parent, name)) : parent;
    var dep = getUniqueRunDependency(`cp ${fullname}`);
    addRunDependency(dep);
    try {
      var byteArray = url;
      if (typeof url === "string") byteArray = await asyncLoad(url);
      byteArray = await FS_handledByPreloadPlugin(byteArray, fullname);
      preFinish?.();
      if (!dontCreateFile) FS_createDataFile(parent, name, byteArray, canRead, canWrite, canOwn);
    } finally {
      removeRunDependency(dep);
    }
  };
  var FS_createPreloadedFile = (parent, name, url, canRead, canWrite, onload, onerror, dontCreateFile, canOwn, preFinish) => {
    FS_preloadFile(parent, name, url, canRead, canWrite, dontCreateFile, canOwn, preFinish).then(onload).catch(onerror);
  };
  var FS = {
    root: null,
    mounts: [],
    devices: {},
    streams: [],
    nextInode: 1,
    nameTable: [],
    currentPath: "/",
    initialized: false,
    ignorePermissions: true,
    syncFSRequests: 0,
    ErrnoError: class {
      name = "ErrnoError";
      constructor(errno) {
        this.errno = errno;
      }
    },
    FSStream: class {
      shared = {};
      get object() {
        return this.node;
      }
      set object(val) {
        this.node = val;
      }
      get isRead() {
        return (this.flags & 2097155) !== 1;
      }
      get isWrite() {
        return (this.flags & 2097155) !== 0;
      }
      get isAppend() {
        return this.flags & 1024;
      }
      get flags() {
        return this.shared.flags;
      }
      set flags(val) {
        this.shared.flags = val;
      }
      get position() {
        return this.shared.position;
      }
      set position(val) {
        this.shared.position = val;
      }
    },
    FSNode: class {
      node_ops = {};
      stream_ops = {};
      readMode = 365;
      writeMode = 146;
      mounted = null;
      constructor(parent, name, mode, rdev) {
        if (!parent) parent = this;
        this.parent = parent;
        this.mount = parent.mount;
        this.id = FS.nextInode++;
        this.name = name;
        this.mode = mode;
        this.rdev = rdev;
        this.atime = this.mtime = this.ctime = Date.now();
      }
      get read() {
        return (this.mode & this.readMode) === this.readMode;
      }
      set read(val) {
        val ? this.mode |= this.readMode : this.mode &= ~this.readMode;
      }
      get write() {
        return (this.mode & this.writeMode) === this.writeMode;
      }
      set write(val) {
        val ? this.mode |= this.writeMode : this.mode &= ~this.writeMode;
      }
      get isFolder() {
        return FS.isDir(this.mode);
      }
      get isDevice() {
        return FS.isChrdev(this.mode);
      }
      addListener(cb, exclusive = false) {
        var entry = {
          cb,
          exclusive
        };
        var listeners = this.listeners ??= /* @__PURE__ */ new Set();
        listeners.add(entry);
        return {
          listeners,
          entry
        };
      }
      notifyListeners(flags) {
        if (!this.listeners) return;
        var excl;
        for (var entry of this.listeners) if (entry.exclusive) (excl ||= []).push(entry);
        else entry.cb(flags);
        if (excl) {
          var i = (this.exclTurn || 0) % excl.length;
          this.exclTurn = i + 1;
          excl[i].cb(flags);
        }
      }
    },
    lookupPath(path, opts = {}) {
      if (!path) throw new FS.ErrnoError(44);
      opts.follow_mount ??= true;
      if (!PATH.isAbs(path)) path = FS.cwd() + "/" + path;
      linkloop: for (var nlinks = 0; nlinks < 40; nlinks++) {
        var parts = path.split("/").filter((p) => !!p);
        var current = FS.root;
        var current_path = "/";
        for (var i = 0; i < parts.length; i++) {
          var islast = i === parts.length - 1;
          if (islast && opts.parent) break;
          if (parts[i] === ".") continue;
          if (parts[i] === "..") {
            current_path = PATH.dirname(current_path);
            if (FS.isRoot(current)) {
              path = current_path + "/" + parts.slice(i + 1).join("/");
              nlinks--;
              continue linkloop;
            } else current = current.parent;
            continue;
          }
          current_path = PATH.join2(current_path, parts[i]);
          try {
            current = FS.lookupNode(current, parts[i]);
          } catch (e) {
            if (e?.errno === 44 && islast && opts.noent_okay) return { path: current_path };
            throw e;
          }
          if (FS.isMountpoint(current) && (!islast || opts.follow_mount)) current = current.mounted.root;
          if (FS.isLink(current.mode) && (!islast || opts.follow)) {
            if (!current.node_ops.readlink) throw new FS.ErrnoError(52);
            var link = current.node_ops.readlink(current);
            if (!PATH.isAbs(link)) link = PATH.dirname(current_path) + "/" + link;
            path = link + "/" + parts.slice(i + 1).join("/");
            continue linkloop;
          }
        }
        return {
          path: current_path,
          node: current
        };
      }
      throw new FS.ErrnoError(32);
    },
    getPath(node) {
      var path;
      while (true) {
        if (FS.isRoot(node)) {
          var mount = node.mount.mountpoint;
          if (!path) return mount;
          return mount[mount.length - 1] !== "/" ? `${mount}/${path}` : mount + path;
        }
        path = path ? `${node.name}/${path}` : node.name;
        node = node.parent;
      }
    },
    hashName(parentid, name) {
      var hash = 0;
      for (var i = 0; i < name.length; i++) hash = (hash << 5) - hash + name.charCodeAt(i) | 0;
      return (parentid + hash >>> 0) % FS.nameTable.length;
    },
    hashAddNode(node) {
      var hash = FS.hashName(node.parent.id, node.name);
      node.name_next = FS.nameTable[hash];
      FS.nameTable[hash] = node;
    },
    hashRemoveNode(node) {
      var hash = FS.hashName(node.parent.id, node.name);
      if (FS.nameTable[hash] === node) FS.nameTable[hash] = node.name_next;
      else {
        var current = FS.nameTable[hash];
        while (current) {
          if (current.name_next === node) {
            current.name_next = node.name_next;
            break;
          }
          current = current.name_next;
        }
      }
    },
    lookupNode(parent, name) {
      var errCode = FS.mayLookup(parent);
      if (errCode) throw new FS.ErrnoError(errCode);
      var hash = FS.hashName(parent.id, name);
      for (var node = FS.nameTable[hash]; node; node = node.name_next) {
        var nodeName = node.name;
        if (node.parent.id === parent.id && nodeName === name) return node;
      }
      return FS.lookup(parent, name);
    },
    createNode(parent, name, mode, rdev = void 0) {
      var node = new FS.FSNode(parent, name, mode, rdev);
      FS.hashAddNode(node);
      return node;
    },
    destroyNode(node) {
      FS.hashRemoveNode(node);
    },
    isRoot(node) {
      return node === node.parent;
    },
    isMountpoint(node) {
      return !!node.mounted;
    },
    isFile(mode) {
      return (mode & 61440) === 32768;
    },
    isDir(mode) {
      return (mode & 61440) === 16384;
    },
    isLink(mode) {
      return (mode & 61440) === 40960;
    },
    isChrdev(mode) {
      return (mode & 61440) === 8192;
    },
    isBlkdev(mode) {
      return (mode & 61440) === 24576;
    },
    isFIFO(mode) {
      return (mode & 61440) === 4096;
    },
    isSocket(mode) {
      return (mode & 49152) === 49152;
    },
    flagsToPermissionString(flag) {
      var perms = [
        "r",
        "w",
        "rw"
      ][flag & 3];
      if (flag & 512) perms += "w";
      return perms;
    },
    nodePermissions(node, perms) {
      if (FS.ignorePermissions) return 0;
      if (perms.includes("r") && !(node.mode & 292)) return 2;
      if (perms.includes("w") && !(node.mode & 146)) return 2;
      if (perms.includes("x") && !(node.mode & 73)) return 2;
      return 0;
    },
    mayLookup(dir) {
      if (!FS.isDir(dir.mode)) return 54;
      var errCode = FS.nodePermissions(dir, "x");
      if (errCode) return errCode;
      if (!dir.node_ops.lookup) return 2;
      return 0;
    },
    mayCreate(dir, name) {
      if (!FS.isDir(dir.mode)) return 54;
      try {
        FS.lookupNode(dir, name);
        return 20;
      } catch (e) {
      }
      return FS.nodePermissions(dir, "wx");
    },
    mayDelete(dir, name, isdir) {
      var node;
      try {
        node = FS.lookupNode(dir, name);
      } catch (e) {
        return e.errno;
      }
      var errCode = FS.nodePermissions(dir, "wx");
      if (errCode) return errCode;
      if (isdir) {
        if (!FS.isDir(node.mode)) return 54;
        if (FS.isRoot(node) || FS.getPath(node) === FS.cwd()) return 10;
      } else if (FS.isDir(node.mode)) return 31;
      return 0;
    },
    mayOpen(node, flags) {
      if (!node) return 44;
      if (FS.isLink(node.mode)) return 32;
      var mode = FS.flagsToPermissionString(flags);
      if (FS.isDir(node.mode)) {
        if (mode !== "r" || flags & 576) return 31;
      }
      return FS.nodePermissions(node, mode);
    },
    checkOpExists(op, err2) {
      if (!op) throw new FS.ErrnoError(err2);
      return op;
    },
    MAX_OPEN_FDS: 4096,
    nextfd() {
      for (var fd = 0; fd <= FS.MAX_OPEN_FDS; fd++) if (!FS.streams[fd]) return fd;
      throw new FS.ErrnoError(33);
    },
    getStreamChecked(fd) {
      var stream = FS.getStream(fd);
      if (!stream) throw new FS.ErrnoError(8);
      return stream;
    },
    getStream: (fd) => FS.streams[fd],
    createStream(stream, fd = -1) {
      stream = Object.assign(new FS.FSStream(), stream);
      if (fd == -1) fd = FS.nextfd();
      stream.fd = fd;
      FS.streams[fd] = stream;
      return stream;
    },
    closeStream(fd) {
      FS.streams[fd] = null;
    },
    dupStream(origStream, fd = -1) {
      var stream = FS.createStream(origStream, fd);
      stream.stream_ops?.dup?.(stream);
      return stream;
    },
    doSetAttr(stream, node, attr) {
      var setattr = stream?.stream_ops.setattr;
      var arg = setattr ? stream : node;
      setattr ??= node.node_ops.setattr;
      FS.checkOpExists(setattr, 63);
      try {
        setattr(arg, attr);
      } catch (e) {
        if (e instanceof RangeError) throw new FS.ErrnoError(22);
        throw e;
      }
    },
    chrdev_stream_ops: {
      open(stream) {
        stream.stream_ops = FS.getDevice(stream.node.rdev).stream_ops;
        stream.stream_ops.open?.(stream);
      },
      llseek() {
        throw new FS.ErrnoError(70);
      }
    },
    major: (dev) => dev >> 8,
    minor: (dev) => dev & 255,
    makedev: (ma, mi) => ma << 8 | mi,
    registerDevice(dev, ops) {
      FS.devices[dev] = { stream_ops: ops };
    },
    getDevice: (dev) => FS.devices[dev],
    getMounts(mount) {
      var mounts = [];
      var check = [mount];
      while (check.length) {
        var m = check.pop();
        mounts.push(m);
        check.push(...m.mounts);
      }
      return mounts;
    },
    syncfs(populate, callback) {
      if (typeof populate === "function") {
        callback = populate;
        populate = false;
      }
      FS.syncFSRequests++;
      if (FS.syncFSRequests > 1) err(`warning: ${FS.syncFSRequests} FS.syncfs operations in flight at once, probably just doing extra work`);
      var mounts = FS.getMounts(FS.root.mount);
      var completed = 0;
      function doCallback(errCode) {
        FS.syncFSRequests--;
        return callback(errCode);
      }
      function done(errCode) {
        if (errCode) {
          if (!done.errored) {
            done.errored = true;
            return doCallback(errCode);
          }
          return;
        }
        if (++completed >= mounts.length) doCallback(null);
      }
      for (var mount of mounts) if (mount.type.syncfs) mount.type.syncfs(mount, populate, done);
      else done(null);
    },
    mount(type, opts, mountpoint) {
      var root = mountpoint === "/";
      var pseudo = !mountpoint;
      var node;
      if (root && FS.root) throw new FS.ErrnoError(10);
      else if (!root && !pseudo) {
        var lookup = FS.lookupPath(mountpoint, { follow_mount: false });
        mountpoint = lookup.path;
        node = lookup.node;
        if (FS.isMountpoint(node)) throw new FS.ErrnoError(10);
        if (!FS.isDir(node.mode)) throw new FS.ErrnoError(54);
      }
      var mount = {
        type,
        opts,
        mountpoint,
        mounts: []
      };
      var mountRoot = type.mount(mount);
      mountRoot.mount = mount;
      mount.root = mountRoot;
      if (root) FS.root = mountRoot;
      else if (node) {
        node.mounted = mount;
        if (node.mount) node.mount.mounts.push(mount);
      }
      return mountRoot;
    },
    unmount(mountpoint) {
      var lookup = FS.lookupPath(mountpoint, { follow_mount: false });
      if (!FS.isMountpoint(lookup.node)) throw new FS.ErrnoError(28);
      var node = lookup.node;
      var mount = node.mounted;
      var mounts = FS.getMounts(mount);
      for (var [hash, current] of Object.entries(FS.nameTable)) while (current) {
        var next = current.name_next;
        if (mounts.includes(current.mount)) FS.destroyNode(current);
        current = next;
      }
      node.mounted = null;
      var idx = node.mount.mounts.indexOf(mount);
      node.mount.mounts.splice(idx, 1);
    },
    lookup(parent, name) {
      return parent.node_ops.lookup(parent, name);
    },
    mknod(path, mode, dev) {
      var parent = FS.lookupPath(path, { parent: true }).node;
      var name = PATH.basename(path);
      if (!name) throw new FS.ErrnoError(28);
      if (name === "." || name === "..") throw new FS.ErrnoError(20);
      var errCode = FS.mayCreate(parent, name);
      if (errCode) throw new FS.ErrnoError(errCode);
      if (!parent.node_ops.mknod) throw new FS.ErrnoError(63);
      return parent.node_ops.mknod(parent, name, mode, dev);
    },
    statfs(path) {
      return FS.statfsNode(FS.lookupPath(path, { follow: true }).node);
    },
    statfsStream(stream) {
      return FS.statfsNode(stream.node);
    },
    statfsNode(node) {
      var rtn = {
        bsize: 4096,
        frsize: 4096,
        blocks: 1e6,
        bfree: 5e5,
        bavail: 5e5,
        files: FS.nextInode,
        ffree: FS.nextInode - 1,
        fsid: 42,
        flags: 2,
        namelen: 255
      };
      if (node.node_ops.statfs) Object.assign(rtn, node.node_ops.statfs(node.mount.opts.root));
      return rtn;
    },
    create(path, mode = 438) {
      mode &= 4095;
      mode |= 32768;
      return FS.mknod(path, mode, 0);
    },
    mkdir(path, mode = 511) {
      mode &= 1023;
      mode |= 16384;
      return FS.mknod(path, mode, 0);
    },
    mkdirTree(path, mode = 511) {
      var dirs = path.split("/");
      var d = "";
      for (var dir of dirs) {
        if (!dir) continue;
        if (d || PATH.isAbs(path)) d += "/";
        d += dir;
        try {
          FS.mkdir(d, mode);
        } catch (e) {
          if (e.errno != 20) throw e;
        }
      }
    },
    mkdev(path, mode, dev = void 0) {
      if (typeof dev === "undefined") {
        dev = mode;
        mode = 438;
      }
      mode |= 8192;
      return FS.mknod(path, mode, dev);
    },
    symlink(oldpath, newpath) {
      if (!PATH_FS.resolve(oldpath)) throw new FS.ErrnoError(44);
      var parent = FS.lookupPath(newpath, { parent: true }).node;
      if (!parent) throw new FS.ErrnoError(44);
      var newname = PATH.basename(newpath);
      var errCode = FS.mayCreate(parent, newname);
      if (errCode) throw new FS.ErrnoError(errCode);
      if (!parent.node_ops.symlink) throw new FS.ErrnoError(63);
      return parent.node_ops.symlink(parent, newname, oldpath);
    },
    link(oldpath, newpath, flags) {
      var parent = FS.lookupPath(newpath, { parent: true }).node;
      if (!parent) throw new FS.ErrnoError(44);
      var newname = PATH.basename(newpath);
      var errCode = FS.mayCreate(parent, newname);
      if (errCode) throw new FS.ErrnoError(errCode);
      if (!parent.node_ops.link) throw new FS.ErrnoError(34);
      return parent.node_ops.link(parent, newname, oldpath, flags);
    },
    rename(old_path, new_path) {
      var old_dirname = PATH.dirname(old_path);
      var new_dirname = PATH.dirname(new_path);
      var old_name = PATH.basename(old_path);
      var new_name = PATH.basename(new_path);
      var lookup = FS.lookupPath(old_path, { parent: true }), old_dir = lookup.node, new_dir;
      lookup = FS.lookupPath(new_path, { parent: true });
      new_dir = lookup.node;
      if (!old_dir || !new_dir) throw new FS.ErrnoError(44);
      if (old_dir.mount !== new_dir.mount) throw new FS.ErrnoError(75);
      var old_node = FS.lookupNode(old_dir, old_name);
      var relative = PATH_FS.relative(old_path, new_dirname);
      if (relative.charAt(0) !== ".") throw new FS.ErrnoError(28);
      relative = PATH_FS.relative(new_path, old_dirname);
      if (relative.charAt(0) !== ".") throw new FS.ErrnoError(55);
      var new_node;
      try {
        new_node = FS.lookupNode(new_dir, new_name);
      } catch (e) {
      }
      if (old_node === new_node) return;
      var isdir = FS.isDir(old_node.mode);
      var errCode = FS.mayDelete(old_dir, old_name, isdir);
      if (errCode) throw new FS.ErrnoError(errCode);
      errCode = new_node ? FS.mayDelete(new_dir, new_name, isdir) : FS.mayCreate(new_dir, new_name);
      if (errCode) throw new FS.ErrnoError(errCode);
      if (!old_dir.node_ops.rename) throw new FS.ErrnoError(63);
      if (FS.isMountpoint(old_node) || new_node && FS.isMountpoint(new_node)) throw new FS.ErrnoError(10);
      if (new_dir !== old_dir) {
        errCode = FS.nodePermissions(old_dir, "w");
        if (errCode) throw new FS.ErrnoError(errCode);
      }
      FS.hashRemoveNode(old_node);
      try {
        old_dir.node_ops.rename(old_node, new_dir, new_name);
        if (new_node) FS.hashRemoveNode(new_node);
        old_node.parent = new_dir;
      } catch (e) {
        throw e;
      } finally {
        FS.hashAddNode(old_node);
      }
    },
    rmdir(path) {
      var parent = FS.lookupPath(path, { parent: true }).node;
      var name = PATH.basename(path);
      var node = FS.lookupNode(parent, name);
      var errCode = FS.mayDelete(parent, name, true);
      if (errCode) throw new FS.ErrnoError(errCode);
      if (!parent.node_ops.rmdir) throw new FS.ErrnoError(63);
      if (FS.isMountpoint(node)) throw new FS.ErrnoError(10);
      parent.node_ops.rmdir(parent, name);
      FS.destroyNode(node);
    },
    readdir(path) {
      var node = FS.lookupPath(path, { follow: true }).node;
      return FS.checkOpExists(node.node_ops.readdir, 54)(node);
    },
    unlink(path) {
      var parent = FS.lookupPath(path, { parent: true }).node;
      if (!parent) throw new FS.ErrnoError(44);
      var name = PATH.basename(path);
      var node = FS.lookupNode(parent, name);
      var errCode = FS.mayDelete(parent, name, false);
      if (errCode) throw new FS.ErrnoError(errCode);
      if (!parent.node_ops.unlink) throw new FS.ErrnoError(63);
      if (FS.isMountpoint(node)) throw new FS.ErrnoError(10);
      parent.node_ops.unlink(parent, name);
      FS.destroyNode(node);
    },
    readlink(path) {
      var link = FS.lookupPath(path).node;
      if (!link) throw new FS.ErrnoError(44);
      if (!link.node_ops.readlink) throw new FS.ErrnoError(28);
      return link.node_ops.readlink(link);
    },
    stat(path, dontFollow = false) {
      var node = FS.lookupPath(path, { follow: !dontFollow }).node;
      return FS.checkOpExists(node.node_ops.getattr, 63)(node);
    },
    fstat(fd) {
      var stream = FS.getStreamChecked(fd);
      var node = stream.node;
      var getattr = stream.stream_ops.getattr;
      var arg = getattr ? stream : node;
      getattr ??= node.node_ops.getattr;
      FS.checkOpExists(getattr, 63);
      return getattr(arg);
    },
    lstat(path) {
      return FS.stat(path, true);
    },
    doChmod(stream, node, mode, dontFollow = false) {
      FS.doSetAttr(stream, node, {
        mode: mode & 4095 | node.mode & -4096,
        ctime: Date.now(),
        dontFollow
      });
    },
    chmod(path, mode, dontFollow = false) {
      var node;
      if (typeof path === "string") node = FS.lookupPath(path, { follow: !dontFollow }).node;
      else node = path;
      FS.doChmod(null, node, mode, dontFollow);
    },
    lchmod(path, mode) {
      FS.chmod(path, mode, true);
    },
    fchmod(fd, mode) {
      var stream = FS.getStreamChecked(fd);
      FS.doChmod(stream, stream.node, mode, false);
    },
    doChown(stream, node, dontFollow = false) {
      FS.doSetAttr(stream, node, {
        timestamp: Date.now(),
        dontFollow
      });
    },
    chown(path, uid, gid, dontFollow = false) {
      var node;
      if (typeof path === "string") node = FS.lookupPath(path, { follow: !dontFollow }).node;
      else node = path;
      FS.doChown(null, node, dontFollow);
    },
    lchown(path, uid, gid) {
      FS.chown(path, uid, gid, true);
    },
    fchown(fd, uid, gid) {
      var stream = FS.getStreamChecked(fd);
      FS.doChown(stream, stream.node, false);
    },
    doTruncate(stream, node, len) {
      if (FS.isDir(node.mode)) throw new FS.ErrnoError(31);
      if (!FS.isFile(node.mode)) throw new FS.ErrnoError(28);
      var errCode = FS.nodePermissions(node, "w");
      if (errCode) throw new FS.ErrnoError(errCode);
      FS.doSetAttr(stream, node, {
        size: len,
        timestamp: Date.now()
      });
    },
    truncate(path, len) {
      if (len < 0) throw new FS.ErrnoError(28);
      var node;
      if (typeof path === "string") node = FS.lookupPath(path, { follow: true }).node;
      else node = path;
      FS.doTruncate(null, node, len);
    },
    ftruncate(fd, len) {
      var stream = FS.getStreamChecked(fd);
      if (len < 0 || (stream.flags & 2097155) === 0) throw new FS.ErrnoError(28);
      FS.doTruncate(stream, stream.node, len);
    },
    utime(path, atime, mtime, dontFollow = false) {
      var lookup = FS.lookupPath(path, { follow: !dontFollow });
      FS.doSetAttr(null, lookup.node, {
        atime,
        mtime,
        dontFollow
      });
    },
    open(path, flags, mode = 438) {
      if (path === "") throw new FS.ErrnoError(44);
      flags = FS_modeStringToFlags(flags);
      if (flags & 64) mode = mode & 4095 | 32768;
      else mode = 0;
      var node;
      var isDirPath;
      if (typeof path === "object") node = path;
      else {
        isDirPath = path.endsWith("/");
        var lookup = FS.lookupPath(path, {
          follow: !(flags & 131072),
          noent_okay: true
        });
        node = lookup.node;
        path = lookup.path;
      }
      var created = false;
      if (flags & 64) {
        if (node) {
          if (flags & 128) throw new FS.ErrnoError(20);
        } else if (isDirPath) throw new FS.ErrnoError(31);
        else {
          node = FS.mknod(path, mode | 511, 0);
          created = true;
        }
      }
      if (!node) throw new FS.ErrnoError(44);
      if (FS.isChrdev(node.mode)) flags &= -513;
      if (flags & 65536 && !FS.isDir(node.mode)) throw new FS.ErrnoError(54);
      if (!created) {
        var errCode = FS.mayOpen(node, flags);
        if (errCode) throw new FS.ErrnoError(errCode);
      }
      if (flags & 512 && !created) FS.truncate(node, 0);
      flags &= -131713;
      var stream = FS.createStream({
        node,
        path: FS.getPath(node),
        flags,
        seekable: true,
        position: 0,
        stream_ops: node.stream_ops,
        ungotten: [],
        error: false
      });
      if (stream.stream_ops.open) stream.stream_ops.open(stream);
      if (created) FS.chmod(node, mode & 511);
      return stream;
    },
    close(stream) {
      if (FS.isClosed(stream)) throw new FS.ErrnoError(8);
      if (stream.getdents) stream.getdents = null;
      stream.node?.notifyListeners(32);
      try {
        if (stream.stream_ops.close) stream.stream_ops.close(stream);
      } catch (e) {
        throw e;
      } finally {
        FS.closeStream(stream.fd);
      }
      stream.fd = null;
    },
    isClosed(stream) {
      return stream.fd === null;
    },
    llseek(stream, offset, whence) {
      if (FS.isClosed(stream)) throw new FS.ErrnoError(8);
      if (!stream.seekable || !stream.stream_ops.llseek) throw new FS.ErrnoError(70);
      if (whence != 0 && whence != 1 && whence != 2) throw new FS.ErrnoError(28);
      stream.position = stream.stream_ops.llseek(stream, offset, whence);
      stream.ungotten = [];
      return stream.position;
    },
    read(stream, buffer, offset, length, position = void 0) {
      if (length < 0 || position < 0) throw new FS.ErrnoError(28);
      if (FS.isClosed(stream)) throw new FS.ErrnoError(8);
      if ((stream.flags & 2097155) === 1) throw new FS.ErrnoError(8);
      if (FS.isDir(stream.node.mode)) throw new FS.ErrnoError(31);
      if (!stream.stream_ops.read) throw new FS.ErrnoError(28);
      var seeking = typeof position !== "undefined";
      if (!seeking) position = stream.position;
      else if (!stream.seekable) throw new FS.ErrnoError(70);
      var bytesRead = stream.stream_ops.read(stream, buffer, offset, length, position);
      if (!seeking) stream.position += bytesRead;
      return bytesRead;
    },
    write(stream, buffer, offset, length, position = void 0, canOwn = void 0) {
      if (length < 0 || position < 0) throw new FS.ErrnoError(28);
      if (FS.isClosed(stream)) throw new FS.ErrnoError(8);
      if ((stream.flags & 2097155) === 0) throw new FS.ErrnoError(8);
      if (FS.isDir(stream.node.mode)) throw new FS.ErrnoError(31);
      if (!stream.stream_ops.write) throw new FS.ErrnoError(28);
      if (stream.seekable && stream.flags & 1024) FS.llseek(stream, 0, 2);
      var seeking = typeof position !== "undefined";
      if (!seeking) position = stream.position;
      else if (!stream.seekable) throw new FS.ErrnoError(70);
      var bytesWritten = stream.stream_ops.write(stream, buffer, offset, length, position, canOwn);
      if (!seeking) stream.position += bytesWritten;
      return bytesWritten;
    },
    mmap(stream, length, position, prot, flags) {
      if (prot & 2 && !(flags & 2) && (stream.flags & 2097155) !== 2) throw new FS.ErrnoError(2);
      if ((stream.flags & 2097155) === 1) throw new FS.ErrnoError(2);
      if (!stream.stream_ops.mmap) throw new FS.ErrnoError(43);
      if (!length) throw new FS.ErrnoError(28);
      return stream.stream_ops.mmap(stream, length, position, prot, flags);
    },
    msync(stream, buffer, offset, length, mmapFlags) {
      if (!stream.stream_ops.msync) return 0;
      return stream.stream_ops.msync(stream, buffer, offset, length, mmapFlags);
    },
    ioctl(stream, cmd, arg) {
      if (!stream.stream_ops.ioctl) throw new FS.ErrnoError(59);
      return stream.stream_ops.ioctl(stream, cmd, arg);
    },
    readFile(path, opts = {}) {
      opts.flags ??= 0;
      opts.encoding ??= "binary";
      if (opts.encoding !== "utf8" && opts.encoding !== "binary") abort(`Invalid encoding type "${opts.encoding}"`);
      var stream = FS.open(path, opts.flags);
      var length = FS.stat(path).size;
      var buf = new Uint8Array(length);
      FS.read(stream, buf, 0, length, 0);
      if (opts.encoding === "utf8") buf = UTF8ArrayToString(buf);
      FS.close(stream);
      return buf;
    },
    writeFile(path, data, opts = {}) {
      opts.flags ??= 577;
      var stream = FS.open(path, opts.flags, opts.mode);
      data = FS_fileDataToTypedArray(data);
      FS.write(stream, data, 0, data.byteLength, void 0, opts.canOwn);
      FS.close(stream);
    },
    cwd: () => FS.currentPath,
    chdir(path) {
      var lookup = FS.lookupPath(path, { follow: true });
      if (lookup.node === null) throw new FS.ErrnoError(44);
      if (!FS.isDir(lookup.node.mode)) throw new FS.ErrnoError(54);
      var errCode = FS.nodePermissions(lookup.node, "x");
      if (errCode) throw new FS.ErrnoError(errCode);
      FS.currentPath = lookup.path;
    },
    createDefaultDirectories() {
      FS.mkdir("/tmp");
      FS.mkdir("/home");
      FS.mkdir("/home/web_user");
    },
    createDefaultDevices() {
      FS.mkdir("/dev");
      FS.registerDevice(FS.makedev(1, 3), {
        read: () => 0,
        write: (stream, buffer, offset, length, pos) => length,
        llseek: () => 0
      });
      FS.mkdev("/dev/null", FS.makedev(1, 3));
      TTY.register(FS.makedev(5, 0), TTY.default_tty_ops);
      TTY.register(FS.makedev(6, 0), TTY.default_tty1_ops);
      FS.mkdev("/dev/tty", FS.makedev(5, 0));
      FS.mkdev("/dev/tty1", FS.makedev(6, 0));
      var randomBuffer = /* @__PURE__ */ new Uint8Array(1024), randomLeft = 0;
      var randomByte = () => {
        if (!randomLeft) {
          randomFill(randomBuffer);
          randomLeft = randomBuffer.byteLength;
        }
        return randomBuffer[--randomLeft];
      };
      FS.createDevice("/dev", "random", randomByte);
      FS.createDevice("/dev", "urandom", randomByte);
      FS.mkdir("/dev/shm");
      FS.mkdir("/dev/shm/tmp");
    },
    createSpecialDirectories() {
      FS.mkdir("/proc");
      var proc_self = FS.mkdir("/proc/self");
      FS.mkdir("/proc/self/fd");
      FS.mount({ mount() {
        var node = FS.createNode(proc_self, "fd", 16895, 73);
        node.stream_ops = { llseek: MEMFS.stream_ops.llseek };
        node.node_ops = {
          lookup(parent, name) {
            var fd = +name;
            var stream = FS.getStreamChecked(fd);
            var ret = {
              parent: null,
              mount: { mountpoint: "fake" },
              node_ops: { readlink: () => stream.path },
              id: fd + 1
            };
            ret.parent = ret;
            return ret;
          },
          readdir() {
            return Array.from(FS.streams.entries()).filter(([k2, v2]) => v2).map(([k2, v2]) => k2.toString());
          }
        };
        return node;
      } }, {}, "/proc/self/fd");
    },
    createStandardStreams(input, output, error) {
      if (input) FS.createDevice("/dev", "stdin", input);
      else FS.symlink("/dev/tty", "/dev/stdin");
      if (output) FS.createDevice("/dev", "stdout", null, output);
      else FS.symlink("/dev/tty", "/dev/stdout");
      if (error) FS.createDevice("/dev", "stderr", null, error);
      else FS.symlink("/dev/tty1", "/dev/stderr");
      FS.open("/dev/stdin", 0);
      FS.open("/dev/stdout", 1);
      FS.open("/dev/stderr", 1);
    },
    staticInit() {
      FS.nameTable.length = 4096;
      FS.mount(MEMFS, {}, "/");
      FS.createDefaultDirectories();
      FS.createDefaultDevices();
      FS.createSpecialDirectories();
    },
    init(input = void 0, output = void 0, error = void 0) {
      FS.initialized = true;
      input ??= Module["stdin"];
      output ??= Module["stdout"];
      error ??= Module["stderr"];
      FS.createStandardStreams(input, output, error);
    },
    quit() {
      FS.initialized = false;
      for (var stream of FS.streams) if (stream) FS.close(stream);
    },
    analyzePath(path, dontResolveLastLink = false) {
      try {
        var lookup = FS.lookupPath(path, { follow: !dontResolveLastLink });
        path = lookup.path;
      } catch (e) {
      }
      var ret = {
        isRoot: false,
        exists: false,
        error: 0,
        name: null,
        path: null,
        object: null,
        parentExists: false,
        parentPath: null,
        parentObject: null
      };
      try {
        var lookup = FS.lookupPath(path, { parent: true });
        ret.parentExists = true;
        ret.parentPath = lookup.path;
        ret.parentObject = lookup.node;
        ret.name = PATH.basename(path);
        lookup = FS.lookupPath(path, { follow: !dontResolveLastLink });
        ret.exists = true;
        ret.path = lookup.path;
        ret.object = lookup.node;
        ret.name = lookup.node.name;
        ret.isRoot = lookup.path === "/";
      } catch (e) {
        ret.error = e.errno;
      }
      return ret;
    },
    createPath(parent, path, canRead = void 0, canWrite = void 0) {
      parent = typeof parent === "string" ? parent : FS.getPath(parent);
      var parts = path.split("/").reverse();
      while (parts.length) {
        var part = parts.pop();
        if (!part) continue;
        var current = PATH.join2(parent, part);
        try {
          FS.mkdir(current);
        } catch (e) {
          if (e.errno != 20) throw e;
        }
        parent = current;
      }
      return current;
    },
    createFile(parent, name, properties, canRead = void 0, canWrite = void 0) {
      var path = PATH.join2(typeof parent === "string" ? parent : FS.getPath(parent), name);
      var mode = FS_getMode(canRead, canWrite);
      return FS.create(path, mode);
    },
    createDataFile(parent, name, data = void 0, canRead = void 0, canWrite = void 0, canOwn = void 0) {
      var path = name;
      if (parent) {
        parent = typeof parent === "string" ? parent : FS.getPath(parent);
        path = name ? PATH.join2(parent, name) : parent;
      }
      var mode = FS_getMode(canRead, canWrite);
      var node = FS.create(path, mode);
      if (data) {
        data = FS_fileDataToTypedArray(data);
        FS.chmod(node, mode | 146);
        var stream = FS.open(node, 577);
        FS.write(stream, data, 0, data.length, 0, canOwn);
        FS.close(stream);
        FS.chmod(node, mode);
      }
    },
    createDevice(parent, name, input = void 0, output = void 0) {
      var path = PATH.join2(typeof parent === "string" ? parent : FS.getPath(parent), name);
      var mode = FS_getMode(!!input, !!output);
      FS.createDevice.major ??= 64;
      var dev = FS.makedev(FS.createDevice.major++, 0);
      FS.registerDevice(dev, {
        open(stream) {
          stream.seekable = false;
        },
        close(stream) {
          if (output?.buffer?.length) output(10);
        },
        read(stream, buffer, offset, length, pos) {
          var bytesRead = 0;
          for (var i = 0; i < length; i++) {
            var result;
            try {
              result = input();
            } catch (e) {
              throw new FS.ErrnoError(29);
            }
            if (result === void 0 && !bytesRead) throw new FS.ErrnoError(6);
            if (result === null || result === void 0) break;
            bytesRead++;
            buffer[offset + i] = result;
          }
          if (bytesRead) stream.node.atime = Date.now();
          return bytesRead;
        },
        write(stream, buffer, offset, length, pos) {
          for (var i = 0; i < length; i++) try {
            output(buffer[offset + i]);
          } catch (e) {
            throw new FS.ErrnoError(29);
          }
          if (length) stream.node.mtime = stream.node.ctime = Date.now();
          return i;
        }
      });
      return FS.mkdev(path, mode, dev);
    },
    forceLoadFile(obj) {
      if (obj.isDevice || obj.isFolder || obj.link || obj.contents) return true;
      if (globalThis.XMLHttpRequest) abort("Lazy loading should have been performed (contents set) in createLazyFile, but it was not. Lazy loading only works in web workers. Use --embed-file or --preload-file in emcc on the main thread.");
      else try {
        obj.contents = readBinary(obj.url);
      } catch (e) {
        throw new FS.ErrnoError(29);
      }
    },
    createLazyFile(parent, name, url, canRead = void 0, canWrite = void 0) {
      class LazyUint8Array {
        lengthKnown = false;
        chunks = [];
        get(idx) {
          if (idx > this.length - 1 || idx < 0) return;
          var chunkOffset = idx % this.chunkSize;
          var chunkNum = idx / this.chunkSize | 0;
          return this.getter(chunkNum)[chunkOffset];
        }
        setDataGetter(getter) {
          this.getter = getter;
        }
        cacheLength() {
          var xhr = new XMLHttpRequest();
          xhr.open("HEAD", url, false);
          xhr.send(null);
          if (!(xhr.status >= 200 && xhr.status < 300 || xhr.status === 304)) abort(`Couldn't load ${url}. Status: ${xhr.status}`);
          var datalength = Number(xhr.getResponseHeader("Content-length"));
          var header;
          var hasByteServing = (header = xhr.getResponseHeader("Accept-Ranges")) && header === "bytes";
          var usesGzip = (header = xhr.getResponseHeader("Content-Encoding")) && header === "gzip";
          var chunkSize = 1048576;
          if (!hasByteServing) chunkSize = datalength;
          var doXHR = (from, to) => {
            if (from > to) abort(`invalid range (${from}, ${to}) or no bytes requested!`);
            if (to > datalength - 1) abort(`only ${datalength} bytes available! programmer error!`);
            var xhr2 = new XMLHttpRequest();
            xhr2.open("GET", url, false);
            if (datalength !== chunkSize) xhr2.setRequestHeader("Range", `bytes=${from}-${to}`);
            xhr2.responseType = "arraybuffer";
            if (xhr2.overrideMimeType) xhr2.overrideMimeType("text/plain; charset=x-user-defined");
            xhr2.send(null);
            if (!(xhr2.status >= 200 && xhr2.status < 300 || xhr2.status === 304)) abort(`Couldn't load ${url}. Status: ${xhr2.status}`);
            if (xhr2.response !== void 0) return new Uint8Array(xhr2.response || []);
            return intArrayFromString(xhr2.responseText ?? "", true);
          };
          var lazyArray = this;
          lazyArray.setDataGetter((chunkNum) => {
            var start = chunkNum * chunkSize;
            var end = (chunkNum + 1) * chunkSize - 1;
            end = Math.min(end, datalength - 1);
            if (typeof lazyArray.chunks[chunkNum] === "undefined") lazyArray.chunks[chunkNum] = doXHR(start, end);
            if (typeof lazyArray.chunks[chunkNum] === "undefined") abort("doXHR failed!");
            return lazyArray.chunks[chunkNum];
          });
          if (usesGzip || !datalength) {
            chunkSize = datalength = 1;
            datalength = this.getter(0).length;
            chunkSize = datalength;
            out("LazyFiles on gzip forces download of the whole file when length is accessed");
          }
          this._length = datalength;
          this._chunkSize = chunkSize;
          this.lengthKnown = true;
        }
        get length() {
          if (!this.lengthKnown) this.cacheLength();
          return this._length;
        }
        get chunkSize() {
          if (!this.lengthKnown) this.cacheLength();
          return this._chunkSize;
        }
      }
      if (globalThis.XMLHttpRequest) {
        abort("Cannot do synchronous binary XHRs outside webworkers in modern browsers. Use --embed-file or --preload-file in emcc");
        var properties = {
          isDevice: false,
          contents: new LazyUint8Array()
        };
      } else var properties = {
        isDevice: false,
        url
      };
      var node = FS.createFile(parent, name, properties, canRead, canWrite);
      if (properties.contents) node.contents = properties.contents;
      else if (properties.url) {
        node.contents = null;
        node.url = properties.url;
      }
      Object.defineProperties(node, { usedBytes: { get: function() {
        return this.contents.length;
      } } });
      var stream_ops = {};
      for (const [key, fn] of Object.entries(node.stream_ops)) stream_ops[key] = (...args) => {
        FS.forceLoadFile(node);
        return fn(...args);
      };
      function writeChunks(stream, buffer, offset, length, position) {
        var contents = stream.node.contents;
        if (position >= contents.length) return 0;
        var size = Math.min(contents.length - position, length);
        if (contents.slice) for (var i = 0; i < size; i++) buffer[offset + i] = contents[position + i];
        else for (var i = 0; i < size; i++) buffer[offset + i] = contents.get(position + i);
        return size;
      }
      stream_ops.read = (stream, buffer, offset, length, position) => {
        FS.forceLoadFile(node);
        return writeChunks(stream, buffer, offset, length, position);
      };
      stream_ops.mmap = (stream, length, position, prot, flags) => {
        FS.forceLoadFile(node);
        var ptr = mmapAlloc(length);
        if (!ptr) throw new FS.ErrnoError(48);
        writeChunks(stream, HEAP8, ptr, length, position);
        return {
          ptr,
          allocated: true
        };
      };
      node.stream_ops = stream_ops;
      return node;
    }
  };
  var UTF8ToString = (ptr, maxBytesToRead, ignoreNul) => {
    if (!ptr) return "";
    var end = findStringEnd(HEAPU8, ptr, maxBytesToRead, ignoreNul);
    return UTF8Decoder.decode(HEAPU8.subarray(ptr, end));
  };
  var HEAP32;
  var HEAPU32;
  var HEAP64;
  var SYSCALLS = {
    currentUmask: 18,
    calculateAt(dirfd, path, allowEmpty = false) {
      if (PATH.isAbs(path)) return path;
      var dir;
      if (dirfd === -100) dir = FS.cwd();
      else dir = SYSCALLS.getStreamFromFD(dirfd).path;
      if (path.length == 0) {
        if (!allowEmpty) throw new FS.ErrnoError(44);
        return dir;
      }
      return dir + "/" + path;
    },
    writeStat(buf, stat) {
      HEAPU32[buf >> 2] = stat.dev;
      HEAPU32[buf + 4 >> 2] = stat.mode;
      HEAPU32[buf + 8 >> 2] = stat.nlink;
      HEAPU32[buf + 12 >> 2] = stat.uid;
      HEAPU32[buf + 16 >> 2] = stat.gid;
      HEAPU32[buf + 20 >> 2] = stat.rdev;
      HEAP64[buf + 24 >> 3] = BigInt(stat.size);
      HEAP32[buf + 32 >> 2] = 4096;
      HEAP32[buf + 36 >> 2] = stat.blocks;
      var atime = stat.atime.getTime();
      var mtime = stat.mtime.getTime();
      var ctime = stat.ctime.getTime();
      HEAP64[buf + 40 >> 3] = BigInt(Math.floor(atime / 1e3));
      HEAPU32[buf + 48 >> 2] = atime % 1e3 * 1e3 * 1e3;
      HEAP64[buf + 56 >> 3] = BigInt(Math.floor(mtime / 1e3));
      HEAPU32[buf + 64 >> 2] = mtime % 1e3 * 1e3 * 1e3;
      HEAP64[buf + 72 >> 3] = BigInt(Math.floor(ctime / 1e3));
      HEAPU32[buf + 80 >> 2] = ctime % 1e3 * 1e3 * 1e3;
      HEAP64[buf + 88 >> 3] = BigInt(stat.ino);
      return 0;
    },
    writeStatFs(buf, stats) {
      HEAPU32[buf + 4 >> 2] = stats.bsize;
      HEAPU32[buf + 60 >> 2] = stats.bsize;
      HEAP64[buf + 8 >> 3] = BigInt(stats.blocks);
      HEAP64[buf + 16 >> 3] = BigInt(stats.bfree);
      HEAP64[buf + 24 >> 3] = BigInt(stats.bavail);
      HEAP64[buf + 32 >> 3] = BigInt(stats.files);
      HEAP64[buf + 40 >> 3] = BigInt(stats.ffree);
      HEAPU32[buf + 48 >> 2] = stats.fsid;
      HEAPU32[buf + 64 >> 2] = stats.flags;
      HEAPU32[buf + 56 >> 2] = stats.namelen;
    },
    doMsync(addr, stream, len, flags, offset) {
      if (!FS.isFile(stream.node.mode)) throw new FS.ErrnoError(43);
      if (flags & 2) return 0;
      var buffer = HEAPU8.subarray(addr, addr + len);
      FS.msync(stream, buffer, offset, len, flags);
    },
    getStreamFromFD(fd) {
      return FS.getStreamChecked(fd);
    },
    varargs: void 0,
    getStr(ptr) {
      return UTF8ToString(ptr);
    }
  };
  function ___syscall_chmod(path, mode) {
    try {
      path = SYSCALLS.getStr(path);
      FS.chmod(path, mode);
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_faccessat(dirfd, path, amode, flags) {
    try {
      path = SYSCALLS.getStr(path);
      path = SYSCALLS.calculateAt(dirfd, path);
      if (amode & -8) return -28;
      var node = FS.lookupPath(path, { follow: true }).node;
      if (!node) return -44;
      var perms = "";
      if (amode & 4) perms += "r";
      if (amode & 2) perms += "w";
      if (amode & 1) perms += "x";
      if (perms && FS.nodePermissions(node, perms)) return -2;
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_fchmod(fd, mode) {
    try {
      FS.fchmod(fd, mode);
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_fchown32(fd, owner, group) {
    try {
      FS.fchown(fd, owner, group);
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  var syscallGetVarargI = () => {
    var ret = HEAP32[+SYSCALLS.varargs >> 2];
    SYSCALLS.varargs += 4;
    return ret;
  };
  var syscallGetVarargP = syscallGetVarargI;
  var HEAP16;
  function ___syscall_fcntl64(fd, cmd, varargs) {
    SYSCALLS.varargs = varargs;
    try {
      var stream = SYSCALLS.getStreamFromFD(fd);
      switch (cmd) {
        case 0:
          var arg = syscallGetVarargI();
          if (arg < 0) return -28;
          while (FS.streams[arg]) arg++;
          return FS.dupStream(stream, arg).fd;
        case 1:
        case 2:
          return 0;
        case 3:
          return stream.flags;
        case 4:
          var arg = syscallGetVarargI();
          var mask = 289792;
          stream.flags = stream.flags & ~mask | arg & mask;
          return 0;
        case 12:
          var arg = syscallGetVarargP();
          var offset = 0;
          HEAP16[arg + offset >> 1] = 2;
          return 0;
        case 13:
        case 14:
          return 0;
      }
      return -28;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_fstat64(fd, buf) {
    try {
      return SYSCALLS.writeStat(buf, FS.fstat(fd));
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  var INT53_MAX = 9007199254740992;
  var INT53_MIN = -9007199254740992;
  var bigintToI53Checked = (num2) => num2 < INT53_MIN || num2 > INT53_MAX ? NaN : Number(num2);
  function ___syscall_ftruncate64(fd, length) {
    length = bigintToI53Checked(length);
    try {
      if (isNaN(length)) return -22;
      FS.ftruncate(fd, length);
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  var stringToUTF8 = (str2, outPtr, maxBytesToWrite) => {
    return stringToUTF8Array(str2, HEAPU8, outPtr, maxBytesToWrite);
  };
  function ___syscall_getcwd(buf, size) {
    try {
      if (!size) return -28;
      var cwd = FS.cwd();
      var cwdLengthInBytes = lengthBytesUTF8(cwd) + 1;
      if (size < cwdLengthInBytes) return -68;
      stringToUTF8(cwd, buf, size);
      return cwdLengthInBytes;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  var ___syscall_geteuid32 = () => 0;
  function ___syscall_ioctl(fd, op, varargs) {
    SYSCALLS.varargs = varargs;
    try {
      var stream = SYSCALLS.getStreamFromFD(fd);
      switch (op) {
        case 21509:
          if (!stream.tty) return -59;
          return 0;
        case 21505:
          if (!stream.tty) return -59;
          if (stream.tty.ops.ioctl_tcgets) {
            var termios = stream.tty.ops.ioctl_tcgets(stream);
            var argp = syscallGetVarargP();
            HEAP32[argp >> 2] = termios.c_iflag || 0;
            HEAP32[argp + 4 >> 2] = termios.c_oflag || 0;
            HEAP32[argp + 8 >> 2] = termios.c_cflag || 0;
            HEAP32[argp + 12 >> 2] = termios.c_lflag || 0;
            for (var i = 0; i < 32; i++) HEAP8[argp + i + 17] = termios.c_cc[i] || 0;
            return 0;
          }
          return 0;
        case 21510:
        case 21511:
        case 21512:
          if (!stream.tty) return -59;
          return 0;
        case 21506:
        case 21507:
        case 21508:
          if (!stream.tty) return -59;
          if (stream.tty.ops.ioctl_tcsets) {
            var argp = syscallGetVarargP();
            var c_iflag = HEAP32[argp >> 2];
            var c_oflag = HEAP32[argp + 4 >> 2];
            var c_cflag = HEAP32[argp + 8 >> 2];
            var c_lflag = HEAP32[argp + 12 >> 2];
            var c_cc = [];
            for (var i = 0; i < 32; i++) c_cc.push(HEAP8[argp + i + 17]);
            return stream.tty.ops.ioctl_tcsets(stream.tty, op, {
              c_iflag,
              c_oflag,
              c_cflag,
              c_lflag,
              c_cc
            });
          }
          return 0;
        case 21519:
          if (!stream.tty) return -59;
          var argp = syscallGetVarargP();
          HEAP32[argp >> 2] = 0;
          return 0;
        case 21520:
          if (!stream.tty) return -59;
          return -28;
        case 21537:
        case 21531:
          var argp = syscallGetVarargP();
          return FS.ioctl(stream, op, argp);
        case 21523:
          if (!stream.tty) return -59;
          if (stream.tty.ops.ioctl_tiocgwinsz) {
            var winsize = stream.tty.ops.ioctl_tiocgwinsz(stream.tty);
            var argp = syscallGetVarargP();
            HEAP16[argp >> 1] = winsize[0];
            HEAP16[argp + 2 >> 1] = winsize[1];
          }
          return 0;
        case 21524:
          if (!stream.tty) return -59;
          return 0;
        case 21515:
          if (!stream.tty) return -59;
          return 0;
        default:
          return -28;
      }
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_lstat64(path, buf) {
    try {
      path = SYSCALLS.getStr(path);
      return SYSCALLS.writeStat(buf, FS.lstat(path));
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_mkdirat(dirfd, path, mode) {
    try {
      path = SYSCALLS.getStr(path);
      path = SYSCALLS.calculateAt(dirfd, path);
      mode &= ~SYSCALLS.currentUmask;
      FS.mkdir(path, mode);
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_newfstatat(dirfd, path, buf, flags) {
    try {
      path = SYSCALLS.getStr(path);
      var nofollow = flags & 256;
      var allowEmpty = flags & 4096;
      flags = flags & -6401;
      path = SYSCALLS.calculateAt(dirfd, path, allowEmpty);
      return SYSCALLS.writeStat(buf, nofollow ? FS.lstat(path) : FS.stat(path));
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_openat(dirfd, path, flags, varargs) {
    SYSCALLS.varargs = varargs;
    try {
      path = SYSCALLS.getStr(path);
      path = SYSCALLS.calculateAt(dirfd, path);
      var mode = varargs ? syscallGetVarargI() : 0;
      if (flags & 64) mode &= ~SYSCALLS.currentUmask;
      return FS.open(path, flags, mode).fd;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_readlinkat(dirfd, path, buf, bufsize) {
    try {
      path = SYSCALLS.getStr(path);
      path = SYSCALLS.calculateAt(dirfd, path);
      if (bufsize <= 0) return -28;
      var ret = FS.readlink(path);
      var len = Math.min(bufsize, lengthBytesUTF8(ret));
      var endChar = HEAP8[buf + len];
      stringToUTF8(ret, buf, bufsize + 1);
      HEAP8[buf + len] = endChar;
      return len;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_rmdir(path) {
    try {
      path = SYSCALLS.getStr(path);
      FS.rmdir(path);
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_stat64(path, buf) {
    try {
      path = SYSCALLS.getStr(path);
      return SYSCALLS.writeStat(buf, FS.stat(path));
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function ___syscall_unlinkat(dirfd, path, flags) {
    try {
      path = SYSCALLS.getStr(path);
      path = SYSCALLS.calculateAt(dirfd, path);
      if (!flags) FS.unlink(path);
      else if (flags === 512) FS.rmdir(path);
      else return -28;
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  var readI53FromI64 = (ptr) => {
    return HEAPU32[ptr >> 2] + HEAP32[ptr + 4 >> 2] * 4294967296;
  };
  function ___syscall_utimensat(dirfd, path, times, flags) {
    try {
      var nofollow = flags & 256;
      path = SYSCALLS.getStr(path);
      path = SYSCALLS.calculateAt(dirfd, path, true);
      var now = Date.now(), atime, mtime;
      if (!times) {
        atime = now;
        mtime = now;
      } else {
        let readTimespec = function(ptr) {
          var tv_nsec = HEAP32[ptr + 8 >> 2];
          if (tv_nsec == 1073741823) return now;
          if (tv_nsec == 1073741822) return null;
          return readI53FromI64(ptr) * 1e3 + Math.floor(tv_nsec / 1e6);
        };
        atime = readTimespec(times);
        mtime = readTimespec(times + 16);
      }
      if ((mtime ?? atime) !== null) FS.utime(path, atime, mtime, nofollow);
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  var isLeapYear = (year) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  var MONTH_DAYS_LEAP_CUMULATIVE = [
    0,
    31,
    60,
    91,
    121,
    152,
    182,
    213,
    244,
    274,
    305,
    335
  ];
  var MONTH_DAYS_REGULAR_CUMULATIVE = [
    0,
    31,
    59,
    90,
    120,
    151,
    181,
    212,
    243,
    273,
    304,
    334
  ];
  var ydayFromDate = (date) => {
    return (isLeapYear(date.getFullYear()) ? MONTH_DAYS_LEAP_CUMULATIVE : MONTH_DAYS_REGULAR_CUMULATIVE)[date.getMonth()] + date.getDate() - 1;
  };
  function __localtime_js(time, tmPtr) {
    time = bigintToI53Checked(time);
    var date = /* @__PURE__ */ new Date(time * 1e3);
    if (isNaN(date.getTime())) return 1;
    HEAP32[tmPtr >> 2] = date.getSeconds();
    HEAP32[tmPtr + 4 >> 2] = date.getMinutes();
    HEAP32[tmPtr + 8 >> 2] = date.getHours();
    HEAP32[tmPtr + 12 >> 2] = date.getDate();
    HEAP32[tmPtr + 16 >> 2] = date.getMonth();
    HEAP32[tmPtr + 20 >> 2] = date.getFullYear() - 1900;
    HEAP32[tmPtr + 24 >> 2] = date.getDay();
    var yday = ydayFromDate(date) | 0;
    HEAP32[tmPtr + 28 >> 2] = yday;
    HEAP32[tmPtr + 36 >> 2] = -(date.getTimezoneOffset() * 60);
    var start = new Date(date.getFullYear(), 0, 1);
    var summerOffset = new Date(date.getFullYear(), 6, 1).getTimezoneOffset();
    var winterOffset = start.getTimezoneOffset();
    var dst = (summerOffset != winterOffset && date.getTimezoneOffset() == Math.min(winterOffset, summerOffset)) | 0;
    HEAP32[tmPtr + 32 >> 2] = dst;
    return 0;
  }
  function __mmap_js(len, prot, flags, fd, offset, allocated, addr) {
    offset = bigintToI53Checked(offset);
    try {
      var stream = SYSCALLS.getStreamFromFD(fd);
      var res = FS.mmap(stream, len, offset, prot, flags);
      var ptr = res.ptr;
      HEAP32[allocated >> 2] = res.allocated;
      HEAPU32[addr >> 2] = ptr;
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  function __munmap_js(addr, len, prot, flags, fd, offset) {
    offset = bigintToI53Checked(offset);
    try {
      var stream = SYSCALLS.getStreamFromFD(fd);
      if (prot & 2) SYSCALLS.doMsync(addr, stream, len, flags, offset);
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return -e.errno;
    }
  }
  var __tzset_js = (timezone, daylight, std_name, dst_name) => {
    var currentYear = (/* @__PURE__ */ new Date()).getFullYear();
    var winter = new Date(currentYear, 0, 1);
    var summer = new Date(currentYear, 6, 1);
    var winterOffset = winter.getTimezoneOffset();
    var summerOffset = summer.getTimezoneOffset();
    var stdTimezoneOffset = Math.max(winterOffset, summerOffset);
    HEAPU32[timezone >> 2] = stdTimezoneOffset * 60;
    HEAP32[daylight >> 2] = Number(winterOffset != summerOffset);
    var extractZone = (timezoneOffset) => {
      var sign = timezoneOffset >= 0 ? "-" : "+";
      var absOffset = Math.abs(timezoneOffset);
      return `UTC${sign}${String(Math.floor(absOffset / 60)).padStart(2, "0")}${String(absOffset % 60).padStart(2, "0")}`;
    };
    var winterName = extractZone(winterOffset);
    var summerName = extractZone(summerOffset);
    if (summerOffset < winterOffset) {
      stringToUTF8(winterName, std_name, 17);
      stringToUTF8(summerName, dst_name, 17);
    } else {
      stringToUTF8(winterName, dst_name, 17);
      stringToUTF8(summerName, std_name, 17);
    }
  };
  var _emscripten_get_now = () => performance.now();
  var _emscripten_date_now = () => Date.now();
  var nowIsMonotonic = 1;
  var checkWasiClock = (clock_id) => clock_id >= 0 && clock_id <= 3;
  function _clock_time_get(clk_id, ignored_precision, ptime) {
    ignored_precision = bigintToI53Checked(ignored_precision);
    if (!checkWasiClock(clk_id)) return 28;
    var now;
    if (clk_id === 0) now = _emscripten_date_now();
    else if (nowIsMonotonic) now = _emscripten_get_now();
    else return 52;
    var nsec = Math.round(now * 1e6);
    HEAP64[ptime >> 3] = BigInt(nsec);
    return 0;
  }
  var getHeapMax = () => 2147483648;
  var _emscripten_get_heap_max = () => getHeapMax();
  var growMemory = (size) => {
    var pages = (size - wasmMemory.buffer.byteLength + 65535) / 65536 | 0;
    try {
      wasmMemory.grow(pages);
      updateMemoryViews();
      return 1;
    } catch (e) {
    }
  };
  var _emscripten_resize_heap = (requestedSize) => {
    var oldSize = HEAPU8.length;
    requestedSize >>>= 0;
    var maxHeapSize = getHeapMax();
    if (requestedSize > maxHeapSize) return false;
    for (var cutDown = 1; cutDown <= 4; cutDown *= 2) {
      var overGrownHeapSize = oldSize * (1 + 0.2 / cutDown);
      overGrownHeapSize = Math.min(overGrownHeapSize, requestedSize + 100663296);
      if (growMemory(Math.min(maxHeapSize, alignMemory(Math.max(requestedSize, overGrownHeapSize), 65536)))) return true;
    }
    return false;
  };
  var ENV = {};
  var getExecutableName = () => thisProgram;
  var getEnvStrings = () => {
    if (!getEnvStrings.strings) {
      var env = {
        "USER": "web_user",
        "LOGNAME": "web_user",
        "PATH": "/",
        "PWD": "/",
        "HOME": "/home/web_user",
        "LANG": (globalThis.navigator?.language ?? "C").replace("-", "_") + ".UTF-8",
        "_": getExecutableName()
      };
      for (var x in ENV) if (ENV[x] === void 0) delete env[x];
      else env[x] = ENV[x];
      var strings = [];
      for (var x in env) strings.push(`${x}=${env[x]}`);
      getEnvStrings.strings = strings;
    }
    return getEnvStrings.strings;
  };
  var _environ_get = (__environ, environ_buf) => {
    var bufSize = 0;
    var envp = 0;
    for (var string of getEnvStrings()) {
      var ptr = environ_buf + bufSize;
      HEAPU32[__environ + envp >> 2] = ptr;
      bufSize += stringToUTF8(string, ptr, Infinity) + 1;
      envp += 4;
    }
    return 0;
  };
  var _environ_sizes_get = (penviron_count, penviron_buf_size) => {
    var strings = getEnvStrings();
    HEAPU32[penviron_count >> 2] = strings.length;
    var bufSize = 0;
    for (var string of strings) bufSize += lengthBytesUTF8(string) + 1;
    HEAPU32[penviron_buf_size >> 2] = bufSize;
    return 0;
  };
  function _fd_close(fd) {
    try {
      var stream = SYSCALLS.getStreamFromFD(fd);
      FS.close(stream);
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return e.errno;
    }
  }
  function _fd_fdstat_get(fd, pbuf) {
    try {
      var rightsBase = 0;
      var rightsInheriting = 0;
      var flags = 0;
      var stream = SYSCALLS.getStreamFromFD(fd);
      var type = stream.tty ? 2 : FS.isDir(stream.mode) ? 3 : FS.isLink(stream.mode) ? 7 : 4;
      HEAP8[pbuf] = type;
      HEAP16[pbuf + 2 >> 1] = flags;
      HEAP64[pbuf + 8 >> 3] = BigInt(rightsBase);
      HEAP64[pbuf + 16 >> 3] = BigInt(rightsInheriting);
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return e.errno;
    }
  }
  var doReadv = (stream, iov, iovcnt, offset) => {
    var ret = 0;
    for (var i = 0; i < iovcnt; i++) {
      var ptr = HEAPU32[iov >> 2];
      var len = HEAPU32[iov + 4 >> 2];
      iov += 8;
      try {
        var curr = FS.read(stream, HEAP8, ptr, len, offset);
      } catch (e) {
        if (ret > 0 && e instanceof FS.ErrnoError && (e.errno == 6 || e.errno == 6)) break;
        throw e;
      }
      if (curr < 0) return -1;
      ret += curr;
      if (curr < len) break;
      if (typeof offset !== "undefined") offset += curr;
    }
    return ret;
  };
  function _fd_read(fd, iov, iovcnt, pnum) {
    try {
      var num2 = doReadv(SYSCALLS.getStreamFromFD(fd), iov, iovcnt);
      HEAPU32[pnum >> 2] = num2;
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return e.errno;
    }
  }
  function _fd_seek(fd, offset, whence, newOffset) {
    offset = bigintToI53Checked(offset);
    try {
      if (isNaN(offset)) return 22;
      var stream = SYSCALLS.getStreamFromFD(fd);
      FS.llseek(stream, offset, whence);
      HEAP64[newOffset >> 3] = BigInt(stream.position);
      if (stream.getdents && !offset && whence === 0) stream.getdents = null;
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return e.errno;
    }
  }
  function _fd_sync(fd) {
    try {
      var stream = SYSCALLS.getStreamFromFD(fd);
      return stream.stream_ops?.fsync?.(stream);
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return e.errno;
    }
  }
  var doWritev = (stream, iov, iovcnt, offset) => {
    if (iovcnt == 1) return FS.write(stream, HEAP8, HEAPU32[iov >> 2], HEAPU32[iov + 4 >> 2], offset);
    var total = 0;
    for (var i = 0, p = iov; i < iovcnt; i++, p += 8) total += HEAPU32[p + 4 >> 2];
    var view = new Uint8Array(total);
    var voff = 0;
    for (var i = 0; i < iovcnt; i++, iov += 8) {
      var ptr = HEAPU32[iov >> 2];
      var len = HEAPU32[iov + 4 >> 2];
      view.set(HEAPU8.subarray(ptr, ptr + len), voff);
      voff += len;
    }
    return FS.write(stream, view, 0, total, offset);
  };
  function _fd_write(fd, iov, iovcnt, pnum) {
    try {
      var num2 = doWritev(SYSCALLS.getStreamFromFD(fd), iov, iovcnt);
      HEAPU32[pnum >> 2] = num2;
      return 0;
    } catch (e) {
      if (typeof FS === "undefined" || !(e.name === "ErrnoError")) throw e;
      return e.errno;
    }
  }
  var HEAPF32;
  var HEAPF64;
  FS.createPreloadedFile = FS_createPreloadedFile;
  FS.preloadFile = FS_preloadFile;
  FS.staticInit();
  initMemory();
  if (Module["noExitRuntime"]) Module["noExitRuntime"];
  if (Module["print"]) out = Module["print"];
  if (Module["printErr"]) err = Module["printErr"];
  if (Module["arguments"]) Module["arguments"];
  if (Module["thisProgram"]) thisProgram = Module["thisProgram"];
  var preInit = Module["preInit"];
  if (preInit) {
    if (typeof preInit === "function") Module["preInit"] = preInit = [preInit];
    while (preInit.length > 0) preInit.shift()();
  }
  Module["wasmMemory"] = wasmMemory;
  var _emscripten_builtin_memalign;
  function assignWasmExports(wasmExports2) {
    Module["_sqlite3__wasm_disposal_notifier"] = wasmExports2["sqlite3__wasm_disposal_notifier"];
    Module["_sqlite3_status64"] = wasmExports2["sqlite3_status64"];
    Module["_sqlite3_status"] = wasmExports2["sqlite3_status"];
    Module["_sqlite3_db_status64"] = wasmExports2["sqlite3_db_status64"];
    Module["_sqlite3_msize"] = wasmExports2["sqlite3_msize"];
    Module["_sqlite3_db_status"] = wasmExports2["sqlite3_db_status"];
    Module["_sqlite3_vfs_find"] = wasmExports2["sqlite3_vfs_find"];
    Module["_sqlite3_initialize"] = wasmExports2["sqlite3_initialize"];
    Module["_sqlite3_vfs_register"] = wasmExports2["sqlite3_vfs_register"];
    Module["_sqlite3_vfs_unregister"] = wasmExports2["sqlite3_vfs_unregister"];
    Module["_sqlite3_malloc"] = wasmExports2["sqlite3_malloc"];
    Module["_sqlite3_malloc64"] = wasmExports2["sqlite3_malloc64"];
    Module["_sqlite3_free"] = wasmExports2["sqlite3_free"];
    Module["_sqlite3_realloc"] = wasmExports2["sqlite3_realloc"];
    Module["_sqlite3_realloc64"] = wasmExports2["sqlite3_realloc64"];
    Module["_sqlite3_value_text"] = wasmExports2["sqlite3_value_text"];
    Module["_sqlite3_randomness"] = wasmExports2["sqlite3_randomness"];
    Module["_sqlite3_stricmp"] = wasmExports2["sqlite3_stricmp"];
    Module["_sqlite3_strnicmp"] = wasmExports2["sqlite3_strnicmp"];
    Module["_sqlite3_uri_parameter"] = wasmExports2["sqlite3_uri_parameter"];
    Module["_sqlite3_uri_boolean"] = wasmExports2["sqlite3_uri_boolean"];
    Module["_sqlite3_serialize"] = wasmExports2["sqlite3_serialize"];
    Module["_sqlite3_prepare_v2"] = wasmExports2["sqlite3_prepare_v2"];
    Module["_sqlite3_step"] = wasmExports2["sqlite3_step"];
    Module["_sqlite3_column_int64"] = wasmExports2["sqlite3_column_int64"];
    Module["_sqlite3_reset"] = wasmExports2["sqlite3_reset"];
    Module["_sqlite3_exec"] = wasmExports2["sqlite3_exec"];
    Module["_sqlite3_column_int"] = wasmExports2["sqlite3_column_int"];
    Module["_sqlite3_finalize"] = wasmExports2["sqlite3_finalize"];
    Module["_sqlite3_file_control"] = wasmExports2["sqlite3_file_control"];
    Module["_sqlite3_column_name"] = wasmExports2["sqlite3_column_name"];
    Module["_sqlite3_column_text"] = wasmExports2["sqlite3_column_text"];
    Module["_sqlite3_column_type"] = wasmExports2["sqlite3_column_type"];
    Module["_sqlite3_errmsg"] = wasmExports2["sqlite3_errmsg"];
    Module["_sqlite3_deserialize"] = wasmExports2["sqlite3_deserialize"];
    Module["_sqlite3_backup_init"] = wasmExports2["sqlite3_backup_init"];
    Module["_sqlite3_backup_step"] = wasmExports2["sqlite3_backup_step"];
    Module["_sqlite3_backup_finish"] = wasmExports2["sqlite3_backup_finish"];
    Module["_sqlite3_backup_remaining"] = wasmExports2["sqlite3_backup_remaining"];
    Module["_sqlite3_backup_pagecount"] = wasmExports2["sqlite3_backup_pagecount"];
    Module["_sqlite3_clear_bindings"] = wasmExports2["sqlite3_clear_bindings"];
    Module["_sqlite3_value_blob"] = wasmExports2["sqlite3_value_blob"];
    Module["_sqlite3_value_bytes"] = wasmExports2["sqlite3_value_bytes"];
    Module["_sqlite3_value_double"] = wasmExports2["sqlite3_value_double"];
    Module["_sqlite3_value_int"] = wasmExports2["sqlite3_value_int"];
    Module["_sqlite3_value_int64"] = wasmExports2["sqlite3_value_int64"];
    Module["_sqlite3_value_subtype"] = wasmExports2["sqlite3_value_subtype"];
    Module["_sqlite3_value_pointer"] = wasmExports2["sqlite3_value_pointer"];
    Module["_sqlite3_value_type"] = wasmExports2["sqlite3_value_type"];
    Module["_sqlite3_value_nochange"] = wasmExports2["sqlite3_value_nochange"];
    Module["_sqlite3_value_frombind"] = wasmExports2["sqlite3_value_frombind"];
    Module["_sqlite3_value_dup"] = wasmExports2["sqlite3_value_dup"];
    Module["_sqlite3_value_free"] = wasmExports2["sqlite3_value_free"];
    Module["_sqlite3_result_blob"] = wasmExports2["sqlite3_result_blob"];
    Module["_sqlite3_result_error_toobig"] = wasmExports2["sqlite3_result_error_toobig"];
    Module["_sqlite3_result_error_nomem"] = wasmExports2["sqlite3_result_error_nomem"];
    Module["_sqlite3_result_double"] = wasmExports2["sqlite3_result_double"];
    Module["_sqlite3_result_error"] = wasmExports2["sqlite3_result_error"];
    Module["_sqlite3_result_int"] = wasmExports2["sqlite3_result_int"];
    Module["_sqlite3_result_int64"] = wasmExports2["sqlite3_result_int64"];
    Module["_sqlite3_result_null"] = wasmExports2["sqlite3_result_null"];
    Module["_sqlite3_result_pointer"] = wasmExports2["sqlite3_result_pointer"];
    Module["_sqlite3_result_subtype"] = wasmExports2["sqlite3_result_subtype"];
    Module["_sqlite3_result_text"] = wasmExports2["sqlite3_result_text"];
    Module["_sqlite3_result_zeroblob"] = wasmExports2["sqlite3_result_zeroblob"];
    Module["_sqlite3_result_zeroblob64"] = wasmExports2["sqlite3_result_zeroblob64"];
    Module["_sqlite3_result_error_code"] = wasmExports2["sqlite3_result_error_code"];
    Module["_sqlite3_user_data"] = wasmExports2["sqlite3_user_data"];
    Module["_sqlite3_context_db_handle"] = wasmExports2["sqlite3_context_db_handle"];
    Module["_sqlite3_vtab_nochange"] = wasmExports2["sqlite3_vtab_nochange"];
    Module["_sqlite3_vtab_in_first"] = wasmExports2["sqlite3_vtab_in_first"];
    Module["_sqlite3_vtab_in_next"] = wasmExports2["sqlite3_vtab_in_next"];
    Module["_sqlite3_aggregate_context"] = wasmExports2["sqlite3_aggregate_context"];
    Module["_sqlite3_get_auxdata"] = wasmExports2["sqlite3_get_auxdata"];
    Module["_sqlite3_set_auxdata"] = wasmExports2["sqlite3_set_auxdata"];
    Module["_sqlite3_column_count"] = wasmExports2["sqlite3_column_count"];
    Module["_sqlite3_data_count"] = wasmExports2["sqlite3_data_count"];
    Module["_sqlite3_column_blob"] = wasmExports2["sqlite3_column_blob"];
    Module["_sqlite3_column_bytes"] = wasmExports2["sqlite3_column_bytes"];
    Module["_sqlite3_column_double"] = wasmExports2["sqlite3_column_double"];
    Module["_sqlite3_column_value"] = wasmExports2["sqlite3_column_value"];
    Module["_sqlite3_column_decltype"] = wasmExports2["sqlite3_column_decltype"];
    Module["_sqlite3_column_database_name"] = wasmExports2["sqlite3_column_database_name"];
    Module["_sqlite3_column_table_name"] = wasmExports2["sqlite3_column_table_name"];
    Module["_sqlite3_column_origin_name"] = wasmExports2["sqlite3_column_origin_name"];
    Module["_sqlite3_bind_blob"] = wasmExports2["sqlite3_bind_blob"];
    Module["_sqlite3_bind_double"] = wasmExports2["sqlite3_bind_double"];
    Module["_sqlite3_bind_int"] = wasmExports2["sqlite3_bind_int"];
    Module["_sqlite3_bind_int64"] = wasmExports2["sqlite3_bind_int64"];
    Module["_sqlite3_bind_null"] = wasmExports2["sqlite3_bind_null"];
    Module["_sqlite3_bind_pointer"] = wasmExports2["sqlite3_bind_pointer"];
    Module["_sqlite3_bind_text"] = wasmExports2["sqlite3_bind_text"];
    Module["_sqlite3_bind_zeroblob"] = wasmExports2["sqlite3_bind_zeroblob"];
    Module["_sqlite3_bind_parameter_count"] = wasmExports2["sqlite3_bind_parameter_count"];
    Module["_sqlite3_bind_parameter_name"] = wasmExports2["sqlite3_bind_parameter_name"];
    Module["_sqlite3_bind_parameter_index"] = wasmExports2["sqlite3_bind_parameter_index"];
    Module["_sqlite3_db_handle"] = wasmExports2["sqlite3_db_handle"];
    Module["_sqlite3_stmt_readonly"] = wasmExports2["sqlite3_stmt_readonly"];
    Module["_sqlite3_stmt_isexplain"] = wasmExports2["sqlite3_stmt_isexplain"];
    Module["_sqlite3_stmt_explain"] = wasmExports2["sqlite3_stmt_explain"];
    Module["_sqlite3_stmt_busy"] = wasmExports2["sqlite3_stmt_busy"];
    Module["_sqlite3_next_stmt"] = wasmExports2["sqlite3_next_stmt"];
    Module["_sqlite3_stmt_status"] = wasmExports2["sqlite3_stmt_status"];
    Module["_sqlite3_sql"] = wasmExports2["sqlite3_sql"];
    Module["_sqlite3_expanded_sql"] = wasmExports2["sqlite3_expanded_sql"];
    Module["_sqlite3_preupdate_old"] = wasmExports2["sqlite3_preupdate_old"];
    Module["_sqlite3_preupdate_count"] = wasmExports2["sqlite3_preupdate_count"];
    Module["_sqlite3_preupdate_depth"] = wasmExports2["sqlite3_preupdate_depth"];
    Module["_sqlite3_preupdate_blobwrite"] = wasmExports2["sqlite3_preupdate_blobwrite"];
    Module["_sqlite3_preupdate_new"] = wasmExports2["sqlite3_preupdate_new"];
    Module["_sqlite3_value_numeric_type"] = wasmExports2["sqlite3_value_numeric_type"];
    Module["_sqlite3_set_authorizer"] = wasmExports2["sqlite3_set_authorizer"];
    Module["_sqlite3_strglob"] = wasmExports2["sqlite3_strglob"];
    Module["_sqlite3_strlike"] = wasmExports2["sqlite3_strlike"];
    Module["_sqlite3_auto_extension"] = wasmExports2["sqlite3_auto_extension"];
    Module["_sqlite3_cancel_auto_extension"] = wasmExports2["sqlite3_cancel_auto_extension"];
    Module["_sqlite3_reset_auto_extension"] = wasmExports2["sqlite3_reset_auto_extension"];
    Module["_sqlite3_prepare_v3"] = wasmExports2["sqlite3_prepare_v3"];
    Module["_sqlite3_create_module"] = wasmExports2["sqlite3_create_module"];
    Module["_sqlite3_create_module_v2"] = wasmExports2["sqlite3_create_module_v2"];
    Module["_sqlite3_drop_modules"] = wasmExports2["sqlite3_drop_modules"];
    Module["_sqlite3_declare_vtab"] = wasmExports2["sqlite3_declare_vtab"];
    Module["_sqlite3_vtab_on_conflict"] = wasmExports2["sqlite3_vtab_on_conflict"];
    Module["_sqlite3_vtab_collation"] = wasmExports2["sqlite3_vtab_collation"];
    Module["_sqlite3_vtab_in"] = wasmExports2["sqlite3_vtab_in"];
    Module["_sqlite3_vtab_rhs_value"] = wasmExports2["sqlite3_vtab_rhs_value"];
    Module["_sqlite3_vtab_distinct"] = wasmExports2["sqlite3_vtab_distinct"];
    Module["_sqlite3_keyword_name"] = wasmExports2["sqlite3_keyword_name"];
    Module["_sqlite3_keyword_count"] = wasmExports2["sqlite3_keyword_count"];
    Module["_sqlite3_keyword_check"] = wasmExports2["sqlite3_keyword_check"];
    Module["_sqlite3_complete"] = wasmExports2["sqlite3_complete"];
    Module["_sqlite3_libversion"] = wasmExports2["sqlite3_libversion"];
    Module["_sqlite3_libversion_number"] = wasmExports2["sqlite3_libversion_number"];
    Module["_sqlite3_shutdown"] = wasmExports2["sqlite3_shutdown"];
    Module["_sqlite3_last_insert_rowid"] = wasmExports2["sqlite3_last_insert_rowid"];
    Module["_sqlite3_set_last_insert_rowid"] = wasmExports2["sqlite3_set_last_insert_rowid"];
    Module["_sqlite3_changes64"] = wasmExports2["sqlite3_changes64"];
    Module["_sqlite3_changes"] = wasmExports2["sqlite3_changes"];
    Module["_sqlite3_total_changes64"] = wasmExports2["sqlite3_total_changes64"];
    Module["_sqlite3_total_changes"] = wasmExports2["sqlite3_total_changes"];
    Module["_sqlite3_txn_state"] = wasmExports2["sqlite3_txn_state"];
    Module["_sqlite3_close_v2"] = wasmExports2["sqlite3_close_v2"];
    Module["_sqlite3_busy_handler"] = wasmExports2["sqlite3_busy_handler"];
    Module["_sqlite3_progress_handler"] = wasmExports2["sqlite3_progress_handler"];
    Module["_sqlite3_busy_timeout"] = wasmExports2["sqlite3_busy_timeout"];
    Module["_sqlite3_interrupt"] = wasmExports2["sqlite3_interrupt"];
    Module["_sqlite3_is_interrupted"] = wasmExports2["sqlite3_is_interrupted"];
    Module["_sqlite3_create_function"] = wasmExports2["sqlite3_create_function"];
    Module["_sqlite3_create_function_v2"] = wasmExports2["sqlite3_create_function_v2"];
    Module["_sqlite3_create_window_function"] = wasmExports2["sqlite3_create_window_function"];
    Module["_sqlite3_overload_function"] = wasmExports2["sqlite3_overload_function"];
    Module["_sqlite3_trace_v2"] = wasmExports2["sqlite3_trace_v2"];
    Module["_sqlite3_commit_hook"] = wasmExports2["sqlite3_commit_hook"];
    Module["_sqlite3_update_hook"] = wasmExports2["sqlite3_update_hook"];
    Module["_sqlite3_rollback_hook"] = wasmExports2["sqlite3_rollback_hook"];
    Module["_sqlite3_preupdate_hook"] = wasmExports2["sqlite3_preupdate_hook"];
    Module["_sqlite3_set_errmsg"] = wasmExports2["sqlite3_set_errmsg"];
    Module["_sqlite3_error_offset"] = wasmExports2["sqlite3_error_offset"];
    Module["_sqlite3_errcode"] = wasmExports2["sqlite3_errcode"];
    Module["_sqlite3_extended_errcode"] = wasmExports2["sqlite3_extended_errcode"];
    Module["_sqlite3_errstr"] = wasmExports2["sqlite3_errstr"];
    Module["_sqlite3_limit"] = wasmExports2["sqlite3_limit"];
    Module["_sqlite3_open"] = wasmExports2["sqlite3_open"];
    Module["_sqlite3_open_v2"] = wasmExports2["sqlite3_open_v2"];
    Module["_sqlite3_create_collation"] = wasmExports2["sqlite3_create_collation"];
    Module["_sqlite3_create_collation_v2"] = wasmExports2["sqlite3_create_collation_v2"];
    Module["_sqlite3_collation_needed"] = wasmExports2["sqlite3_collation_needed"];
    Module["_sqlite3_get_autocommit"] = wasmExports2["sqlite3_get_autocommit"];
    Module["_sqlite3_table_column_metadata"] = wasmExports2["sqlite3_table_column_metadata"];
    Module["_sqlite3_extended_result_codes"] = wasmExports2["sqlite3_extended_result_codes"];
    Module["_sqlite3_uri_key"] = wasmExports2["sqlite3_uri_key"];
    Module["_sqlite3_uri_int64"] = wasmExports2["sqlite3_uri_int64"];
    Module["_sqlite3_db_name"] = wasmExports2["sqlite3_db_name"];
    Module["_sqlite3_db_filename"] = wasmExports2["sqlite3_db_filename"];
    Module["_sqlite3_db_readonly"] = wasmExports2["sqlite3_db_readonly"];
    Module["_sqlite3_compileoption_used"] = wasmExports2["sqlite3_compileoption_used"];
    Module["_sqlite3_compileoption_get"] = wasmExports2["sqlite3_compileoption_get"];
    Module["_sqlite3session_diff"] = wasmExports2["sqlite3session_diff"];
    Module["_sqlite3session_attach"] = wasmExports2["sqlite3session_attach"];
    Module["_sqlite3session_create"] = wasmExports2["sqlite3session_create"];
    Module["_sqlite3session_delete"] = wasmExports2["sqlite3session_delete"];
    Module["_sqlite3session_table_filter"] = wasmExports2["sqlite3session_table_filter"];
    Module["_sqlite3session_changeset"] = wasmExports2["sqlite3session_changeset"];
    Module["_sqlite3session_changeset_strm"] = wasmExports2["sqlite3session_changeset_strm"];
    Module["_sqlite3session_patchset_strm"] = wasmExports2["sqlite3session_patchset_strm"];
    Module["_sqlite3session_patchset"] = wasmExports2["sqlite3session_patchset"];
    Module["_sqlite3session_enable"] = wasmExports2["sqlite3session_enable"];
    Module["_sqlite3session_indirect"] = wasmExports2["sqlite3session_indirect"];
    Module["_sqlite3session_isempty"] = wasmExports2["sqlite3session_isempty"];
    Module["_sqlite3session_memory_used"] = wasmExports2["sqlite3session_memory_used"];
    Module["_sqlite3session_object_config"] = wasmExports2["sqlite3session_object_config"];
    Module["_sqlite3session_changeset_size"] = wasmExports2["sqlite3session_changeset_size"];
    Module["_sqlite3changeset_start"] = wasmExports2["sqlite3changeset_start"];
    Module["_sqlite3changeset_start_v2"] = wasmExports2["sqlite3changeset_start_v2"];
    Module["_sqlite3changeset_start_strm"] = wasmExports2["sqlite3changeset_start_strm"];
    Module["_sqlite3changeset_start_v2_strm"] = wasmExports2["sqlite3changeset_start_v2_strm"];
    Module["_sqlite3changeset_next"] = wasmExports2["sqlite3changeset_next"];
    Module["_sqlite3changeset_op"] = wasmExports2["sqlite3changeset_op"];
    Module["_sqlite3changeset_pk"] = wasmExports2["sqlite3changeset_pk"];
    Module["_sqlite3changeset_old"] = wasmExports2["sqlite3changeset_old"];
    Module["_sqlite3changeset_new"] = wasmExports2["sqlite3changeset_new"];
    Module["_sqlite3changeset_conflict"] = wasmExports2["sqlite3changeset_conflict"];
    Module["_sqlite3changeset_fk_conflicts"] = wasmExports2["sqlite3changeset_fk_conflicts"];
    Module["_sqlite3changeset_finalize"] = wasmExports2["sqlite3changeset_finalize"];
    Module["_sqlite3changeset_invert"] = wasmExports2["sqlite3changeset_invert"];
    Module["_sqlite3changeset_invert_strm"] = wasmExports2["sqlite3changeset_invert_strm"];
    Module["_sqlite3changeset_apply_v2"] = wasmExports2["sqlite3changeset_apply_v2"];
    Module["_sqlite3changeset_apply_v3"] = wasmExports2["sqlite3changeset_apply_v3"];
    Module["_sqlite3changeset_apply"] = wasmExports2["sqlite3changeset_apply"];
    Module["_sqlite3changeset_apply_v3_strm"] = wasmExports2["sqlite3changeset_apply_v3_strm"];
    Module["_sqlite3changeset_apply_v2_strm"] = wasmExports2["sqlite3changeset_apply_v2_strm"];
    Module["_sqlite3changeset_apply_strm"] = wasmExports2["sqlite3changeset_apply_strm"];
    Module["_sqlite3changegroup_new"] = wasmExports2["sqlite3changegroup_new"];
    Module["_sqlite3changegroup_add"] = wasmExports2["sqlite3changegroup_add"];
    Module["_sqlite3changegroup_output"] = wasmExports2["sqlite3changegroup_output"];
    Module["_sqlite3changegroup_add_strm"] = wasmExports2["sqlite3changegroup_add_strm"];
    Module["_sqlite3changegroup_output_strm"] = wasmExports2["sqlite3changegroup_output_strm"];
    Module["_sqlite3changegroup_delete"] = wasmExports2["sqlite3changegroup_delete"];
    Module["_sqlite3changeset_concat"] = wasmExports2["sqlite3changeset_concat"];
    Module["_sqlite3changeset_concat_strm"] = wasmExports2["sqlite3changeset_concat_strm"];
    Module["_sqlite3session_config"] = wasmExports2["sqlite3session_config"];
    Module["_sqlite3_sourceid"] = wasmExports2["sqlite3_sourceid"];
    Module["_sqlite3__wasm_pstack_ptr"] = wasmExports2["sqlite3__wasm_pstack_ptr"];
    Module["_sqlite3__wasm_pstack_restore"] = wasmExports2["sqlite3__wasm_pstack_restore"];
    Module["_sqlite3__wasm_pstack_alloc"] = wasmExports2["sqlite3__wasm_pstack_alloc"];
    Module["_sqlite3__wasm_pstack_remaining"] = wasmExports2["sqlite3__wasm_pstack_remaining"];
    Module["_sqlite3__wasm_pstack_quota"] = wasmExports2["sqlite3__wasm_pstack_quota"];
    Module["_sqlite3__wasm_test_struct"] = wasmExports2["sqlite3__wasm_test_struct"];
    Module["_sqlite3__wasm_enum_json"] = wasmExports2["sqlite3__wasm_enum_json"];
    Module["_sqlite3__wasm_vfs_unlink"] = wasmExports2["sqlite3__wasm_vfs_unlink"];
    Module["_sqlite3__wasm_db_vfs"] = wasmExports2["sqlite3__wasm_db_vfs"];
    Module["_sqlite3__wasm_db_reset"] = wasmExports2["sqlite3__wasm_db_reset"];
    Module["_sqlite3__wasm_db_export_chunked"] = wasmExports2["sqlite3__wasm_db_export_chunked"];
    Module["_sqlite3__wasm_db_serialize"] = wasmExports2["sqlite3__wasm_db_serialize"];
    Module["_sqlite3__wasm_vfs_create_file"] = wasmExports2["sqlite3__wasm_vfs_create_file"];
    Module["_sqlite3__wasm_posix_create_file"] = wasmExports2["sqlite3__wasm_posix_create_file"];
    Module["_sqlite3__wasm_kvvfsMakeKey"] = wasmExports2["sqlite3__wasm_kvvfsMakeKey"];
    Module["_sqlite3__wasm_kvvfs_methods"] = wasmExports2["sqlite3__wasm_kvvfs_methods"];
    Module["_sqlite3__wasm_vtab_config"] = wasmExports2["sqlite3__wasm_vtab_config"];
    Module["_sqlite3__wasm_db_config_ip"] = wasmExports2["sqlite3__wasm_db_config_ip"];
    Module["_sqlite3__wasm_db_config_pii"] = wasmExports2["sqlite3__wasm_db_config_pii"];
    Module["_sqlite3__wasm_db_config_s"] = wasmExports2["sqlite3__wasm_db_config_s"];
    Module["_sqlite3__wasm_config_i"] = wasmExports2["sqlite3__wasm_config_i"];
    Module["_sqlite3__wasm_config_ii"] = wasmExports2["sqlite3__wasm_config_ii"];
    Module["_sqlite3__wasm_config_j"] = wasmExports2["sqlite3__wasm_config_j"];
    Module["_sqlite3__wasm_qfmt_token"] = wasmExports2["sqlite3__wasm_qfmt_token"];
    Module["_sqlite3__wasm_kvvfs_decode"] = wasmExports2["sqlite3__wasm_kvvfs_decode"];
    Module["_sqlite3__wasm_kvvfs_encode"] = wasmExports2["sqlite3__wasm_kvvfs_encode"];
    Module["_sqlite3__wasm_init_wasmfs"] = wasmExports2["sqlite3__wasm_init_wasmfs"];
    Module["_sqlite3__wasm_test_intptr"] = wasmExports2["sqlite3__wasm_test_intptr"];
    Module["_sqlite3__wasm_test_voidptr"] = wasmExports2["sqlite3__wasm_test_voidptr"];
    Module["_sqlite3__wasm_test_int64_max"] = wasmExports2["sqlite3__wasm_test_int64_max"];
    Module["_sqlite3__wasm_test_int64_min"] = wasmExports2["sqlite3__wasm_test_int64_min"];
    Module["_sqlite3__wasm_test_int64_times2"] = wasmExports2["sqlite3__wasm_test_int64_times2"];
    Module["_sqlite3__wasm_test_int64_minmax"] = wasmExports2["sqlite3__wasm_test_int64_minmax"];
    Module["_sqlite3__wasm_test_int64ptr"] = wasmExports2["sqlite3__wasm_test_int64ptr"];
    Module["_sqlite3__wasm_test_stack_overflow"] = wasmExports2["sqlite3__wasm_test_stack_overflow"];
    Module["_sqlite3__wasm_test_str_hello"] = wasmExports2["sqlite3__wasm_test_str_hello"];
    Module["_sqlite3__wasm_SQLTester_strglob"] = wasmExports2["sqlite3__wasm_SQLTester_strglob"];
    Module["_malloc"] = wasmExports2["malloc"];
    Module["_free"] = wasmExports2["free"];
    Module["_realloc"] = wasmExports2["realloc"];
    _emscripten_builtin_memalign = wasmExports2["emscripten_builtin_memalign"];
    wasmExports2["setThrew"];
    wasmExports2["_emscripten_stack_restore"];
    wasmExports2["_emscripten_stack_alloc"];
    wasmExports2["emscripten_stack_get_current"];
    wasmExports2["__indirect_function_table"];
  }
  var wasmImports = {
    /** @export */
    __syscall_chmod: ___syscall_chmod,
    /** @export */
    __syscall_faccessat: ___syscall_faccessat,
    /** @export */
    __syscall_fchmod: ___syscall_fchmod,
    /** @export */
    __syscall_fchown32: ___syscall_fchown32,
    /** @export */
    __syscall_fcntl64: ___syscall_fcntl64,
    /** @export */
    __syscall_fstat64: ___syscall_fstat64,
    /** @export */
    __syscall_ftruncate64: ___syscall_ftruncate64,
    /** @export */
    __syscall_getcwd: ___syscall_getcwd,
    /** @export */
    __syscall_geteuid32: ___syscall_geteuid32,
    /** @export */
    __syscall_ioctl: ___syscall_ioctl,
    /** @export */
    __syscall_lstat64: ___syscall_lstat64,
    /** @export */
    __syscall_mkdirat: ___syscall_mkdirat,
    /** @export */
    __syscall_newfstatat: ___syscall_newfstatat,
    /** @export */
    __syscall_openat: ___syscall_openat,
    /** @export */
    __syscall_readlinkat: ___syscall_readlinkat,
    /** @export */
    __syscall_rmdir: ___syscall_rmdir,
    /** @export */
    __syscall_stat64: ___syscall_stat64,
    /** @export */
    __syscall_unlinkat: ___syscall_unlinkat,
    /** @export */
    __syscall_utimensat: ___syscall_utimensat,
    /** @export */
    _localtime_js: __localtime_js,
    /** @export */
    _mmap_js: __mmap_js,
    /** @export */
    _munmap_js: __munmap_js,
    /** @export */
    _tzset_js: __tzset_js,
    /** @export */
    clock_time_get: _clock_time_get,
    /** @export */
    emscripten_date_now: _emscripten_date_now,
    /** @export */
    emscripten_get_heap_max: _emscripten_get_heap_max,
    /** @export */
    emscripten_get_now: _emscripten_get_now,
    /** @export */
    emscripten_resize_heap: _emscripten_resize_heap,
    /** @export */
    environ_get: _environ_get,
    /** @export */
    environ_sizes_get: _environ_sizes_get,
    /** @export */
    fd_close: _fd_close,
    /** @export */
    fd_fdstat_get: _fd_fdstat_get,
    /** @export */
    fd_read: _fd_read,
    /** @export */
    fd_seek: _fd_seek,
    /** @export */
    fd_sync: _fd_sync,
    /** @export */
    fd_write: _fd_write,
    /** @export */
    memory: wasmMemory
  };
  async function run() {
    preRun();
    if (runDependencies) await resolveRunDependencies();
    var setStatus = Module["setStatus"];
    if (setStatus) {
      setStatus("Running...");
      await new Promise((resolve) => setTimeout(resolve, 1));
      setTimeout(setStatus, 1, "");
    }
    if (ABORT) return;
    initRuntime();
    Module["onRuntimeInitialized"]?.();
    postRun();
  }
  var wasmExports = await createWasm();
  await run();
  Module.runSQLite3PostLoadInit = async function(sqlite3InitScriptInfo, EmscriptenModule, sqlite3IsUnderTest) {
    "use strict";
    delete EmscriptenModule.runSQLite3PostLoadInit;
    const sqlite3ApiBootstrap = async function sqlite3ApiBootstrap2(apiConfig = globalThis.sqlite3ApiConfig || sqlite3ApiBootstrap2.defaultConfig) {
      if (sqlite3ApiBootstrap2.sqlite3) {
        (sqlite3ApiBootstrap2.sqlite3.config || console).warn("sqlite3ApiBootstrap() called multiple times.", "Config and external initializers are ignored on calls after the first.");
        return sqlite3ApiBootstrap2.sqlite3;
      }
      const nu = (...obj) => Object.assign(/* @__PURE__ */ Object.create(null), ...obj);
      const config = nu({
        exports: void 0,
        memory: void 0,
        bigIntEnabled: !!globalThis.BigInt64Array,
        debug: console.debug.bind(console),
        warn: console.warn.bind(console),
        error: console.error.bind(console),
        log: console.log.bind(console),
        wasmfsOpfsDir: "/opfs",
        /**
        useStdAlloc is just for testing allocator discrepancies. The
        docs guarantee that this is false in the canonical builds. For
        99% of purposes it doesn't matter which allocators we use, but
        it becomes significant with, e.g., sqlite3_deserialize() and
        certain wasm.xWrap.resultAdapter()s.
        */
        useStdAlloc: false
      }, apiConfig);
      Object.assign(config, {
        allocExportName: config.useStdAlloc ? "malloc" : "sqlite3_malloc",
        deallocExportName: config.useStdAlloc ? "free" : "sqlite3_free",
        reallocExportName: config.useStdAlloc ? "realloc" : "sqlite3_realloc"
      });
      [
        "exports",
        "memory",
        "functionTable",
        "wasmfsOpfsDir"
      ].forEach((k2) => {
        if ("function" === typeof config[k2]) config[k2] = config[k2]();
      });
      const capi = nu();
      const wasm = nu();
      const __rcStr = (rc) => {
        return capi.sqlite3_js_rc_str && capi.sqlite3_js_rc_str(rc) || "Unknown result code #" + rc;
      };
      const isInt32 = (n) => "number" === typeof n && n === (n | 0) && n <= 2147483647 && n >= -2147483648;
      class SQLite3Error extends Error {
        /**
        Constructs this object with a message depending on its arguments:
        
        If its first argument is an integer, it is assumed to be
        an SQLITE_... result code and it is passed to
        sqlite3.capi.sqlite3_js_rc_str() to stringify it.
        
        If called with exactly 2 arguments and the 2nd is an object,
        that object is treated as the 2nd argument to the parent
        constructor.
        
        The exception's message is created by concatenating its
        arguments with a space between each, except for the
        two-args-with-an-object form and that the first argument will
        get coerced to a string, as described above, if it's an
        integer.
        
        If passed an integer first argument, the error object's
        `resultCode` member will be set to the given integer value,
        else it will be set to capi.SQLITE_ERROR.
        */
        constructor(...args) {
          let rc;
          if (args.length) {
            if (isInt32(args[0])) {
              rc = args[0];
              if (1 === args.length) super(__rcStr(args[0]));
              else {
                const rcStr = __rcStr(rc);
                if ("object" === typeof args[1]) super(rcStr, args[1]);
                else {
                  args[0] = rcStr + ":";
                  super(args.join(" "));
                }
              }
            } else if (2 === args.length && "object" === typeof args[1]) super(...args);
            else super(args.join(" "));
          }
          this.resultCode = rc || capi.SQLITE_ERROR;
          this.name = "SQLite3Error";
        }
      }
      SQLite3Error.toss = (...args) => {
        throw new SQLite3Error(...args);
      };
      const toss3 = SQLite3Error.toss;
      if (config.wasmfsOpfsDir && !/^\/[^/]+$/.test(config.wasmfsOpfsDir)) toss3("config.wasmfsOpfsDir must be falsy or in the form '/dir-name'.");
      const bigIntFits64 = function f(b) {
        if (!f._max) {
          f._max = BigInt("0x7fffffffffffffff");
          f._min = ~f._max;
        }
        return b >= f._min && b <= f._max;
      };
      const bigIntFits32 = (b) => b >= -2147483647n - 1n && b <= 2147483647n;
      const bigIntFitsDouble = function f(b) {
        if (!f._min) {
          f._min = Number.MIN_SAFE_INTEGER;
          f._max = Number.MAX_SAFE_INTEGER;
        }
        return b >= f._min && b <= f._max;
      };
      const isTypedArray = (v2) => {
        return v2 && v2.constructor && isInt32(v2.constructor.BYTES_PER_ELEMENT) ? v2 : false;
      };
      const isBindableTypedArray = (v2) => v2 && (v2 instanceof Uint8Array || v2 instanceof Int8Array || v2 instanceof ArrayBuffer);
      const isSQLableTypedArray = (v2) => v2 && (v2 instanceof Uint8Array || v2 instanceof Int8Array || v2 instanceof ArrayBuffer);
      const affirmBindableTypedArray = (v2) => isBindableTypedArray(v2) || toss3("Value is not of a supported TypedArray type.");
      const flexibleString = function(v2) {
        if (isSQLableTypedArray(v2)) return wasm.typedArrayToString(v2 instanceof ArrayBuffer ? new Uint8Array(v2) : v2, 0, v2.length);
        else if (Array.isArray(v2)) return v2.join("");
        else if (wasm.isPtr(v2)) v2 = wasm.cstrToJs(v2);
        return v2;
      };
      class WasmAllocError extends Error {
        /**
        If called with 2 arguments and the 2nd one is an object, it
        behaves like the Error constructor, else it concatenates all
        arguments together with a single space between each to
        construct an error message string. As a special case, if
        called with no arguments then it uses a default error
        message.
        */
        constructor(...args) {
          if (2 === args.length && "object" === typeof args[1]) super(...args);
          else if (args.length) super(args.join(" "));
          else super("Allocation failed.");
          this.resultCode = capi.SQLITE_NOMEM;
          this.name = "WasmAllocError";
        }
      }
      WasmAllocError.toss = (...args) => {
        throw new WasmAllocError(...args);
      };
      Object.assign(capi, {
        /**
        sqlite3_bind_blob() works exactly like its C counterpart unless
        its 3rd argument is one of:
        
        - JS string: the 3rd argument is converted to a C string, the
        4th argument is ignored, and the C-string's length is used
        in its place.
        
        - Array: converted to a string as defined for "flexible
        strings" and then it's treated as a JS string.
        
        - Int8Array or Uint8Array: wasm.allocFromTypedArray() is used to
        conver the memory to the WASM heap. If the 4th argument is
        0 or greater, it is used as-is, otherwise the array's byteLength
        value is used. This is an exception to the C API's undefined
        behavior for a negative 4th argument, but results are undefined
        if the given 4th argument value is greater than the byteLength
        of the input array.
        
        - If it's an ArrayBuffer, it gets wrapped in a Uint8Array and
        treated as that type.
        
        In all of those cases, the final argument (destructor) is
        ignored and capi.SQLITE_WASM_DEALLOC is assumed.
        
        A 3rd argument of `null` is treated as if it were a WASM pointer
        of 0.
        
        If the 3rd argument is neither a WASM pointer nor one of the
        above-described types, capi.SQLITE_MISUSE is returned.
        
        The first argument may be either an `sqlite3_stmt*` WASM
        pointer or an sqlite3.oo1.Stmt instance.
        
        For consistency with the C API, it requires the same number of
        arguments. It returns capi.SQLITE_MISUSE if passed any other
        argument count.
        */
        sqlite3_bind_blob: void 0,
        /**
        sqlite3_bind_text() works exactly like its C counterpart unless
        its 3rd argument is one of:
        
        - JS string: the 3rd argument is converted to a C string, the
        4th argument is ignored, and the C-string's length is used
        in its place.
        
        - Array: converted to a string as defined for "flexible
        strings". The 4th argument is ignored and a value of -1
        is assumed.
        
        - Int8Array or Uint8Array: is assumed to contain UTF-8 text, is
        converted to a string. The 4th argument is ignored, replaced
        by the array's byteLength value.
        
        - If it's an ArrayBuffer, it gets wrapped in a Uint8Array and
        treated as that type.
        
        In each of those cases, the final argument (text destructor) is
        ignored and capi.SQLITE_WASM_DEALLOC is assumed.
        
        A 3rd argument of `null` is treated as if it were a WASM pointer
        of 0.
        
        If the 3rd argument is neither a WASM pointer nor one of the
        above-described types, capi.SQLITE_MISUSE is returned.
        
        The first argument may be either an `sqlite3_stmt*` WASM
        pointer or an sqlite3.oo1.Stmt instance.
        
        For consistency with the C API, it requires the same number of
        arguments. It returns capi.SQLITE_MISUSE if passed any other
        argument count.
        
        If client code needs to bind partial strings, it needs to
        either parcel the string up before passing it in here or it
        must pass in a WASM pointer for the 3rd argument and a valid
        4th-argument value, taking care not to pass a value which
        truncates a multi-byte UTF-8 character. When passing
        WASM-format strings, it is important that the final argument be
        valid or unexpected content can result, or WASM may crash if
        the application reads past the WASM heap bounds.
        */
        sqlite3_bind_text: void 0,
        /**
        sqlite3_create_function_v2() differs from its native
        counterpart only in the following ways:
        
        1) The fourth argument (`eTextRep`) argument must not specify
        any encoding other than sqlite3.SQLITE_UTF8. The JS API does not
        currently support any other encoding and likely never
        will. This function does not replace that argument on its own
        because it may contain other flags. As a special case, if
        the bottom 4 bits of that argument are 0, SQLITE_UTF8 is
        assumed.
        
        2) Any of the four final arguments may be either WASM pointers
        (assumed to be function pointers) or JS Functions. In the
        latter case, each gets bound to WASM using
        sqlite3.capi.wasm.installFunction() and that wrapper is passed
        on to the native implementation.
        
        For consistency with the C API, it requires the same number of
        arguments. It returns capi.SQLITE_MISUSE if passed any other
        argument count.
        
        The semantics of JS functions are:
        
        xFunc: is passed `(pCtx, ...values)`. Its return value becomes
        the new SQL function's result.
        
        xStep: is passed `(pCtx, ...values)`. Its return value is
        ignored.
        
        xFinal: is passed `(pCtx)`. Its return value becomes the new
        aggregate SQL function's result.
        
        xDestroy: is passed `(void*)`. Its return value is ignored. The
        pointer passed to it is the one from the 5th argument to
        sqlite3_create_function_v2().
        
        Note that:
        
        - `pCtx` in the above descriptions is a `sqlite3_context*`. At
        least 99 times out of a hundred, that initial argument will
        be irrelevant for JS UDF bindings, but it needs to be there
        so that the cases where it _is_ relevant, in particular with
        window and aggregate functions, have full access to the
        lower-level sqlite3 APIs.
        
        - When wrapping JS functions, the remaining arguments are passd
        to them as positional arguments, not as an array of
        arguments, because that allows callback definitions to be
        more JS-idiomatic than C-like. For example `(pCtx,a,b)=>a+b`
        is more intuitive and legible than
        `(pCtx,args)=>args[0]+args[1]`. For cases where an array of
        arguments would be more convenient, the callbacks simply need
        to be declared like `(pCtx,...args)=>{...}`, in which case
        `args` will be an array.
        
        - If a JS wrapper throws, it gets translated to
        sqlite3_result_error() or sqlite3_result_error_nomem(),
        depending on whether the exception is an
        sqlite3.WasmAllocError object or not.
        
        - When passing on WASM function pointers, arguments are _not_
        converted or reformulated. They are passed on as-is in raw
        pointer form using their native C signatures. Only JS
        functions passed in to this routine, and thus wrapped by this
        routine, get automatic conversions of arguments and result
        values. The routines which perform those conversions are
        exposed for client-side use as sqlite3_values_to_js(),
        sqlite3_result_js(), and sqlite3_result_error_js().
        
        For xFunc(), xStep(), and xFinal():
        
        - When called from SQL, arguments to the UDF, and its result,
        will be converted between JS and SQL with as much fidelity as
        is feasible, triggering an exception if a type conversion
        cannot be determined. Some freedom is afforded to numeric
        conversions due to friction between the JS and C worlds:
        integers which are larger than 32 bits may be treated as
        doubles or BigInts.
        
        If any JS-side bound functions throw, those exceptions are
        intercepted and converted to database-side errors with the
        exception of xDestroy(): any exception from it is ignored,
        possibly generating a console.error() message.  Destructors
        must not throw.
        
        Automatically-converted JS-to-WASM functions will be cleaned up
        either when (A) this function is called again with the same
        name, arity, and encoding, but null/0 values for the functions,
        or (B) when pDb is passed to sqlite3_close_v2(). If this factor
        is relevant for a given client, they can create WASM-bound JS
        functions themselves, hold on to their pointers, and pass the
        pointers in to here. Later on, they can free those pointers
        (using `wasm.uninstallFunction()` or equivalent).
        
        C reference: https://sqlite.org/c3ref/create_function.html
        
        Maintenance reminder: the ability to add new
        WASM-accessible functions to the runtime requires that the
        WASM build is compiled with emcc's `-sALLOW_TABLE_GROWTH`
        flag.
        */
        sqlite3_create_function_v2: (pDb2, funcName, nArg, eTextRep, pApp, xFunc, xStep, xFinal, xDestroy) => {
        },
        /**
        Equivalent to passing the same arguments to
        sqlite3_create_function_v2(), with 0 as the final argument.
        */
        sqlite3_create_function: (pDb2, funcName, nArg, eTextRep, pApp, xFunc, xStep, xFinal) => {
        },
        /**
        The sqlite3_create_window_function() JS wrapper differs from
        its native implementation in the exact same way that
        sqlite3_create_function_v2() does. The additional function,
        xInverse(), is treated identically to xStep() by the wrapping
        layer.
        */
        sqlite3_create_window_function: (pDb2, funcName, nArg, eTextRep, pApp, xStep, xFinal, xValue, xInverse, xDestroy) => {
        },
        /**
        The sqlite3_prepare_v3() binding handles two different uses
        with differing JS/WASM semantics:
        
        1) sqlite3_prepare_v3(pDb, sqlString, -1, prepFlags, ppStmt , null)
        
        2) sqlite3_prepare_v3(pDb, sqlPointer, sqlByteLen, prepFlags, ppStmt, sqlPointerToPointer)
        
        The SQL length argument (the 3rd argument) must, for usage (1),
        always be negative because it must be a byte length and that
        value is expensive to calculate from JS (where only the
        character length of strings is readily available). It is
        retained in this API's interface for code/documentation
        compatibility reasons but is currently _always_ ignored. With
        usage (2), the 3rd argument is used as-is but is is still
        critical that the C-style input string (2nd argument) be
        terminated with a 0 byte.
        
        In usage (1), the 2nd argument must be of type string,
        Uint8Array, Int8Array, or ArrayBuffer (all of which are assumed
        to hold SQL). If it is, this function assumes case (1) and
        calls the underyling C function with the equivalent of:
        
        (pDb, sqlAsString, -1, prepFlags, ppStmt, null)
        
        The `pzTail` argument is ignored in this case because its
        result is meaningless when a string-type value is passed
        through: the string goes through another level of internal
        conversion for WASM's sake and the result pointer would refer
        to that transient conversion's memory, not the passed-in
        string.
        
        If the sql argument is not a string, it must be a _pointer_ to
        a NUL-terminated string which was allocated in the WASM memory
        (e.g. using capi.wasm.alloc() or equivalent). In that case,
        the final argument may be 0/null/undefined or must be a pointer
        to which the "tail" of the compiled SQL is written, as
        documented for the C-side sqlite3_prepare_v3().
        
        In case (2), the underlying C function is called with the
        equivalent of:
        
        (pDb, sqlAsPointer, sqlByteLen, prepFlags, ppStmt, pzTail)
        
        It returns its result and compiled statement as documented in
        the C API. Fetching the output pointers (5th and 6th
        parameters) requires using `capi.wasm.peek()` (or
        equivalent) and the `pzTail` will point to an address relative to
        the `sqlAsPointer` value.
        
        If passed an invalid 2nd argument type, this function will
        return SQLITE_MISUSE and sqlite3_errmsg() will contain a string
        describing the problem.
        
        Side-note: if given an empty string, or one which contains only
        comments or an empty SQL expression, 0 is returned but the result
        output pointer will be NULL.
        */
        sqlite3_prepare_v3: (dbPtr, sql, sqlByteLen, prepFlags, stmtPtrPtr, strPtrPtr) => {
        },
        /**
        Equivalent to calling sqlite3_prapare_v3() with 0 as its 4th argument.
        */
        sqlite3_prepare_v2: (dbPtr, sql, sqlByteLen, stmtPtrPtr, strPtrPtr) => {
        },
        /**
        This binding enables the callback argument to be a JavaScript.
        
        If the callback is a function, then for the duration of the
        sqlite3_exec() call, it installs a WASM-bound function which
        acts as a proxy for the given callback. That proxy will also
        perform a conversion of the callback's arguments from
        `(char**)` to JS arrays of strings. However, for API
        consistency's sake it will still honor the C-level callback
        parameter order and will call it like:
        
        `callback(pVoid, colCount, listOfValues, listOfColNames)`
        
        If the callback is not a JS function then this binding performs
        no translation of the callback, but the sql argument is still
        converted to a WASM string for the call using the
        "string:flexible" argument converter.
        */
        sqlite3_exec: (pDb2, sql, callback, pVoid, pErrMsg) => {
        },
        /**
        If passed a single argument which appears to be a byte-oriented
        TypedArray (Int8Array or Uint8Array), this function treats that
        TypedArray as an output target, fetches `theArray.byteLength`
        bytes of randomness, and populates the whole array with it. As
        a special case, if the array's length is 0, this function
        behaves as if it were passed (0,0). When called this way, it
        returns its argument, else it returns the `undefined` value.
        
        If called with any other arguments, they are passed on as-is
        to the C API. Results are undefined if passed any incompatible
        values.
        */
        sqlite3_randomness: (n, outPtr) => {
        }
      });
      const util = {
        affirmBindableTypedArray,
        flexibleString,
        bigIntFits32,
        bigIntFits64,
        bigIntFitsDouble,
        isBindableTypedArray,
        isInt32,
        isSQLableTypedArray,
        isTypedArray,
        isUIThread: () => globalThis.window === globalThis && !!globalThis.document,
        toss: function(...args) {
          throw new Error(args.join(" "));
        },
        toss3,
        typedArrayPart: wasm.typedArrayPart,
        nu,
        assert: function(arg, msg) {
          if (!arg) util.toss("Assertion failed:", msg);
        },
        /**
        Given a byte array or ArrayBuffer, this function throws if the
        lead bytes of that buffer do not hold a SQLite3 database header,
        else it returns without side effects.
        
        Added in 3.44. As of 3.54 in SEE builds it performs only a
        rudimentary length check and does not fail for invalid header
        bytes, under the assumption that the input may be an encrypted
        db. We cannot unambiguously distinguish an encrypted db from
        garbage bytes.
        */
        affirmDbHeader: function(bytes) {
          if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
          const header = "SQLite format 3";
          if (15 > bytes.byteLength) toss3("Input does not contain an SQLite3 database header.");
          for (let i = 0; i < 15; ++i) if (header.charCodeAt(i) !== bytes[i]) toss3("Input does not contain an SQLite3 database header.");
        },
        /**
        Given a byte array or ArrayBuffer, this function throws if the
        database does not, at a cursory glance, appear to be an SQLite3
        database. It only examines the size and header, but further
        checks may be added in the future.
        
        Added in 3.44. See notes in affirmDbHeader() regarding SEE
        builds.
        */
        affirmIsDb: function(bytes) {
          if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
          const n = bytes.byteLength;
          if (n < 512 || n % 512 !== 0) toss3("Byte array size", n, "is invalid for an SQLite3 db.");
          util.affirmDbHeader(bytes);
        }
      };
      Object.assign(wasm, {
        /**
        The symbols exported by the WASM environment.
        */
        exports: config.exports || toss3("Missing API config.exports (WASM module exports)."),
        /**
        When Emscripten compiles with `-sIMPORTED_MEMORY`, it
        initializes the heap and imports it into wasm, as opposed to
        the other way around. In this case, the memory is not available
        via this.exports.memory so the client must pass it in via
        config.memory.
        */
        memory: config.memory || config.exports["memory"] || toss3("API config object requires a WebAssembly.Memory object", "in either config.exports.memory (exported)", "or config.memory (imported)."),
        /**
        The WASM pointer size. If set then it MUST be one of 4 or 8 and
        it MUST correspond to the WASM environment's pointer size. We
        figure out the size by calling some un-JS-wrapped WASM function
        which returns a pointer-type value. If that value is a BigInt,
        it's 64-bit, else it's 32-bit. The pieces which populate
        sqlite3.wasm (whwasmutil.js) can figure this out _if_ they can
        allocate, but we have a chicken/egg situation there which makes
        it illegal for that code to invoke wasm.dealloc() at the time
        it would be needed. So we need to configure it ahead of time
        (here) instead.
        */
        pointerSize: "number" === typeof config.exports.sqlite3_libversion() ? 4 : 8,
        /**
        True if BigInt support was enabled via (e.g.) the
        Emscripten -sWASM_BIGINT flag, else false. When
        enabled, certain 64-bit sqlite3 APIs are enabled which
        are not otherwise enabled due to JS/WASM int64
        impedance mismatches.
        */
        bigIntEnabled: !!config.bigIntEnabled,
        /**
        WebAssembly.Table object holding the indirect function call
        table. Defaults to exports.__indirect_function_table.
        */
        functionTable: config.functionTable,
        /**
        The API's primary point of access to the WASM-side memory
        allocator.  Works like sqlite3_malloc() but throws a
        WasmAllocError if allocation fails. It is important that any
        code which might pass through the sqlite3 C API NOT throw and
        must instead return SQLITE_NOMEM (or equivalent, depending on
        the context).
        
        Very few cases in the sqlite3 JS APIs can result in
        client-defined functions propagating exceptions via the C-style
        API. Most notably, this applies to WASM-bound JS functions
        which are created directly by clients and passed on _as WASM
        function pointers_ to functions such as
        sqlite3_create_function_v2(). Such bindings created
        transparently by this API will automatically use wrappers which
        catch exceptions and convert them to appropriate error codes.
        
        For cases where non-throwing allocation is required, use
        this.alloc.impl(), which is the unadulterated WASM-exported
        counterpart of this wrapper.
        
        Design note: this function is not named "malloc" primarily
        because Emscripten uses that name and we wanted to avoid any
        confusion early on in this code's development, when it still
        had close ties to Emscripten's glue code.
        */
        alloc: void 0,
        /**
        Rarely necessary in JS code, this routine works like
        sqlite3_realloc(M,N), where M is either NULL or a pointer
        obtained from this function or this.alloc() and N is the number
        of bytes to reallocate the block to. Returns a pointer to the
        reallocated block or 0 if allocation fails.
        
        If M is NULL and N is positive, this behaves like
        this.alloc(N). If N is 0, it behaves like this.dealloc().
        Results are undefined if N is negative (sqlite3_realloc()
        treats that as 0, but if this code is built with a different
        allocator it may misbehave with negative values).
        
        Like this.alloc.impl(), this.realloc.impl() is a direct binding
        to the underlying realloc() implementation which does not throw
        exceptions, instead returning 0 (or 0n) on allocation error.
        */
        realloc: void 0,
        /**
        The API's primary point of access to the WASM-side memory
        deallocator. Works like sqlite3_free().
        
        Design note: this function is not named "free" for the same
        reason that this.alloc() is not called this.malloc().
        */
        dealloc: void 0
      });
      wasm.allocFromTypedArray = function(srcTypedArray) {
        if (srcTypedArray instanceof ArrayBuffer) srcTypedArray = new Uint8Array(srcTypedArray);
        affirmBindableTypedArray(srcTypedArray);
        const pRet = wasm.alloc(srcTypedArray.byteLength || 1);
        wasm.heapForSize(srcTypedArray.constructor).set(srcTypedArray.byteLength ? srcTypedArray : [0], Number(pRet));
        return pRet;
      };
      {
        const keyAlloc = config.allocExportName, keyDealloc = config.deallocExportName, keyRealloc = config.reallocExportName;
        for (const key of [
          keyAlloc,
          keyDealloc,
          keyRealloc
        ]) if (!(wasm.exports[key] instanceof Function)) toss3("Missing required exports[", key, "] function.");
        wasm.alloc = function f(n) {
          return f.impl(n) || WasmAllocError.toss("Failed to allocate", n, " bytes.");
        };
        wasm.alloc.impl = wasm.exports[keyAlloc];
        wasm.realloc = function f(m, n) {
          const m2 = f.impl(wasm.ptr.coerce(m), n);
          return n ? m2 || WasmAllocError.toss("Failed to reallocate", n, " bytes.") : wasm.ptr.null;
        };
        wasm.realloc.impl = wasm.exports[keyRealloc];
        wasm.dealloc = function f(m) {
          f.impl(wasm.ptr.coerce(m));
        };
        wasm.dealloc.impl = wasm.exports[keyDealloc];
      }
      wasm.compileOptionUsed = function f(optName) {
        if (!arguments.length) {
          if (f._result) return f._result;
          else if (!f._opt) {
            f._rx = /^([^=]+)=(.+)/;
            f._rxInt = /^-?\d+$/;
            f._opt = function(opt, rv) {
              const m = f._rx.exec(opt);
              rv[0] = m ? m[1] : opt;
              rv[1] = m ? f._rxInt.test(m[2]) ? +m[2] : m[2] : true;
            };
          }
          const rc = nu(), ov = [0, 0];
          let i = 0, k2;
          while (k2 = capi.sqlite3_compileoption_get(i++)) {
            f._opt(k2, ov);
            rc[ov[0]] = ov[1];
          }
          return f._result = rc;
        } else if (Array.isArray(optName)) {
          const rc = nu();
          optName.forEach((v2) => {
            rc[v2] = capi.sqlite3_compileoption_used(v2);
          });
          return rc;
        } else if ("object" === typeof optName) {
          Object.keys(optName).forEach((k2) => {
            optName[k2] = capi.sqlite3_compileoption_used(k2);
          });
          return optName;
        }
        return "string" === typeof optName ? !!capi.sqlite3_compileoption_used(optName) : false;
      };
      wasm.pstack = nu({
        /**
        Sets the current pstack position to the given pointer. Results
        are undefined if the passed-in value did not come from
        this.pointer.
        
        In debug builds this may trigger an assert() in the WASM
        environment if passed an illegal value.
        */
        restore: wasm.exports.sqlite3__wasm_pstack_restore,
        /**
        Attempts to allocate the given number of bytes from the
        pstack. On success, it zeroes out a block of memory of the
        given size, adjusts the pstack pointer, and returns a pointer
        to the memory. On error, throws a WasmAllocError. The
        memory must eventually be released using restore().
        
        If n is a string, it must be a WASM "IR" value in the set
        accepted by wasm.sizeofIR(), which is mapped to the size of
        that data type. If passed a string not in that set, it throws a
        WasmAllocError.
        
        This method always adjusts the given value to be a multiple
        of 8 bytes because failing to do so can lead to incorrect
        results when reading and writing 64-bit values from/to the WASM
        heap. Similarly, the returned address is always 8-byte aligned.
        */
        alloc: function(n) {
          if ("string" === typeof n && !(n = wasm.sizeofIR(n))) WasmAllocError.toss("Invalid value for pstack.alloc(", arguments[0], ")");
          return wasm.exports.sqlite3__wasm_pstack_alloc(n) || WasmAllocError.toss("Could not allocate", n, "bytes from the pstack.");
        },
        /**
        alloc()'s n chunks, each sz bytes, as a single memory block and
        returns the addresses as an array of n element, each holding
        the address of one chunk.
        
        sz may optionally be an IR string accepted by wasm.sizeofIR().
        
        Throws a WasmAllocError if allocation fails.
        
        Example:
        
        ```
        const [p1, p2, p3] = wasm.pstack.allocChunks(3, wasm.ptr.size);
        ```
        */
        allocChunks: function(n, sz) {
          if ("string" === typeof sz && !(sz = wasm.sizeofIR(sz))) WasmAllocError.toss("Invalid size value for allocChunks(", arguments[1], ")");
          const mem = wasm.pstack.alloc(n * sz);
          const rc = [mem];
          let i = 1, offset = sz;
          for (; i < n; ++i, offset += sz) rc.push(wasm.ptr.add(mem, offset));
          return rc;
        },
        /**
        A convenience wrapper for allocChunks() which sizes each chunk
        as either 8 bytes (safePtrSize is truthy) or wasm.ptr.size (if
        safePtrSize is falsy).
        
        How it returns its result differs depending on its first
        argument: if it's 1, it returns a single pointer value. If it's
        more than 1, it returns the same as allocChunks().
        
        When a returned pointer will refer to a 64-bit value, e.g. a
        double or int64, and that value must be written or fetched,
        e.g. using wasm.poke() or wasm.peek(), it is
        important that the pointer in question be aligned to an 8-byte
        boundary or else it will not be fetched or written properly and
        will corrupt or read neighboring memory.
        
        However, when all pointers involved point to "small" data, it
        is safe to pass a falsy value to save a tiny bit of memory.
        */
        allocPtr: (n = 1, safePtrSize = true) => {
          return 1 === n ? wasm.pstack.alloc(safePtrSize ? 8 : wasm.ptr.size) : wasm.pstack.allocChunks(n, safePtrSize ? 8 : wasm.ptr.size);
        },
        /**
        Records the current pstack position, calls the given function,
        passing it the sqlite3 object, then restores the pstack
        regardless of whether the function throws. Returns the result
        of the call or propagates an exception on error.
        
        Added in 3.44.
        */
        call: function(f) {
          const stackPos = wasm.pstack.pointer;
          try {
            return f(sqlite3);
          } finally {
            wasm.pstack.restore(stackPos);
          }
        }
      });
      Object.defineProperties(wasm.pstack, {
        /**
        Resolves to the current pstack position pointer either as a
        Number (32-bit WASM) or BigInt (64-bit WASM). This value is
        intended _only_ to be saved for passing to restore(). Writing
        to this memory, without first reserving it via
        wasm.pstack.alloc() and friends, leads to undefined results.
        */
        pointer: {
          configurable: false,
          iterable: true,
          writeable: false,
          get: wasm.exports.sqlite3__wasm_pstack_ptr
        },
        /**
        Resolves to the total number of bytes available in the pstack
        allocator, including any space which is currently
        allocated. This value is a compile-time constant.
        */
        quota: {
          configurable: false,
          iterable: true,
          writeable: false,
          get: wasm.exports.sqlite3__wasm_pstack_quota
        },
        /**
        Resolves to the number of bytes remaining in the pstack
        allocator.
        */
        remaining: {
          configurable: false,
          iterable: true,
          writeable: false,
          get: wasm.exports.sqlite3__wasm_pstack_remaining
        }
      });
      capi.sqlite3_randomness = (...args) => {
        if (1 === args.length && util.isTypedArray(args[0]) && 1 === args[0].BYTES_PER_ELEMENT) {
          const ta = args[0];
          if (0 === ta.byteLength) {
            wasm.exports.sqlite3_randomness(0, wasm.ptr.null);
            return ta;
          }
          const stack = wasm.pstack.pointer;
          try {
            let n = ta.byteLength, offset = 0;
            const r = wasm.exports.sqlite3_randomness;
            const heap = wasm.heap8u();
            const nAlloc = n < 512 ? n : 512;
            const ptr = wasm.pstack.alloc(nAlloc);
            do {
              const j = n > nAlloc ? nAlloc : n;
              r(j, ptr);
              ta.set(wasm.typedArrayPart(heap, ptr, wasm.ptr.add(ptr, j)), offset);
              n -= j;
              offset += j;
            } while (n > 0);
          } catch (e) {
            config.error("Highly unexpected (and ignored!) exception in sqlite3_randomness():", e);
          } finally {
            wasm.pstack.restore(stack);
          }
          return ta;
        }
        wasm.exports.sqlite3_randomness(...args);
      };
      capi.sqlite3_wasmfs_opfs_dir = function() {
        if (void 0 !== this.dir) return this.dir;
        const pdir = config.wasmfsOpfsDir;
        if (!pdir || !globalThis.FileSystemHandle || !globalThis.FileSystemDirectoryHandle || !globalThis.FileSystemFileHandle || !wasm.exports.sqlite3__wasm_init_wasmfs) return this.dir = "";
        try {
          if (pdir && 0 === wasm.xCallWrapped("sqlite3__wasm_init_wasmfs", "i32", ["string"], pdir)) return this.dir = pdir;
          else return this.dir = "";
        } catch (e) {
          return this.dir = "";
        }
      }.bind(nu());
      capi.sqlite3_wasmfs_filename_is_persistent = function(name) {
        const p = capi.sqlite3_wasmfs_opfs_dir();
        return p && name ? name.startsWith(p + "/") : false;
      };
      capi.sqlite3_js_db_uses_vfs = function(pDb2, vfsName, dbName = 0) {
        try {
          const pK = capi.sqlite3_vfs_find(vfsName);
          if (!pK) return false;
          else if (!pDb2) return pK === capi.sqlite3_vfs_find(0) ? pK : false;
          else return pK === capi.sqlite3_js_db_vfs(pDb2, dbName) ? pK : false;
        } catch (e) {
          return false;
        }
      };
      capi.sqlite3_js_vfs_list = function() {
        const rc = [];
        let pVfs = capi.sqlite3_vfs_find(wasm.ptr.null);
        while (pVfs) {
          const oVfs = new capi.sqlite3_vfs(pVfs);
          rc.push(wasm.cstrToJs(oVfs.$zName));
          pVfs = oVfs.$pNext;
          oVfs.dispose();
        }
        return rc;
      };
      capi.sqlite3_js_db_export = function(pDb2, schema = 0) {
        pDb2 = wasm.xWrap.testConvertArg("sqlite3*", pDb2);
        if (!pDb2) toss3("Invalid sqlite3* argument.");
        if (!wasm.bigIntEnabled) toss3("BigInt support is not enabled.");
        const scope = wasm.scopedAllocPush();
        let pOut;
        try {
          const pSize = wasm.scopedAlloc(8 + wasm.ptr.size);
          const ppOut = wasm.ptr.add(pSize, 8);
          const zSchema = schema ? wasm.isPtr(schema) ? schema : wasm.scopedAllocCString("" + schema) : wasm.ptr.null;
          let rc = wasm.exports.sqlite3__wasm_db_serialize(pDb2, zSchema, ppOut, pSize, 0);
          if (rc) toss3("Database serialization failed with code", sqlite3.capi.sqlite3_js_rc_str(rc));
          pOut = wasm.peekPtr(ppOut);
          const nOut = wasm.peek(pSize, "i64");
          rc = nOut ? wasm.heap8u().slice(Number(pOut), Number(pOut) + Number(nOut)) : /* @__PURE__ */ new Uint8Array();
          return rc;
        } finally {
          if (pOut) wasm.exports.sqlite3_free(pOut);
          wasm.scopedAllocPop(scope);
        }
      };
      capi.sqlite3_js_db_vfs = (dbPointer, dbName = wasm.ptr.null) => util.sqlite3__wasm_db_vfs(dbPointer, dbName);
      capi.sqlite3_js_aggregate_context = (pCtx, n) => {
        return capi.sqlite3_aggregate_context(pCtx, n) || (n ? WasmAllocError.toss("Cannot allocate", n, "bytes for sqlite3_aggregate_context()") : 0);
      };
      capi.sqlite3_js_posix_create_file = function(filename, data, dataLen) {
        let pData;
        if (data && wasm.isPtr(data)) pData = data;
        else if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
          pData = wasm.allocFromTypedArray(data);
          if (arguments.length < 3 || !util.isInt32(dataLen) || dataLen < 0) dataLen = data.byteLength;
        } else SQLite3Error.toss("Invalid 2nd argument for sqlite3_js_posix_create_file().");
        try {
          if (!util.isInt32(dataLen) || dataLen < 0) SQLite3Error.toss("Invalid 3rd argument for sqlite3_js_posix_create_file().");
          const rc = util.sqlite3__wasm_posix_create_file(filename, pData, dataLen);
          if (rc) SQLite3Error.toss("Creation of file failed with sqlite3 result code", capi.sqlite3_js_rc_str(rc));
        } finally {
          if (pData && pData !== data) wasm.dealloc(pData);
        }
      };
      capi.sqlite3_js_vfs_create_file = function(vfs, filename, data, dataLen) {
        config.warn("sqlite3_js_vfs_create_file() is deprecated and", "should be avoided because it can lead to C-level crashes.", "See its documentation for alternatives.");
        let pData;
        if (data) {
          if (wasm.isPtr(data)) pData = data;
          else {
            if (data instanceof ArrayBuffer) data = new Uint8Array(data);
            if (data instanceof Uint8Array) {
              pData = wasm.allocFromTypedArray(data);
              if (arguments.length < 4 || !util.isInt32(dataLen) || dataLen < 0) dataLen = data.byteLength;
            } else SQLite3Error.toss("Invalid 3rd argument type for sqlite3_js_vfs_create_file().");
          }
        } else pData = 0;
        if (!util.isInt32(dataLen) || dataLen < 0) {
          if (pData && pData !== data) wasm.dealloc(pData);
          SQLite3Error.toss("Invalid 4th argument for sqlite3_js_vfs_create_file().");
        }
        try {
          const rc = util.sqlite3__wasm_vfs_create_file(vfs, filename, pData, dataLen);
          if (rc) SQLite3Error.toss("Creation of file failed with sqlite3 result code", capi.sqlite3_js_rc_str(rc));
        } finally {
          if (pData && pData !== data) wasm.dealloc(pData);
        }
      };
      capi.sqlite3_js_sql_to_string = (sql) => {
        if ("string" === typeof sql) return sql;
        const x = flexibleString(v);
        return x === v ? void 0 : x;
      };
      capi.sqlite3_db_config = function(pDb2, op, ...args) {
        switch (op) {
          case capi.SQLITE_DBCONFIG_ENABLE_FKEY:
          case capi.SQLITE_DBCONFIG_ENABLE_TRIGGER:
          case capi.SQLITE_DBCONFIG_ENABLE_FTS3_TOKENIZER:
          case capi.SQLITE_DBCONFIG_ENABLE_LOAD_EXTENSION:
          case capi.SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE:
          case capi.SQLITE_DBCONFIG_ENABLE_QPSG:
          case capi.SQLITE_DBCONFIG_TRIGGER_EQP:
          case capi.SQLITE_DBCONFIG_RESET_DATABASE:
          case capi.SQLITE_DBCONFIG_DEFENSIVE:
          case capi.SQLITE_DBCONFIG_WRITABLE_SCHEMA:
          case capi.SQLITE_DBCONFIG_LEGACY_ALTER_TABLE:
          case capi.SQLITE_DBCONFIG_DQS_DML:
          case capi.SQLITE_DBCONFIG_DQS_DDL:
          case capi.SQLITE_DBCONFIG_ENABLE_VIEW:
          case capi.SQLITE_DBCONFIG_LEGACY_FILE_FORMAT:
          case capi.SQLITE_DBCONFIG_TRUSTED_SCHEMA:
          case capi.SQLITE_DBCONFIG_STMT_SCANSTATUS:
          case capi.SQLITE_DBCONFIG_REVERSE_SCANORDER:
          case capi.SQLITE_DBCONFIG_ENABLE_ATTACH_CREATE:
          case capi.SQLITE_DBCONFIG_ENABLE_ATTACH_WRITE:
          case capi.SQLITE_DBCONFIG_ENABLE_COMMENTS:
          case capi.SQLITE_DBCONFIG_FP_DIGITS:
            if (!this.ip) this.ip = wasm.xWrap("sqlite3__wasm_db_config_ip", "int", [
              "sqlite3*",
              "int",
              "int",
              "*"
            ]);
            return this.ip(pDb2, op, args[0], args[1] || 0);
          case capi.SQLITE_DBCONFIG_LOOKASIDE:
            if (!this.pii) this.pii = wasm.xWrap("sqlite3__wasm_db_config_pii", "int", [
              "sqlite3*",
              "int",
              "*",
              "int",
              "int"
            ]);
            return this.pii(pDb2, op, args[0], args[1], args[2]);
          case capi.SQLITE_DBCONFIG_MAINDBNAME:
            if (!this.s) this.s = wasm.xWrap("sqlite3__wasm_db_config_s", "int", [
              "sqlite3*",
              "int",
              "string:static"
            ]);
            return this.s(pDb2, op, args[0]);
          default:
            return capi.SQLITE_MISUSE;
        }
      }.bind(nu());
      capi.sqlite3_value_to_js = function(pVal, throwIfCannotConvert = true) {
        let arg;
        const valType = capi.sqlite3_value_type(pVal);
        switch (valType) {
          case capi.SQLITE_INTEGER:
            if (wasm.bigIntEnabled) {
              arg = capi.sqlite3_value_int64(pVal);
              if (util.bigIntFitsDouble(arg)) arg = Number(arg);
            } else arg = capi.sqlite3_value_double(pVal);
            break;
          case capi.SQLITE_FLOAT:
            arg = capi.sqlite3_value_double(pVal);
            break;
          case capi.SQLITE_TEXT:
            arg = capi.sqlite3_value_text(pVal);
            break;
          case capi.SQLITE_BLOB: {
            const n = capi.sqlite3_value_bytes(pVal);
            const pBlob = capi.sqlite3_value_blob(pVal);
            if (n && !pBlob) sqlite3.WasmAllocError.toss("Cannot allocate memory for blob argument of", n, "byte(s)");
            arg = n ? wasm.heap8u().slice(Number(pBlob), Number(pBlob) + Number(n)) : null;
            break;
          }
          case capi.SQLITE_NULL:
            arg = null;
            break;
          default:
            if (throwIfCannotConvert) toss3(capi.SQLITE_MISMATCH, "Unhandled sqlite3_value_type():", valType);
            arg = void 0;
        }
        return arg;
      };
      capi.sqlite3_values_to_js = function(argc, pArgv, throwIfCannotConvert = true) {
        let i;
        const tgt = [];
        for (i = 0; i < argc; ++i)
          tgt.push(capi.sqlite3_value_to_js(wasm.peekPtr(wasm.ptr.add(pArgv, wasm.ptr.size * i)), throwIfCannotConvert));
        return tgt;
      };
      capi.sqlite3_result_error_js = function(pCtx, e) {
        if (e instanceof WasmAllocError) capi.sqlite3_result_error_nomem(pCtx);
        else capi.sqlite3_result_error(pCtx, "" + e, -1);
      };
      capi.sqlite3_result_js = function(pCtx, val) {
        if (val instanceof Error) {
          capi.sqlite3_result_error_js(pCtx, val);
          return;
        }
        try {
          switch (typeof val) {
            case "undefined":
              break;
            case "boolean":
              capi.sqlite3_result_int(pCtx, val ? 1 : 0);
              break;
            case "bigint":
              if (util.bigIntFits32(val)) capi.sqlite3_result_int(pCtx, Number(val));
              else if (util.bigIntFitsDouble(val)) capi.sqlite3_result_double(pCtx, Number(val));
              else if (wasm.bigIntEnabled) {
                if (util.bigIntFits64(val)) capi.sqlite3_result_int64(pCtx, val);
                else toss3("BigInt value", val.toString(), "is too BigInt for int64.");
              } else toss3("BigInt value", val.toString(), "is too BigInt.");
              break;
            case "number": {
              let f;
              if (util.isInt32(val)) f = capi.sqlite3_result_int;
              else if (wasm.bigIntEnabled && Number.isInteger(val) && util.bigIntFits64(BigInt(val))) f = capi.sqlite3_result_int64;
              else f = capi.sqlite3_result_double;
              f(pCtx, val);
              break;
            }
            case "string": {
              const [p, n] = wasm.allocCString(val, true);
              capi.sqlite3_result_text(pCtx, p, n, capi.SQLITE_WASM_DEALLOC);
              break;
            }
            case "object":
              if (null === val) {
                capi.sqlite3_result_null(pCtx);
                break;
              } else if (util.isBindableTypedArray(val)) {
                const pBlob = wasm.allocFromTypedArray(val);
                capi.sqlite3_result_blob(pCtx, pBlob, val.byteLength, capi.SQLITE_WASM_DEALLOC);
                break;
              }
            default:
              toss3("Don't not how to handle this UDF result value:", typeof val, val);
          }
        } catch (e) {
          capi.sqlite3_result_error_js(pCtx, e);
        }
      };
      capi.sqlite3_column_js = function(pStmt, iCol, throwIfCannotConvert = true) {
        const v2 = capi.sqlite3_column_value(pStmt, iCol);
        return 0 === v2 ? void 0 : capi.sqlite3_value_to_js(v2, throwIfCannotConvert);
      };
      {
        const __newOldValue = function(pObj, iCol, impl) {
          impl = capi[impl];
          if (!this.ptr) this.ptr = wasm.allocPtr();
          else wasm.pokePtr(this.ptr, 0);
          const rc = impl(pObj, iCol, this.ptr);
          if (rc) return SQLite3Error.toss(rc, arguments[2] + "() failed with code " + rc);
          const pv = wasm.peekPtr(this.ptr);
          return pv ? capi.sqlite3_value_to_js(pv, true) : void 0;
        }.bind(nu());
        capi.sqlite3_preupdate_new_js = (pDb2, iCol) => __newOldValue(pDb2, iCol, "sqlite3_preupdate_new");
        capi.sqlite3_preupdate_old_js = (pDb2, iCol) => __newOldValue(pDb2, iCol, "sqlite3_preupdate_old");
        capi.sqlite3changeset_new_js = (pChangesetIter, iCol) => __newOldValue(pChangesetIter, iCol, "sqlite3changeset_new");
        capi.sqlite3changeset_old_js = (pChangesetIter, iCol) => __newOldValue(pChangesetIter, iCol, "sqlite3changeset_old");
      }
      capi.sqlite3_js_retry_busy = function(maxTimes, callback, beforeRetry) {
        for (let n = 1; n <= maxTimes; ++n) try {
          if (beforeRetry && n > 1) beforeRetry(n);
          const rc = callback();
          if (capi.SQLITE_BUSY === rc) {
            if (n === maxTimes) throw new SQLite3Error(rc, [
              "sqlite3_js_retry_busy() max retry attempts (",
              maxTimes,
              ") reached."
            ].join(""));
            continue;
          }
          return rc;
        } catch (e) {
          if (n < maxTimes && e instanceof SQLite3Error && e.resultCode === capi.SQLITE_BUSY) continue;
          throw e;
        }
      };
      const sqlite3 = {
        WasmAllocError,
        SQLite3Error,
        capi,
        util,
        wasm,
        config,
        /**
        Holds the version info of the sqlite3 source tree from which
        the generated sqlite3-api.js gets built. Its version may well
        differ from that reported by sqlite3_libversion(), but that
        should be considered a source file mismatch, as the JS and WASM
        files are intended to be built and distributed together.
        
        This object is initially a placeholder which gets replaced by a
        build-generated object.
        */
        version: nu(),
        /**
        The library reserves the 'client' property for client-side use
        and promises to never define a property with this name nor to
        ever rely on specific contents of it. It makes no such guarantees
        for other properties.
        */
        client: void 0,
        /**
        This function is not part of the public interface, but a
        piece of internal bootstrapping infrastructure.
        
        Performs any optional asynchronous library-level initialization
        which might be required. This function returns a Promise which
        resolves to the sqlite3 namespace object. Any error in the
        async init will be fatal to the init as a whole, but init
        routines are themselves welcome to install dummy catch()
        handlers which are not fatal if their failure should be
        considered non-fatal.
        
        Ideally this function is called as part of the Promise chain
        which handles the loading and bootstrapping of the API.  If not
        then it must be called by client-level code, which must not use
        the library until the returned Promise resolves.
        
        If called multiple times it will return the same Promise on
        subsequent calls. The current build setup precludes that
        possibility, so it's only a hypothetical problem if/when this
        function ever needs to be invoked by clients.
        
        In Emscripten-based builds, this function is called
        automatically and deleted from this object.
        */
        asyncPostInit: async function ff() {
          if (ff.isReady instanceof Promise) return ff.isReady;
          let lia = this.initializersAsync;
          delete this.initializersAsync;
          const postInit = async () => {
            if (!sqlite3.__isUnderTest) {
              delete sqlite3.util;
              delete sqlite3.StructBinder;
              delete sqlite3.opfs;
            }
            return sqlite3;
          };
          const catcher = (e) => {
            config.error("an async sqlite3 initializer failed:", e);
            throw e;
          };
          if (!lia || !lia.length) return ff.isReady = postInit().catch(catcher);
          lia = lia.map((f) => {
            return f instanceof Function ? async (x) => f(sqlite3) : f;
          });
          lia.push(postInit);
          let p = Promise.resolve(sqlite3);
          while (lia.length) p = p.then(lia.shift());
          return ff.isReady = p.catch(catcher);
        }.bind(sqlite3ApiBootstrap2),
        /**
        scriptInfo holds information about the currenty-loading script
        so that we can locate the WASM file if it's somewhere other
        than the build-time-defined directory. It ideally gets injected
        into this object by the infrastructure which assembles the
        JS/WASM module. It contains state which must be collected
        before sqlite3ApiBootstrap() can be declared. It is not
        necessarily available to any sqlite3ApiBootstrap.initializers
        but "should" be in place (if it's added at all) by the time
        that sqlite3ApiBootstrap.initializersAsync is processed.
        
        This state is not part of the public API, only intended for use
        with the sqlite3 API bootstrapping and wasm-loading process.
        */
        scriptInfo: void 0
      };
      if ("undefined" !== typeof sqlite3IsUnderTest) sqlite3.__isUnderTest = !!sqlite3IsUnderTest;
      try {
        sqlite3ApiBootstrap2.initializers.forEach((f) => {
          f(sqlite3);
        });
      } catch (e) {
        console.error("sqlite3 bootstrap initializer threw:", e);
        throw e;
      }
      delete sqlite3ApiBootstrap2.initializers;
      sqlite3ApiBootstrap2.sqlite3 = sqlite3;
      if ("undefined" !== typeof sqlite3InitScriptInfo) {
        sqlite3InitScriptInfo.debugModule("sqlite3ApiBootstrap() complete", sqlite3);
        sqlite3.scriptInfo = sqlite3InitScriptInfo;
      }
      if (sqlite3.__isUnderTest) {
        if ("undefined" !== typeof EmscriptenModule) sqlite3.config.emscripten = EmscriptenModule;
        const iw = sqlite3.scriptInfo?.instantiateWasm;
        if (iw) {
          sqlite3.wasm.module = iw.module;
          sqlite3.wasm.instance = iw.instance;
          sqlite3.wasm.imports = iw.imports;
        }
      }
      delete globalThis.sqlite3ApiConfig;
      delete sqlite3ApiBootstrap2.defaultConfig;
      return sqlite3.asyncPostInit().then((s) => {
        if ("undefined" !== typeof sqlite3InitScriptInfo) sqlite3InitScriptInfo.debugModule("sqlite3.asyncPostInit() complete", s);
        delete s.asyncPostInit;
        delete s.scriptInfo;
        delete s.emscripten;
        return s;
      });
    };
    sqlite3ApiBootstrap.initializers = [];
    sqlite3ApiBootstrap.initializersAsync = [];
    sqlite3ApiBootstrap.defaultConfig = /* @__PURE__ */ Object.create(null);
    sqlite3ApiBootstrap.sqlite3 = void 0;
    sqlite3ApiBootstrap.initializers.push(function(sqlite3) {
      sqlite3.version = {
        "libVersion": "3.55.0",
        "libVersionNumber": 3055e3,
        "sourceId": "2026-12-07 14:18:39 c63252be05c68d554991a6c822b67595ea358916c16f2c27d1c611000e56a985",
        "downloadVersion": 355e4,
        "scm": {
          "sha3-256": "c63252be05c68d554991a6c822b67595ea358916c16f2c27d1c611000e56a985",
          "branch": "trunk",
          "tags": "release major-release version-3.55.0",
          "datetime": "2026-12-07T14:18:39.794Z"
        }
      };
    });
    const WhWasmUtilInstaller = function WhWasmUtilInstaller2(target) {
      if (void 0 === target.bigIntEnabled) target.bigIntEnabled = !!globalThis["BigInt64Array"];
      const LOGPREFIX = "common/whwasmutil.c-pp.js:";
      const toss = (...args) => {
        throw new Error(LOGPREFIX + " " + args.join(" "));
      };
      const warn = target.logger?.warn || ((...args) => console.warn(LOGPREFIX, ...args));
      const debug = target.logger?.debug || ((...args) => console.debug(LOGPREFIX, ...args));
      if (!target.pointerSize && !target.pointerIR && target.alloc && target.dealloc) {
        const ptr = target.alloc(1);
        target.pointerSize = "bigint" === typeof ptr ? 8 : 4;
        target.dealloc(ptr);
      }
      if (target.pointerSize && !target.pointerIR) target.pointerIR = 4 === target.pointerSize ? "i32" : "i64";
      const __ptrIR = target.pointerIR ??= "i32";
      const __ptrSize = target.pointerSize ??= "i32" === __ptrIR ? 4 : "i64" === __ptrIR ? 8 : 0;
      delete target.pointerSize;
      delete target.pointerIR;
      if ("i32" !== __ptrIR && "i64" !== __ptrIR) toss("Invalid pointerIR:", __ptrIR);
      else if (8 !== __ptrSize && 4 !== __ptrSize) toss("Invalid pointerSize:", __ptrSize);
      const __BigInt = target.bigIntEnabled ? (v2) => BigInt(v2 || 0) : toss("BigInt support is disabled in this build.");
      const __Number = (v2) => Number(v2 || 0);
      const __asPtrType = 4 === __ptrSize ? __Number : __BigInt;
      const __NullPtr = __asPtrType(0);
      const __ptrAdd = 4 === __ptrSize ? function(a, b) {
        if (2 === arguments.length) return Number(a || 0) + Number(b || 0) | 0;
        let rc = 0;
        for (let i = 0; i < arguments.length; ++i) rc += Number(arguments[i] || 0);
        return rc | 0;
      } : function(a, b) {
        if (2 === arguments.length) return BigInt(a || 0) + BigInt(b || 0);
        let rc = 0n;
        for (let i = 0; i < arguments.length; ++i) rc += BigInt(arguments[i] || 0);
        return rc;
      };
      const nu = (...args) => Object.assign(/* @__PURE__ */ Object.create(null), ...args);
      {
        const __ptr = /* @__PURE__ */ Object.create(null);
        Object.defineProperty(target, "ptr", {
          enumerable: true,
          get: () => __ptr,
          set: () => toss("The ptr property is read-only.")
        });
        (function f(name, val) {
          Object.defineProperty(__ptr, name, {
            enumerable: true,
            get: () => val,
            set: () => toss("ptr[" + name + "] is read-only.")
          });
          return f;
        })("null", __NullPtr)("size", __ptrSize)("ir", __ptrIR)("coerce", __asPtrType)("add", __ptrAdd)("addn", 4 === __ptrIR ? __ptrAdd : (...args) => Number(__ptrAdd(...args)));
      }
      if (!target.exports) Object.defineProperty(target, "exports", {
        enumerable: true,
        configurable: true,
        get: () => target.instance?.exports
      });
      const cache = /* @__PURE__ */ Object.create(null);
      cache.memory = null;
      cache.freeFuncIndexes = [];
      cache.scopedAlloc = [];
      cache.scopedAlloc.pushPtr = (ptr) => {
        const top = cache.scopedAlloc[cache.scopedAlloc.length - 1];
        if (top) top.ptr.push(ptr);
        return ptr;
      };
      cache.scopedAlloc.pushFuncPtr = (indirectFuncPtr) => {
        const top = cache.scopedAlloc[cache.scopedAlloc.length - 1];
        if (top) top.func.push(indirectFuncPtr);
        return indirectFuncPtr;
      };
      cache.utf8Decoder = new TextDecoder();
      cache.utf8Encoder = new TextEncoder();
      target.sizeofIR = (n) => {
        switch (n) {
          case "i8":
            return 1;
          case "i16":
            return 2;
          case "i32":
          case "f32":
          case "float":
            return 4;
          case "i64":
          case "f64":
          case "double":
            return 8;
          case "*":
            return __ptrSize;
          default:
            return ("" + n).endsWith("*") ? __ptrSize : void 0;
        }
      };
      let __Memory = () => {
        if (!cache.memory) {
          cache.memory = target.memory instanceof WebAssembly.Memory ? target.memory : target.exports.memory;
          if (!(cache.memory instanceof WebAssembly.Memory)) toss("Missing target.memory or target.exports.memory", "WebAssembly.Memory object.");
        }
        __Memory = () => cache.memory;
        return cache.memory;
      };
      const memoryViewNeedsUpdate = (view) => view?.byteLength !== __Memory().buffer.byteLength;
      const __HEAP8 = () => memoryViewNeedsUpdate(cache._view8) ? cache._view8 = new Int8Array(cache.memory.buffer) : cache._view8;
      const __HEAP8U = () => memoryViewNeedsUpdate(cache._view8u) ? cache._view8u = new Uint8Array(cache.memory.buffer) : cache._view8u;
      __HEAP8.shift = __HEAP8U.shift = 0;
      const __HEAP16 = () => memoryViewNeedsUpdate(cache._view16) ? cache._view16 = new Int16Array(cache.memory.buffer) : cache._view16;
      const __HEAP16U = () => memoryViewNeedsUpdate(cache._view16u) ? cache._view16u = new Uint16Array(cache.memory.buffer) : cache._view16u;
      __HEAP16.shift = __HEAP16U.shift = 1;
      const __HEAP32 = () => memoryViewNeedsUpdate(cache._view32) ? cache._view32 = new Int32Array(cache.memory.buffer) : cache._view32;
      const __HEAP32U = () => memoryViewNeedsUpdate(cache._view32u) ? cache._view32u = new Uint32Array(cache.memory.buffer) : cache._view32u;
      __HEAP32.shift = __HEAP32U.shift = 2;
      const __HEAP64 = target.bigIntEnabled && "undefined" !== typeof BigInt64Array ? () => memoryViewNeedsUpdate(cache._view64) ? cache._view64 = new BigInt64Array(cache.memory.buffer) : cache._view64 : () => toss("BigInt64Array is not available.");
      const __HEAP64U = target.bigIntEnabled && "undefined" !== typeof BigUint64Array ? () => memoryViewNeedsUpdate(cache._view64u) ? cache._view64u = new BigUint64Array(cache.memory.buffer) : cache._view64u : () => toss("BigUint64Array is not available.");
      __HEAP64.shift = __HEAP64U.shift = 3;
      const __HEAP32F = () => memoryViewNeedsUpdate(cache._view32f) ? cache._view32f = new Float32Array(cache.memory.buffer) : cache._view32f;
      __HEAP32F.shift = 2;
      const __HEAP64F = "undefined" !== typeof Float64Array ? () => memoryViewNeedsUpdate(cache._view64f) ? cache._view64f = new Float64Array(cache.memory.buffer) : cache._view64f : () => toss("Float64Array is not available.");
      __HEAP64F.shift = 3;
      const __typeToHeap = function(type) {
        return this[type] || toss("Unknown type ID:", type);
      }.bind(Object.freeze(Object.seal(nu({
        i1: __HEAP8,
        i8: __HEAP8,
        i16: __HEAP16,
        i32: __HEAP32,
        i64: __HEAP64,
        f32: __HEAP32F,
        f64: __HEAP64F,
        double: __HEAP64F
      }))));
      target.heap8 = __HEAP8;
      target.heap8u = __HEAP8U;
      target.heap16 = __HEAP16;
      target.heap16u = __HEAP16U;
      target.heap32 = __HEAP32;
      target.heap32u = __HEAP32U;
      target.heap64 = __HEAP64;
      target.heap64u = __HEAP64U;
      target.heap32f = __HEAP32F;
      target.heap64f = __HEAP64F;
      target.heapForSize = function(n, unsigned = true) {
        switch (n) {
          case 8:
            return unsigned ? __HEAP8U() : __HEAP8();
          case 16:
            return unsigned ? __HEAP16U() : __HEAP16();
          case 32:
            return unsigned ? __HEAP32U() : __HEAP32();
          case 64:
            return unsigned ? __HEAP64U() : __HEAP64();
          case Int8Array:
            return __HEAP8();
          case Uint8Array:
            return __HEAP8U();
          case Int16Array:
            return __HEAP16();
          case Uint16Array:
            return __HEAP16U();
          case Int32Array:
            return __HEAP32();
          case Uint32Array:
            return __HEAP32U();
          default:
            if (n === globalThis["BigUint64Array"]) return __HEAP64U();
            else if (n === globalThis["BigInt64Array"]) return __HEAP64();
            else if (n === globalThis["Float32Array"]) return __HEAP32F();
            else if (n === globalThis["Float64Array"]) return __HEAP64F();
            toss("Invalid heapForSize() size: expecting 8, 16, 32,", "or (if BigInt is enabled) 64, or a TypedArray constructor.");
        }
      };
      if (!(target.functionTable instanceof Function)) target.functionTable = target.functionTable ? /* @__PURE__ */ ((origFuncTable) => {
        return () => origFuncTable;
      })(target.functionTable) : () => target.exports.__indirect_function_table;
      target.functionEntry = function(fptr) {
        const ft = target.functionTable();
        return fptr < ft.length ? ft.get(__asPtrType(fptr)) : void 0;
      };
      target.jsFuncToWasm = function f(func, sig) {
        if (!f._) f._ = {
          sigTypes: Object.assign(/* @__PURE__ */ Object.create(null), {
            i: "i32",
            p: __ptrIR,
            P: __ptrIR,
            s: __ptrIR,
            j: "i64",
            f: "f32",
            d: "f64"
          }),
          typeCodes: Object.assign(/* @__PURE__ */ Object.create(null), {
            f64: 124,
            f32: 125,
            i64: 126,
            i32: 127
          }),
          /** Encodes n, which must be <2^14 (16384), into target array
          tgt, as a little-endian value, using the given method
          ('push' or 'unshift'). */
          uleb128Encode: (tgt, method, n) => {
            if (n < 128) tgt[method](n);
            else tgt[method](n % 128 | 128, n >> 7);
          },
          /** Intentionally-lax pattern for Jaccwabyt-format function
          pointer signatures, the intent of which is simply to
          distinguish them from Emscripten-format signatures. The
          downstream checks are less lax. */
          rxJSig: /^(\w)\((\w*)\)$/,
          /** Returns the parameter-value part of the given signature
          string. */
          sigParams: (sig2) => {
            const m = f._.rxJSig.exec(sig2);
            return m ? m[2] : sig2.substr(1);
          },
          /** Returns the IR value for the given letter or throws
          if the letter is invalid. */
          letterType: (x) => f._.sigTypes[x] || toss("Invalid signature letter:", x),
          /** Pushes the WASM data type code for the given signature
          letter to the given target array. Throws if letter is
          invalid. */
          pushSigType: (dest, letter) => dest.push(f._.typeCodes[f._.letterType(letter)])
        };
        if ("string" === typeof func) {
          const x = sig;
          sig = func;
          func = x;
        }
        const _ = f._;
        const sigParams = _.sigParams(sig);
        const wasmCode = [1, 96];
        _.uleb128Encode(wasmCode, "push", sigParams.length);
        for (const x of sigParams) _.pushSigType(wasmCode, x);
        if ("v" === sig[0]) wasmCode.push(0);
        else {
          wasmCode.push(1);
          _.pushSigType(wasmCode, sig[0]);
        }
        _.uleb128Encode(wasmCode, "unshift", wasmCode.length);
        wasmCode.unshift(0, 97, 115, 109, 1, 0, 0, 0, 1);
        wasmCode.push(2, 7, 1, 1, 101, 1, 102, 0, 0, 7, 5, 1, 1, 102, 0, 0);
        return new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(wasmCode)), { e: { f: func } }).exports["f"];
      };
      const __installFunction = function f(func, sig, scoped) {
        if (scoped && !cache.scopedAlloc.length) toss("No scopedAllocPush() scope is active.");
        if ("string" === typeof func) {
          const x = sig;
          sig = func;
          func = x;
        }
        if ("string" !== typeof sig || !(func instanceof Function)) toss("Invalid arguments: expecting (function,signature) or (signature,function).");
        const ft = target.functionTable();
        const oldLen = __asPtrType(ft.length);
        let ptr;
        while (ptr = cache.freeFuncIndexes.pop()) if (ft.get(ptr)) {
          ptr = null;
          continue;
        } else break;
        if (!ptr) {
          ptr = __asPtrType(oldLen);
          ft.grow(__asPtrType(1));
        }
        try {
          ft.set(ptr, func);
          if (scoped) cache.scopedAlloc.pushFuncPtr(ptr);
          return ptr;
        } catch (e) {
          if (!(e instanceof TypeError)) {
            if (ptr === oldLen) cache.freeFuncIndexes.push(oldLen);
            throw e;
          }
        }
        try {
          const fptr = target.jsFuncToWasm(func, sig);
          ft.set(ptr, fptr);
          if (scoped) cache.scopedAlloc.pushFuncPtr(ptr);
        } catch (e) {
          if (ptr === oldLen) cache.freeFuncIndexes.push(oldLen);
          throw e;
        }
        return ptr;
      };
      target.installFunction = (func, sig) => __installFunction(func, sig, false);
      target.scopedInstallFunction = (func, sig) => __installFunction(func, sig, true);
      target.uninstallFunction = function(ptr) {
        if (!ptr && __NullPtr !== ptr) return void 0;
        const ft = target.functionTable();
        cache.freeFuncIndexes.push(ptr);
        const rc = ft.get(ptr);
        ft.set(ptr, null);
        return rc;
      };
      target.peek = function(ptr, type = "i8") {
        if (type.endsWith("*")) type = __ptrIR;
        const heaper = __typeToHeap(type), heap = heaper();
        if (Array.isArray(ptr)) {
          const res = new Array(ptr.length);
          for (let i = 0; i < ptr.length; ++i) {
            const p = Number(ptr[i]);
            res[i] = __HEAP64 === heaper ? __BigInt(heap[p >> heaper.shift]) : Number(heap[p >> heaper.shift]);
          }
          return res;
        }
        return __HEAP64 === heaper ? __BigInt(heap[Number(ptr) >> heaper.shift]) : Number(heap[Number(ptr) >> heaper.shift]);
      };
      target.poke = function(ptr, value, type = "i8") {
        if (type.endsWith("*")) type = __ptrIR;
        const heaper = __typeToHeap(type), heap = heaper();
        if (__HEAP64 === heaper && "bigint" !== typeof value) value = __BigInt(value);
        if (Array.isArray(ptr)) for (const p of Array.isArray(ptr) ? ptr : [ptr]) heap[Number(ptr) >> heaper.shift] = value;
        else heap[Number(ptr) >> heaper.shift] = value;
        return this;
      };
      target.peekPtr = (...ptr) => target.peek(1 === ptr.length ? ptr[0] : ptr, __ptrIR);
      target.pokePtr = (ptr, value = 0) => target.poke(ptr, value, __ptrIR);
      target.peek8 = (...ptr) => target.peek(1 === ptr.length ? ptr[0] : ptr, "i8");
      target.poke8 = (ptr, value) => target.poke(ptr, value, "i8");
      target.peek16 = (...ptr) => target.peek(1 === ptr.length ? ptr[0] : ptr, "i16");
      target.poke16 = (ptr, value) => target.poke(ptr, value, "i16");
      target.peek32 = function(ptr) {
        if ("number" === typeof ptr && 1 === arguments.length) return __HEAP32()[ptr >> 2];
        return target.peek(1 === arguments.length ? ptr : Array.from(arguments), "i32");
      };
      target.poke32 = (ptr, value) => {
        if ("number" === typeof ptr) {
          __HEAP32()[ptr >> 2] = value;
          return target;
        }
        return target.poke(ptr, value, "i32");
      };
      target.peek64 = (ptr) => target.peek(1 === ptr.length ? ptr[0] : ptr, "i64");
      target.poke64 = (ptr, value) => target.poke(ptr, value, "i64");
      target.peek32f = (...ptr) => target.peek(1 === ptr.length ? ptr[0] : ptr, "f32");
      target.poke32f = (ptr, value) => target.poke(ptr, value, "f32");
      target.peek64f = (...ptr) => target.peek(1 === ptr.length ? ptr[0] : ptr, "f64");
      target.poke64f = (ptr, value) => target.poke(ptr, value, "f64");
      target.getMemValue = target.peek;
      target.getPtrValue = target.peekPtr;
      target.setMemValue = target.poke;
      target.setPtrValue = target.pokePtr;
      target.isPtr32 = (ptr) => "number" === typeof ptr && ptr === ptr >>> 0;
      target.isPtr64 = (ptr) => "bigint" === typeof ptr ? ptr >= 0 : target.isPtr32(ptr);
      target.isPtr = 4 === __ptrSize ? target.isPtr32 : target.isPtr64;
      target.cstrlen = function(ptr) {
        if (!ptr || !target.isPtr(ptr)) return null;
        ptr = Number(ptr);
        const end = __HEAP8U().indexOf(0, ptr);
        return end < 0 ? null : end - ptr;
      };
      const __SAB = "undefined" === typeof SharedArrayBuffer ? function() {
      } : SharedArrayBuffer;
      const isSharedTypedArray = (aTypedArray) => aTypedArray.buffer instanceof __SAB;
      target.isSharedTypedArray = isSharedTypedArray;
      const typedArrayPart = (aTypedArray, begin, end) => {
        if (8 === __ptrSize) {
          if ("bigint" === typeof begin) begin = Number(begin);
          if ("bigint" === typeof end) end = Number(end);
        }
        return isSharedTypedArray(aTypedArray) ? aTypedArray.slice(begin, end) : aTypedArray.subarray(begin, end);
      };
      target.typedArrayPart = typedArrayPart;
      const typedArrayToString = (typedArray, begin, end) => cache.utf8Decoder.decode(typedArrayPart(typedArray, begin, end));
      target.typedArrayToString = typedArrayToString;
      target.cstrToJs = function(ptr) {
        const n = target.cstrlen(ptr);
        return n ? typedArrayToString(__HEAP8U(), Number(ptr), Number(ptr) + n) : null === n ? n : "";
      };
      target.jstrlen = function(str2) {
        if ("string" !== typeof str2) return null;
        const n = str2.length;
        let len = 0;
        for (let i = 0; i < n; ++i) {
          let u = str2.charCodeAt(i);
          if (u >= 55296 && u <= 57343) u = 65536 + ((u & 1023) << 10) | str2.charCodeAt(++i) & 1023;
          if (u <= 127) ++len;
          else if (u <= 2047) len += 2;
          else if (u <= 65535) len += 3;
          else len += 4;
        }
        return len;
      };
      target.jstrcpy = function(jstr, tgt, offset = 0, maxBytes = -1, addNul = true) {
        if (!tgt || !(tgt instanceof Int8Array) && !(tgt instanceof Uint8Array)) toss("jstrcpy() target must be an Int8Array or Uint8Array.");
        maxBytes = Number(maxBytes);
        offset = Number(offset);
        if (maxBytes < 0) maxBytes = tgt.length - offset;
        if (!(maxBytes > 0) || !(offset >= 0)) return 0;
        let i = 0, max = jstr.length;
        const begin = offset, end = offset + maxBytes - (addNul ? 1 : 0);
        for (; i < max && offset < end; ++i) {
          let u = jstr.charCodeAt(i);
          if (u >= 55296 && u <= 57343) u = 65536 + ((u & 1023) << 10) | jstr.charCodeAt(++i) & 1023;
          if (u <= 127) {
            if (offset >= end) break;
            tgt[offset++] = u;
          } else if (u <= 2047) {
            if (offset + 1 >= end) break;
            tgt[offset++] = 192 | u >> 6;
            tgt[offset++] = 128 | u & 63;
          } else if (u <= 65535) {
            if (offset + 2 >= end) break;
            tgt[offset++] = 224 | u >> 12;
            tgt[offset++] = 128 | u >> 6 & 63;
            tgt[offset++] = 128 | u & 63;
          } else {
            if (offset + 3 >= end) break;
            tgt[offset++] = 240 | u >> 18;
            tgt[offset++] = 128 | u >> 12 & 63;
            tgt[offset++] = 128 | u >> 6 & 63;
            tgt[offset++] = 128 | u & 63;
          }
        }
        if (addNul) tgt[offset++] = 0;
        return offset - begin;
      };
      target.cstrncpy = function(tgtPtr, srcPtr, n) {
        if (!tgtPtr || !srcPtr) toss("cstrncpy() does not accept NULL strings.");
        if (n < 0) n = target.cstrlen(strPtr) + 1;
        else if (!(n > 0)) return 0;
        const heap = __HEAP8U();
        let i = 0, ch;
        const tgtNumber = Number(tgtPtr), srcNumber = Number(srcPtr);
        for (; i < n && (ch = heap[srcNumber + i]); ++i) heap[tgtNumber + i] = ch;
        if (i < n) heap[tgtNumber + i++] = 0;
        return i;
      };
      target.jstrToUintArray = (str2, addNul = false) => {
        return cache.utf8Encoder.encode(addNul ? str2 + "\0" : str2);
      };
      const __affirmAlloc = (obj, funcName) => {
        if (!(obj.alloc instanceof Function) || !(obj.dealloc instanceof Function)) toss("Object is missing alloc() and/or dealloc() function(s)", "required by", funcName + "().");
      };
      const __allocCStr = function(jstr, returnWithLength, allocator, funcName) {
        __affirmAlloc(target, funcName);
        if ("string" !== typeof jstr) return null;
        const u = cache.utf8Encoder.encode(jstr), ptr = allocator(u.length + 1);
        let toFree = ptr;
        try {
          const heap = __HEAP8U();
          heap.set(u, Number(ptr));
          heap[__ptrAdd(ptr, u.length)] = 0;
          toFree = __NullPtr;
          return returnWithLength ? [ptr, u.length] : ptr;
        } finally {
          if (toFree) target.dealloc(toFree);
        }
      };
      target.allocCString = (jstr, returnWithLength = false) => __allocCStr(jstr, returnWithLength, target.alloc, "allocCString()");
      target.scopedAllocPush = function() {
        __affirmAlloc(target, "scopedAllocPush");
        const a = nu({
          ptr: [],
          func: []
        });
        cache.scopedAlloc.push(a);
        return a;
      };
      target.scopedAllocPop = function(state) {
        __affirmAlloc(target, "scopedAllocPop");
        const n = arguments.length ? cache.scopedAlloc.indexOf(state) : cache.scopedAlloc.length - 1;
        if (n < 0) toss("Invalid state object for scopedAllocPop().");
        if (0 === arguments.length) state = cache.scopedAlloc[n];
        cache.scopedAlloc.splice(n, 1);
        let li = state.func;
        while (li.length) try {
          target.uninstallFunction(li.pop());
        } catch (e) {
        }
        li = state.ptr;
        while (li.length) target.dealloc(li.pop());
        state.ptr = state.func = null;
      };
      target.scopedAlloc = function(n) {
        if (!cache.scopedAlloc.length) toss("No scopedAllocPush() scope is active.");
        const p = __asPtrType(target.alloc(n));
        return cache.scopedAlloc.pushPtr(p);
      };
      Object.defineProperty(target.scopedAlloc, "level", {
        configurable: false,
        enumerable: false,
        get: () => cache.scopedAlloc.length,
        set: () => toss("The 'active' property is read-only.")
      });
      target.scopedAllocCString = (jstr, returnWithLength = false) => __allocCStr(jstr, returnWithLength, target.scopedAlloc, "scopedAllocCString()");
      const __allocMainArgv = function(isScoped, list) {
        const pList = target[isScoped ? "scopedAlloc" : "alloc"]((list.length + 1) * target.ptr.size);
        let i = 0;
        list.forEach((e) => {
          target.pokePtr(__ptrAdd(pList, target.ptr.size * i++), target[isScoped ? "scopedAllocCString" : "allocCString"]("" + e));
        });
        target.pokePtr(__ptrAdd(pList, target.ptr.size * i), 0);
        return pList;
      };
      target.scopedAllocMainArgv = (list) => __allocMainArgv(true, list);
      target.allocMainArgv = (list) => __allocMainArgv(false, list);
      target.cArgvToJs = (argc, pArgv) => {
        const list = [];
        for (let i = 0; i < argc; ++i) {
          const arg = target.peekPtr(__ptrAdd(pArgv, target.ptr.size * i));
          list.push(arg ? target.cstrToJs(arg) : null);
        }
        return list;
      };
      target.scopedAllocCall = function(func) {
        target.scopedAllocPush();
        try {
          return func();
        } finally {
          target.scopedAllocPop();
        }
      };
      const __allocPtr = function(howMany, safePtrSize, method) {
        __affirmAlloc(target, method);
        const pIr = safePtrSize ? "i64" : __ptrIR;
        let m = target[method](howMany * (safePtrSize ? 8 : __ptrSize));
        target.poke(m, 0, pIr);
        if (1 === howMany) return m;
        const a = [m];
        for (let i = 1; i < howMany; ++i) {
          m = __ptrAdd(m, safePtrSize ? 8 : __ptrSize);
          a[i] = m;
          target.poke(m, 0, pIr);
        }
        return a;
      };
      target.allocPtr = (howMany = 1, safePtrSize = true) => __allocPtr(howMany, safePtrSize, "alloc");
      target.scopedAllocPtr = (howMany = 1, safePtrSize = true) => __allocPtr(howMany, safePtrSize, "scopedAlloc");
      target.xGet = function(name) {
        return target.exports[name] || toss("Cannot find exported symbol:", name);
      };
      const __argcMismatch = (f, n) => toss(f + "() requires", n, "argument(s).");
      target.xCall = function(fname, ...args) {
        const f = fname instanceof Function ? fname : target.xGet(fname);
        if (!(f instanceof Function)) toss("Exported symbol", fname, "is not a function.");
        if (f.length !== args.length) __argcMismatch(f === fname ? f.name : fname, f.length);
        return 2 === arguments.length && Array.isArray(arguments[1]) ? f.apply(null, arguments[1]) : f.apply(null, args);
      };
      cache.xWrap = /* @__PURE__ */ Object.create(null);
      cache.xWrap.convert = /* @__PURE__ */ Object.create(null);
      cache.xWrap.convert.arg = /* @__PURE__ */ new Map();
      cache.xWrap.convert.result = /* @__PURE__ */ new Map();
      const xArg = cache.xWrap.convert.arg, xResult = cache.xWrap.convert.result;
      const __xArgPtr = __asPtrType;
      xArg.set("i64", __BigInt).set("i32", (i) => i | 0).set("i16", (i) => (i | 0) & 65535).set("i8", (i) => (i | 0) & 255).set("f32", (i) => Number(i).valueOf()).set("float", xArg.get("f32")).set("f64", xArg.get("f32")).set("double", xArg.get("f64")).set("int", xArg.get("i32")).set("null", (i) => i).set(null, xArg.get("null")).set("**", __xArgPtr).set("*", __xArgPtr);
      xResult.set("*", __xArgPtr).set("pointer", __xArgPtr).set("number", (v2) => Number(v2)).set("void", (v2) => void 0).set(void 0, xResult.get("void")).set("null", (v2) => v2).set(null, xResult.get("null"));
      for (const t2 of [
        "i8",
        "i16",
        "i32",
        "i64",
        "int",
        "f32",
        "float",
        "f64",
        "double"
      ]) {
        xArg.set(t2 + "*", __xArgPtr);
        xResult.set(t2 + "*", __xArgPtr);
        xResult.set(t2, xArg.get(t2) || toss("Maintenance required: missing arg converter for", t2));
      }
      const __xArgString = (v2) => {
        return "string" === typeof v2 ? target.scopedAllocCString(v2) : __asPtrType(v2);
      };
      xArg.set("string", __xArgString).set("utf8", __xArgString);
      xResult.set("string", (i) => target.cstrToJs(i)).set("utf8", xResult.get("string")).set("string:dealloc", (i) => {
        try {
          return i ? target.cstrToJs(i) : null;
        } finally {
          target.dealloc(i);
        }
      }).set("utf8:dealloc", xResult.get("string:dealloc")).set("json", (i) => JSON.parse(target.cstrToJs(i))).set("json:dealloc", (i) => {
        try {
          return i ? JSON.parse(target.cstrToJs(i)) : null;
        } finally {
          target.dealloc(i);
        }
      });
      const AbstractArgAdapter = class {
        constructor(opt) {
          this.name = opt.name || "unnamed adapter";
        }
        /**
        Gets called via xWrap() to "convert" v to whatever type
        this specific class supports.
        
        argIndex is the argv index of _this_ argument in the
        being-xWrap()'d call. argv is the current argument list
        undergoing xWrap() argument conversion. argv entries to the
        left of argIndex will have already undergone transformation and
        those to the right will not have (they will have the values the
        client-level code passed in, awaiting conversion). The RHS
        indexes must never be relied upon for anything because their
        types are indeterminate, whereas the LHS values will be
        WASM-compatible values by the time this is called.
        
        The reason for the argv and argIndex arguments is that we
        frequently need more context than v for a specific conversion,
        and that context invariably lies in the LHS arguments of v.
        Examples of how this is useful can be found in FuncPtrAdapter.
        */
        convertArg() {
          toss("AbstractArgAdapter must be subclassed.");
        }
      };
      xArg.FuncPtrAdapter = class FuncPtrAdapter extends AbstractArgAdapter {
        constructor(opt) {
          super(opt);
          if (xArg.FuncPtrAdapter.warnOnUse) warn("xArg.FuncPtrAdapter is an internal-only API", "and is not intended to be invoked from", "client-level code. It was invoked with:", opt);
          this.name = opt.name || "unnamed";
          this.signature = opt.signature;
          if (opt.contextKey instanceof Function) {
            this.contextKey = opt.contextKey;
            if (!opt.bindScope) opt.bindScope = "context";
          }
          this.bindScope = opt.bindScope || toss("FuncPtrAdapter options requires a bindScope (explicit or implied).");
          if (FuncPtrAdapter.bindScopes.indexOf(opt.bindScope) < 0) toss("Invalid options.bindScope (" + opt.bindMod + ") for FuncPtrAdapter. Expecting one of: (" + FuncPtrAdapter.bindScopes.join(", ") + ")");
          this.isTransient = "transient" === this.bindScope;
          this.isContext = "context" === this.bindScope;
          this.isPermanent = "permanent" === this.bindScope;
          this.singleton = "singleton" === this.bindScope ? [] : void 0;
          this.callProxy = opt.callProxy instanceof Function ? opt.callProxy : void 0;
        }
        /**
        The static class members are defined outside of the class to
        work around an emcc toolchain build problem: one of the tools
        in emsdk v3.1.42 does not support the static keyword.
        */
        contextKey() {
          return this;
        }
        /**
        Returns this object's mapping for the given context key, in the
        form of an an array, creating the mapping if needed. The key
        may be anything suitable for use in a Map.
        
        The returned array is intended to be used as a pair of
        [JSValue, WasmFuncPtr], where the first element is one passed
        to this.convertArg() and the second is its WASM form.
        */
        contextMap(key) {
          const cm = this.__cmap || (this.__cmap = /* @__PURE__ */ new Map());
          let rc = cm.get(key);
          if (void 0 === rc) cm.set(key, rc = []);
          return rc;
        }
        /**
        Gets called via xWrap() to "convert" v to a WASM-bound function
        pointer. If v is one of (a WASM pointer, null, undefined) then
        (v||0) is returned and any earlier function installed by this
        mapping _might_, depending on how it's bound, be uninstalled.
        If v is not one of those types, it must be a Function, for
        which this method creates (if needed) a WASM function binding
        and returns the WASM pointer to that binding.
        
        If this instance is not in 'transient' mode, it will remember
        the binding for at least the next call, to avoid recreating the
        function binding unnecessarily.
        
        If it's passed a pointer(ish) value for v, it assumes it's a
        WASM function pointer and does _not_ perform any function
        binding, so this object's bindMode is irrelevant/ignored for
        such cases.
        
        See the parent class's convertArg() docs for details on what
        exactly the 2nd and 3rd arguments are.
        */
        convertArg(v2, argv, argIndex) {
          let pair = this.singleton;
          if (!pair && this.isContext) pair = this.contextMap(this.contextKey(argv, argIndex));
          if (pair && 2 === pair.length && pair[0] === v2) return pair[1];
          if (v2 instanceof Function) {
            if (this.callProxy) v2 = this.callProxy(v2);
            const fp = __installFunction(v2, this.signature, this.isTransient);
            if (FuncPtrAdapter.debugFuncInstall) FuncPtrAdapter.debugOut("FuncPtrAdapter installed", this, this.contextKey(argv, argIndex), "@" + fp, v2);
            if (pair) {
              if (pair[1]) {
                if (FuncPtrAdapter.debugFuncInstall) FuncPtrAdapter.debugOut("FuncPtrAdapter uninstalling", this, this.contextKey(argv, argIndex), "@" + pair[1], v2);
                try {
                  cache.scopedAlloc.pushFuncPtr(pair[1]);
                } catch (e) {
                }
              }
              pair[0] = arguments[0] || __NullPtr;
              pair[1] = fp;
            }
            return fp;
          } else if (target.isPtr(v2) || null === v2 || void 0 === v2) {
            if (pair && pair[1] && pair[1] !== v2) {
              if (FuncPtrAdapter.debugFuncInstall) FuncPtrAdapter.debugOut("FuncPtrAdapter uninstalling", this, this.contextKey(argv, argIndex), "@" + pair[1], v2);
              try {
                cache.scopedAlloc.pushFuncPtr(pair[1]);
              } catch (e) {
              }
              pair[0] = pair[1] = v2 || __NullPtr;
            }
            return v2 || __NullPtr;
          } else throw new TypeError("Invalid FuncPtrAdapter argument type. Expecting a function pointer or a " + (this.name ? this.name + " " : "") + "function matching signature " + this.signature + ".");
        }
      };
      xArg.FuncPtrAdapter.warnOnUse = false;
      xArg.FuncPtrAdapter.debugFuncInstall = false;
      xArg.FuncPtrAdapter.debugOut = debug;
      xArg.FuncPtrAdapter.bindScopes = [
        "transient",
        "context",
        "singleton",
        "permanent"
      ];
      const __xArgAdapterCheck = (t2) => xArg.get(t2) || toss("Argument adapter not found:", t2);
      const __xResultAdapterCheck = (t2) => xResult.get(t2) || toss("Result adapter not found:", t2);
      cache.xWrap.convertArg = (t2, v2, argv, argIndex) => __xArgAdapterCheck(t2)(v2, argv, argIndex);
      cache.xWrap.convertArgNoCheck = (t2, v2, argv, argIndex) => xArg.get(t2)(v2, argv, argIndex);
      const __typeIsNull = (t2) => null === t2 || "null" === t2;
      cache.xWrap.convertResult = (t2, v2) => __typeIsNull(t2) ? v2 : t2 ? __xResultAdapterCheck(t2)(v2) : void 0;
      cache.xWrap.convertResultNoCheck = (t2, v2) => __typeIsNull(t2) ? v2 : t2 ? xResult.get(t2)(v2) : void 0;
      target.xWrap = function callee(fArg, resultType, ...argTypes) {
        if (3 === arguments.length && Array.isArray(arguments[2])) argTypes = arguments[2];
        if (target.isPtr(fArg)) fArg = target.functionEntry(fArg) || toss("Function pointer not found in WASM function table.");
        const fIsFunc = fArg instanceof Function;
        const xf = fIsFunc ? fArg : target.xGet(fArg);
        if (fIsFunc) fArg = xf.name || "unnamed function";
        if (argTypes.length !== xf.length) __argcMismatch(fArg, xf.length);
        if (0 === xf.length && __typeIsNull(resultType)) return xf;
        __xResultAdapterCheck(resultType);
        for (const t2 of argTypes) if (t2 instanceof AbstractArgAdapter) xArg.set(t2, (v2, argv, argIndex) => t2.convertArg(v2, argv, argIndex));
        else __xArgAdapterCheck(t2);
        const cxw = cache.xWrap;
        if (0 === xf.length) return (...args) => args.length ? __argcMismatch(fArg, xf.length) : cxw.convertResult(resultType, xf.call(null));
        const resConverter = __typeIsNull(resultType) ? null : resultType ? __xResultAdapterCheck(resultType) : void 0;
        return function(...args) {
          if (args.length !== xf.length) __argcMismatch(fArg, xf.length);
          const scope = target.scopedAllocPush();
          try {
            let i = 0;
            if (callee.debug) debug("xWrap() preparing: resultType ", resultType, "xf", xf, "argTypes", argTypes, "args", args);
            for (; i < args.length; ++i) args[i] = cxw.convertArgNoCheck(argTypes[i], args[i], args, i);
            if (callee.debug) debug("xWrap() calling: resultType ", resultType, "xf", xf, "argTypes", argTypes, "args", args);
            const rawRes = xf.apply(null, args);
            return resConverter ? resConverter(rawRes) : rawRes;
          } finally {
            target.scopedAllocPop(scope);
          }
        };
      };
      const __xAdapter = function(func, argc, typeName, adapter, modeName, xcvPart) {
        if ("string" === typeof typeName) {
          if (1 === argc) return xcvPart.get(typeName);
          else if (2 === argc) {
            if (!adapter) {
              xcvPart.delete(typeName);
              return func;
            } else if (!(adapter instanceof Function)) toss(modeName, "requires a function argument.");
            xcvPart.set(typeName, adapter);
            return func;
          }
        }
        toss("Invalid arguments to", modeName);
      };
      target.xWrap.resultAdapter = function f(typeName, adapter) {
        return __xAdapter(f, arguments.length, typeName, adapter, "resultAdapter()", xResult);
      };
      target.xWrap.argAdapter = function f(typeName, adapter) {
        return __xAdapter(f, arguments.length, typeName, adapter, "argAdapter()", xArg);
      };
      target.xWrap.FuncPtrAdapter = xArg.FuncPtrAdapter;
      target.xCallWrapped = function(fArg, resultType, argTypes, ...args) {
        if (Array.isArray(arguments[3])) args = arguments[3];
        return target.xWrap(fArg, resultType, argTypes || []).apply(null, args || []);
      };
      target.xWrap.testConvertArg = cache.xWrap.convertArg;
      target.xWrap.testConvertResult = cache.xWrap.convertResult;
      return target;
    };
    const Jaccwabyt = function StructBinderFactory(config) {
      const LOGPREFIX = "jaccwabyt/jaccwabyt.c-pp.js:";
      const toss = (...args) => {
        throw new Error(LOGPREFIX + " " + args.join(" "));
      };
      const nu = (...args) => Object.assign(/* @__PURE__ */ Object.create(null), ...args);
      config = nu(config);
      for (const k2 of ["alloc", "dealloc"]) if (!(config[k2] instanceof Function)) toss("Config option '" + k2 + "' must be a function.");
      const error = config.logger?.error || ((...args) => console.error(LOGPREFIX, ...args));
      {
        let h = config.heap;
        if (h instanceof WebAssembly.Memory) {
          let u;
          config.heap = function() {
            if (u?.length === this.byteLength) return u;
            return u = new Uint8Array(this.buffer);
          }.bind(config.heap);
        } else if (1 !== h?.()?.BYTES_PER_ELEMENT) {
          error("The bothersome StructBinderFactory config:", config, "heap =", h?.());
          toss("config.heap must be WebAssembly.Memory instance or", "a function which returns a Uint8Array/Int8Array view of one.");
        }
      }
      const SBF = StructBinderFactory;
      const heap = config.heap, alloc = config.alloc, dealloc = config.dealloc, log = config.log || config.logger?.debug || ((...args) => console.debug(LOGPREFIX, ...args)), warn = config.logger?.warn || ((...args) => console.warn(LOGPREFIX, ...args)), memberPrefix = config.memberPrefix || "", memberSuffix = config.memberSuffix || "", BigInt2 = globalThis["BigInt"], BigInt64Array2 = globalThis["BigInt64Array"], bigIntEnabled = config.bigIntEnabled ?? !!BigInt64Array2;
      let ptr;
      const ptrSize = config.pointerSize || config.ptrSize || ("bigint" === typeof (ptr = alloc(1)) ? 8 : 4);
      const ptrIR = config.pointerIR || config.ptrIR || (4 === ptrSize ? "i32" : "i64");
      if (ptr) {
        dealloc(ptr);
        ptr = void 0;
      }
      if (ptrSize !== 4 && ptrSize !== 8) toss("Invalid pointer size:", ptrSize);
      if (ptrIR !== "i32" && ptrIR !== "i64") toss("Invalid pointer representation:", ptrIR);
      const __BigInt = bigIntEnabled && BigInt2 ? (v2) => BigInt2(v2 || 0) : (v2) => toss("BigInt support is disabled in this build.");
      const __NullPtr = ("i32" == ptrIR ? Number : __BigInt)(0);
      const __ptrAdd = 4 === ptrSize ? function(a, b) {
        if (2 === arguments.length) return Number(a || 0) + Number(b || 0) | 0;
        let rc = 0;
        for (let i = 0; i < arguments.length; ++i) rc += Number(arguments[i] || 0);
        return rc | 0;
      } : function(a, b) {
        if (2 === arguments.length) return BigInt2(a || 0) + BigInt2(b || 0);
        let rc = 0n;
        for (let i = 0; i < arguments.length; ++i) rc += BigInt2(arguments[i] || 0);
        return rc;
      };
      const __ptrAddSelf = function() {
        return __ptrAdd(this.pointer, ...arguments);
      };
      if (!SBF.debugFlags) {
        SBF.__makeDebugFlags = function(deriveFrom = null) {
          if (deriveFrom && deriveFrom.__flags) deriveFrom = deriveFrom.__flags;
          const f = function f2(flags) {
            if (0 === arguments.length) return f2.__flags;
            if (flags < 0) {
              delete f2.__flags.getter;
              delete f2.__flags.setter;
              delete f2.__flags.alloc;
              delete f2.__flags.dealloc;
            } else {
              f2.__flags.getter = 0 !== (1 & flags);
              f2.__flags.setter = 0 !== (2 & flags);
              f2.__flags.alloc = 0 !== (4 & flags);
              f2.__flags.dealloc = 0 !== (8 & flags);
            }
            return f2._flags;
          };
          Object.defineProperty(f, "__flags", {
            iterable: false,
            writable: false,
            value: Object.create(deriveFrom)
          });
          if (!deriveFrom) f(0);
          return f;
        };
        SBF.debugFlags = SBF.__makeDebugFlags();
      }
      const isLittleEndian = true;
      const isFuncSig = (s) => "(" === s[1];
      const isPtrSig = (s) => "p" === s || "P" === s || "s" === s;
      const isAutoPtrSig = (s) => "P" === s;
      const sigLetter = (s) => s ? isFuncSig(s) ? "p" : s[0] : void 0;
      const sigIR = function(s) {
        switch (sigLetter(s)) {
          case "c":
          case "C":
            return "i8";
          case "i":
            return "i32";
          case "p":
          case "P":
          case "s":
            return ptrIR;
          case "j":
            return "i64";
          case "f":
            return "float";
          case "d":
            return "double";
        }
        toss("Unhandled signature IR:", s);
      };
      const sigSize = function(s) {
        switch (sigLetter(s)) {
          case "c":
          case "C":
            return 1;
          case "i":
            return 4;
          case "p":
          case "P":
          case "s":
            return ptrSize;
          case "j":
            return 8;
          case "f":
            return 4;
          case "d":
            return 8;
        }
        toss("Unhandled signature sizeof:", s);
      };
      const affirmBigIntArray = BigInt64Array2 ? () => true : () => toss("BigInt64Array is not available.");
      const sigDVGetter = function(s) {
        switch (sigLetter(s)) {
          case "p":
          case "P":
          case "s":
            return 4 === ptrSize ? "getInt32" : affirmBigIntArray() && "getBigInt64";
          case "i":
            return "getInt32";
          case "c":
            return "getInt8";
          case "C":
            return "getUint8";
          case "j":
            return affirmBigIntArray() && "getBigInt64";
          case "f":
            return "getFloat32";
          case "d":
            return "getFloat64";
        }
        toss("Unhandled DataView getter for signature:", s);
      };
      const sigDVSetter = function(s) {
        switch (sigLetter(s)) {
          case "p":
          case "P":
          case "s":
            return 4 === ptrSize ? "setInt32" : affirmBigIntArray() && "setBigInt64";
          case "i":
            return "setInt32";
          case "c":
            return "setInt8";
          case "C":
            return "setUint8";
          case "j":
            return affirmBigIntArray() && "setBigInt64";
          case "f":
            return "setFloat32";
          case "d":
            return "setFloat64";
        }
        toss("Unhandled DataView setter for signature:", s);
      };
      const sigDVSetWrapper = function(s) {
        switch (sigLetter(s)) {
          case "i":
          case "f":
          case "c":
          case "C":
          case "d":
            return Number;
          case "j":
            return __BigInt;
          case "p":
          case "P":
          case "s":
            switch (ptrSize) {
              case 4:
                return Number;
              case 8:
                return __BigInt;
            }
        }
        toss("Unhandled DataView set wrapper for signature:", s);
      };
      const sPropName = (s, k2) => s + "::" + k2;
      const __propThrowOnSet = function(structName, propName) {
        return () => toss(sPropName(structName, propName), "is read-only.");
      };
      const getInstanceHandle = function f(obj, create = true) {
        let ii = f.map.get(obj);
        if (!ii && create) f.map.set(obj, ii = f.create(obj));
        return ii;
      };
      getInstanceHandle.map = /* @__PURE__ */ new WeakMap();
      getInstanceHandle.create = (forObj) => {
        return nu({
          o: forObj,
          p: void 0,
          ownsPointer: false,
          zod: false,
          xb: 0
        });
      };
      const __objOwnsOwnMemory = (v2) => {
        const ii = getInstanceHandle(v2, false);
        return !!(ii?.p && ii?.ownsPointer);
      };
      const rmInstanceHandle = (obj) => getInstanceHandle.map.delete(obj);
      const __isPtr32 = (ptr2) => "number" === typeof ptr2 && ptr2 === (ptr2 | 0) && ptr2 >= 0;
      const __isPtr64 = (ptr2) => "bigint" === typeof ptr2 && ptr2 >= 0 || __isPtr32(ptr2);
      const __isPtr = 4 === ptrSize ? __isPtr32 : __isPtr64;
      const __isNonNullPtr = (v2) => __isPtr(v2) && v2 > 0;
      const __freeStruct = function(ctor, obj, m) {
        const ii = getInstanceHandle(obj, false);
        if (!ii || ii.isDisposing) return;
        ii.isDisposing = true;
        if (!m && !(m = ii.p)) {
          error("Cannot(?) happen: __freeStruct() found no instanceInfo");
          return;
        }
        if (Array.isArray(obj.ondispose)) {
          let x;
          while (x = obj.ondispose.pop()) try {
            if (x instanceof Function) x.call(obj);
            else if (x instanceof StructType) x.dispose();
            else if (__isPtr(x)) dealloc(x);
          } catch (e) {
            warn("ondispose() for", ctor.structName, "@", m, "threw. NOT propagating it.", e);
          }
        } else if (obj.ondispose instanceof Function) try {
          obj.ondispose();
        } catch (e) {
          warn("ondispose() for", ctor.structName, "@", m, "threw. NOT propagating it.", e);
        }
        rmInstanceHandle(obj);
        delete obj.ondispose;
        if (ctor.debugFlags.__flags.dealloc) log("debug.dealloc:" + (ii.ownsPointer ? "" : " EXTERNAL"), ctor.structName, "instance:", ctor.structInfo.sizeof, "bytes @" + m);
        if (ii.ownsPointer) {
          if (ii.zod || ctor.structInfo.zeroOnDispose) heap().fill(0, Number(m), Number(m) + ctor.structInfo.sizeof + ii.xb);
          dealloc(m);
        }
      };
      const rop0 = () => {
        return {
          configurable: false,
          writable: false,
          iterable: true
        };
      };
      const rop = (v2) => {
        return {
          ...rop0(),
          value: v2
        };
      };
      const __allocStruct = function f(ctor, obj, xm) {
        let opt;
        const checkPtr = (ptr2) => {
          __isNonNullPtr(ptr2) || toss("Invalid pointer value", arguments[0], "for", ctor.structName, "constructor.");
        };
        if (arguments.length >= 3) {
          if (xm && "object" === typeof xm) {
            opt = xm;
            xm = opt?.wrap;
          } else {
            checkPtr(xm);
            opt = nu({ wrap: xm });
          }
        } else opt = /* @__PURE__ */ Object.create(null);
        const fill = !xm;
        let nAlloc = 0;
        let ownsPointer = false;
        if (xm) {
          checkPtr(xm);
          ownsPointer = !!opt?.takeOwnership;
        } else {
          const nX = opt?.extraBytes ?? 0;
          if (nX < 0 || nX !== (nX | 0)) toss("Invalid extraBytes value:", opt?.extraBytes);
          nAlloc = ctor.structInfo.sizeof + nX;
          xm = alloc(nAlloc) || toss("Allocation of", ctor.structName, "structure failed.");
          ownsPointer = true;
        }
        try {
          if (opt?.debugFlags) obj.debugFlags(opt.debugFlags);
          if (ctor.debugFlags.__flags.alloc) log("debug.alloc:", fill ? "" : "EXTERNAL", ctor.structName, "instance:", ctor.structInfo.sizeof, "bytes @" + xm);
          if (fill) heap().fill(0, Number(xm), Number(xm) + nAlloc);
          const ii = getInstanceHandle(obj);
          ii.p = xm;
          ii.ownsPointer = ownsPointer;
          ii.xb = nAlloc ? nAlloc - ctor.structInfo.sizeof : 0;
          ii.zod = !!opt?.zeroOnDispose;
          if (opt?.ondispose && opt.ondispose !== xm) obj.addOnDispose(opt.ondispose);
        } catch (e) {
          __freeStruct(ctor, obj, xm);
          throw e;
        }
      };
      const looksLikeASig = function f(sig) {
        f.rxSig1 ??= /^[ipPsjfdcC]$/;
        f.rxSig2 ??= /^[vipPsjfdcC]\([ipPsjfdcC]*\)$/;
        return f.rxSig1.test(sig) || f.rxSig2.test(sig);
      };
      const __adaptorsFor = function(who, createIfNeeded = true) {
        let x = this.get(who);
        if (!x && createIfNeeded) {
          x = [
            /* @__PURE__ */ Object.create(null),
            /* @__PURE__ */ Object.create(null),
            /* @__PURE__ */ Object.create(null)
          ];
          this.set(who, x);
        }
        return x;
      }.bind(/* @__PURE__ */ new WeakMap());
      const __adaptor = function(who, which, key, proxy) {
        const a = __adaptorsFor(who)[which];
        if (3 === arguments.length) return a[key];
        if (proxy) return a[key] = proxy;
        return delete a[key];
      };
      const __adaptGetter = function(key, ...args) {
        return __adaptor(this, 0, key, ...args);
      };
      const __affirmNotASig = function(ctx, key) {
        looksLikeASig(key) && toss(ctx, "(", key, ") collides with a data type signature.");
      };
      const __adaptSetter = function(key, ...args) {
        __affirmNotASig("Setter adaptor", key);
        return __adaptor(this, 1, key, ...args);
      };
      const __adaptStruct = function(key, ...args) {
        __affirmNotASig("Struct adaptor", key);
        return __adaptor(this, 2, key, ...args);
      };
      const __adaptStruct2 = function(who, key) {
        const si = "string" === typeof key ? __adaptor(who, 2, key) : key;
        if ("object" !== typeof si) {
          warn("adaptStruct2(", who, key, ")", si);
          toss("Invalid struct mapping object. Arg =", key, JSON.stringify(si));
        }
        return si;
      };
      const __memberKey = (k2) => memberPrefix + k2 + memberSuffix;
      const __memberKeyProp = rop(__memberKey);
      const __lookupMember = function(structInfo, memberName, tossIfNotFound = true) {
        let m = structInfo.members[memberName];
        if (!m && (memberPrefix || memberSuffix)) {
          for (const v2 of Object.values(structInfo.members)) if (v2.key === memberName) {
            m = v2;
            break;
          }
          if (!m && tossIfNotFound) toss(sPropName(structInfo.name || structInfo.structName, memberName), "is not a mapped struct member.");
        }
        return m;
      };
      const __memberSignature = (obj, memberName, tossIfNotFNotFound = true) => __lookupMember(obj.structInfo, memberName, tossIfNotFNotFound)?.signature;
      const __structMemberKeys = rop(function() {
        const a = [];
        for (const k2 of Object.keys(this.structInfo.members)) a.push(this.memberKey(k2));
        return a;
      });
      const __utf8Decoder = new TextDecoder();
      const __utf8Encoder = new TextEncoder();
      const __SAB = "undefined" === typeof SharedArrayBuffer ? function() {
      } : SharedArrayBuffer;
      const __maybeSlice = (typedArray, begin, end) => {
        if (8 === ptrSize) {
          begin = Number(begin);
          end = Number(end);
        }
        return typedArray.buffer instanceof __SAB ? typedArray.slice(begin, end) : typedArray.subarray(begin, end);
      };
      const __utf8Decode = (typedArray, begin, end) => __utf8Decoder.decode(__maybeSlice(typedArray, begin, end));
      const __memberIsString = function(obj, memberName, tossIfNotFound = false) {
        const m = __lookupMember(obj.structInfo, memberName, tossIfNotFound);
        return m && 1 === m.signature.length && "s" === m.signature[0] ? m : false;
      };
      const __affirmCStringSignature = function(member) {
        if ("s" === member.signature) return;
        toss("Invalid member type signature for C-string value:", JSON.stringify(member));
      };
      const __memberToJsString = function f(obj, memberName) {
        const m = __lookupMember(obj.structInfo, memberName, true);
        __affirmCStringSignature(m);
        const addr = obj[m.key];
        if (!addr) return null;
        let pos = addr;
        const mem = heap();
        for (; mem[pos] !== 0; ++pos) ;
        return addr === pos ? "" : __utf8Decode(mem, addr, pos);
      };
      const __addOnDispose = function(obj, ...v2) {
        if (obj.ondispose) {
          if (!Array.isArray(obj.ondispose)) obj.ondispose = [obj.ondispose];
        } else obj.ondispose = [];
        obj.ondispose.push(...v2);
      };
      const __allocCString = function(str2) {
        const u = __utf8Encoder.encode(str2);
        const mem = alloc(u.length + 1);
        if (!mem) toss("Allocation error while duplicating string:", str2);
        const h = heap();
        h.set(u, Number(mem));
        h[__ptrAdd(mem, u.length)] = 0;
        return mem;
      };
      const __setMemberCString = function(obj, memberName, str2) {
        const m = __lookupMember(obj.structInfo, memberName, true);
        __affirmCStringSignature(m);
        const mem = __allocCString(str2);
        obj[m.key] = mem;
        __addOnDispose(obj, mem);
        return obj;
      };
      const StructType = function StructType2(structName, structInfo) {
        if (arguments[2] !== rop) toss("Do not call the StructType constructor", "from client-level code.");
        Object.defineProperties(this, {
          structName: rop(structName),
          structInfo: rop(structInfo)
        });
      };
      StructType.prototype = Object.create(null, {
        dispose: rop(function() {
          __freeStruct(this.constructor, this);
        }),
        lookupMember: rop(function(memberName, tossIfNotFound = true) {
          return __lookupMember(this.structInfo, memberName, tossIfNotFound);
        }),
        memberToJsString: rop(function(memberName) {
          return __memberToJsString(this, memberName);
        }),
        memberIsString: rop(function(memberName, tossIfNotFound = true) {
          return __memberIsString(this, memberName, tossIfNotFound);
        }),
        memberKey: __memberKeyProp,
        memberKeys: __structMemberKeys,
        memberSignature: rop(function(memberName, tossIfNotFNotFound = true) {
          return __memberSignature(this, memberName, tossIfNotFNotFound);
        }),
        memoryDump: rop(function() {
          const ih = getInstanceHandle(this, false);
          const p = this.pointer;
          return p ? new Uint8Array(__maybeSlice(heap(), p, Number(p) + this.structInfo.sizeof + ih.xb)) : null;
        }),
        extraBytes: {
          configurable: false,
          enumerable: false,
          get: function() {
            return getInstanceHandle(this, false)?.xb ?? 0;
          }
        },
        zeroOnDispose: {
          configurable: false,
          enumerable: false,
          get: function() {
            return getInstanceHandle(this, false)?.zod ?? !!this.structInfo.zeroOnDispose;
          }
        },
        pointer: {
          configurable: false,
          enumerable: false,
          get: function() {
            return getInstanceHandle(this, false)?.p;
          },
          set: () => toss("Cannot assign the 'pointer' property of a struct.")
        },
        setMemberCString: rop(function(memberName, str2) {
          return __setMemberCString(this, memberName, str2);
        })
      });
      Object.assign(StructType.prototype, {
        addOnDispose: function(...v2) {
          __addOnDispose(this, ...v2);
          return this;
        },
        ownsOwnMemory: function() {
          return __objOwnsOwnMemory(this);
        }
      });
      Object.defineProperties(StructType, {
        allocCString: rop(__allocCString),
        isA: rop((v2) => v2 instanceof StructType),
        memberKey: __memberKeyProp
      });
      const memberGetterProxy = function(si) {
        const g = si.getter;
        return g ? g instanceof Function ? g : StructBinder.adaptGetter(g) : void 0;
      };
      const memberSetterProxy = function(si) {
        const s = si.setter;
        return s ? s instanceof Function ? s : StructBinder.adaptSetter(s) : void 0;
      };
      const makeMemberStructWrapper = function callee(ctor, name, si) {
        const __innerStructs = callee.innerStructs ??= /* @__PURE__ */ new Map();
        const key = ctor.memberKey(name);
        if (void 0 !== si.signature) toss("'signature' cannot be used on an embedded struct (", ctor.structName, ".", key, ").");
        if (memberSetterProxy(si)) toss("'set' and 'adaptSetter' are not permitted for nested struct members.");
        si.structName ??= ctor.structName + "::" + name;
        si.key = key;
        si.name = name;
        si.constructor = this.call(this, si.structName, si);
        const getterProxy = memberGetterProxy(si);
        const prop = nu({
          configurable: false,
          enumerable: false,
          set: __propThrowOnSet(ctor.structName, key),
          get: function() {
            const dbg = this.debugFlags.__flags;
            const p = this.pointer;
            const k2 = p + "." + key;
            let s = __innerStructs.get(k2);
            if (dbg.getter) log("debug.getter: k =", k2);
            if (!s) {
              s = new si.constructor(__ptrAdd(p, si.offset));
              __innerStructs.set(k2, s);
              this.addOnDispose(() => s.dispose());
              s.addOnDispose(() => __innerStructs.delete(k2));
            }
            if (getterProxy) s = getterProxy.call(this, name, s);
            if (dbg.getter) log("debug.getter: result =", s);
            return s;
          }
        });
        Object.defineProperty(ctor.prototype, key, prop);
      };
      const makeMemberWrapper = function f(ctor, name, si) {
        si = __adaptStruct2(this, si);
        if (si.members) return makeMemberStructWrapper.call(this, ctor, name, si);
        if (!f.cache) {
          f.cache = nu({
            getters: nu(),
            setters: nu(),
            sw: nu()
          });
          const a = [
            "i",
            "c",
            "C",
            "p",
            "P",
            "s",
            "f",
            "d"
          ];
          if (bigIntEnabled) a.push("j");
          for (const v2 of a) {
            f.cache.getters[v2] = sigDVGetter(v2);
            f.cache.setters[v2] = sigDVSetter(v2);
            f.cache.sw[v2] = sigDVSetWrapper(v2);
          }
          f.sigCheck = (obj, name2, key2, sig) => {
            if (Object.prototype.hasOwnProperty.call(obj, key2)) toss(obj.structName, "already has a property named", key2 + ".");
            looksLikeASig(sig) || toss("Malformed signature for", sPropName(obj.structName, name2) + ":", sig);
          };
        }
        const key = ctor.memberKey(name);
        f.sigCheck(ctor.prototype, name, key, si.signature);
        si.key = key;
        si.name = name;
        const sigGlyph = sigLetter(si.signature);
        const xPropName = sPropName(ctor.structName, key);
        const dbg = ctor.debugFlags.__flags;
        const getterProxy = memberGetterProxy(si);
        const prop = /* @__PURE__ */ Object.create(null);
        prop.configurable = false;
        prop.enumerable = false;
        prop.get = function() {
          if (dbg.getter) log("debug.getter:", f.cache.getters[sigGlyph], "for", sigIR(sigGlyph), xPropName, "@", this.pointer, "+", si.offset, "sz", si.sizeof);
          let rc = new DataView(heap().buffer, Number(this.pointer) + si.offset, si.sizeof)[f.cache.getters[sigGlyph]](0, isLittleEndian);
          if (getterProxy) rc = getterProxy.call(this, name, rc);
          if (dbg.getter) log("debug.getter:", xPropName, "result =", rc);
          return rc;
        };
        if (si.readOnly) prop.set = __propThrowOnSet(ctor.prototype.structName, key);
        else {
          const setterProxy = memberSetterProxy(si);
          prop.set = function(v2) {
            if (dbg.setter) log("debug.setter:", f.cache.setters[sigGlyph], "for", sigIR(sigGlyph), xPropName, "@", this.pointer, "+", si.offset, "sz", si.sizeof, v2);
            if (!this.pointer) toss("Cannot set native property on a disposed", this.structName, "instance.");
            if (setterProxy) v2 = setterProxy.call(this, name, v2);
            if (null === v2 || void 0 === v2) v2 = __NullPtr;
            else if (isPtrSig(si.signature) && !__isPtr(v2)) {
              if (isAutoPtrSig(si.signature) && v2 instanceof StructType) {
                v2 = v2.pointer || __NullPtr;
                if (dbg.setter) log("debug.setter:", xPropName, "resolved to", v2);
              } else toss("Invalid value for pointer-type", xPropName + ".");
            }
            new DataView(heap().buffer, Number(this.pointer) + si.offset, si.sizeof)[f.cache.setters[sigGlyph]](0, f.cache.sw[sigGlyph](v2), isLittleEndian);
          };
        }
        Object.defineProperty(ctor.prototype, key, prop);
      };
      const StructBinderImpl = function StructBinderImpl2(structName, si) {
        const StructCtor = function StructCtor2(arg) {
          if (!(this instanceof StructCtor2)) toss("The", structName, "constructor may only be called via 'new'.");
          __allocStruct(StructCtor2, this, ...arguments);
        };
        const thisBinder = this;
        const ads = (x) => {
          return "string" === typeof x && looksLikeASig(x) ? nu({ signature: x }) : __adaptStruct2(thisBinder, x);
        };
        if (1 === arguments.length) {
          si = ads(structName);
          structName = si.structName || si.name;
        } else if (2 === arguments.length) {
          si = ads(si);
          si.name ??= structName;
        } else si = ads(si);
        structName ??= si.structName;
        if (!structName) toss("Missing struct name. Pass it as the first argument", "or in structDescriptor.structName.");
        if (si.adaptor) for (const a of [
          ["struct", __adaptStruct],
          ["setter", __adaptSetter],
          ["getter", __adaptGetter]
        ]) {
          const ao = si.adaptor[a[0]];
          if (!ao) continue;
          for (const e of Object.entries(ao)) {
            const [key, proxy] = e;
            if ("struct" === a[0]) {
              if (!proxy || "object" !== typeof proxy) {
                error("Offending struct adaptor", si, ao);
                toss("Expecting an Object for struct adaptor", key);
              }
            } else if (!(proxy instanceof Function)) toss("Expecting a function for", a[0], "adaptor", key);
            if (a[1].call(thisBinder, e[0])) warn(structName, "is overriding adaptor", e[0]);
            a[1].call(thisBinder, e[0], e[1]);
          }
        }
        if (!si.members && !si.sizeof) si.sizeof = sigSize(si.signature);
        const debugFlags = rop(SBF.__makeDebugFlags(StructBinder.debugFlags));
        Object.defineProperties(StructCtor, {
          debugFlags,
          isA: rop((v2) => v2 instanceof StructCtor),
          memberKey: __memberKeyProp,
          memberKeys: __structMemberKeys,
          structInfo: rop(si),
          structName: rop(structName),
          ptrAdd: rop(__ptrAdd)
        });
        StructCtor.prototype = new StructType(structName, si, rop);
        Object.defineProperties(StructCtor.prototype, {
          debugFlags,
          constructor: rop(StructCtor),
          ptrAdd: rop(__ptrAddSelf)
        });
        let lastMember = false;
        let offset = 0;
        const autoCalc = !!si.autoCalcSizeOffset;
        if (!autoCalc) {
          if (!si.sizeof) toss(structName, "description is missing its sizeof property.");
        }
        si.offset ??= 0;
        for (const e of Object.entries(si.members || {})) {
          const [k2, v2] = e;
          const m = ads(v2);
          if (!m.members && !m.sizeof) {
            m.sizeof = sigSize(m.signature);
            if (!m.sizeof) toss(sPropName(structName, k2), "is missing a sizeof property.", m);
          }
          if (void 0 === m.offset) {
            if (autoCalc) m.offset = offset;
            else toss(sPropName(structName, k2), "is missing its offset.", JSON.stringify(m));
          }
          si.members[k2] = m;
          if (!lastMember || lastMember.offset < m.offset) lastMember = m;
          const oldAutoCalc = !!m.autoCalc;
          if (autoCalc) m.autoCalcSizeOffset = true;
          makeMemberWrapper.call(thisBinder, StructCtor, k2, m);
          if (oldAutoCalc) m.autoCalcSizeOffset = true;
          else delete m.autoCalcSizeOffset;
          offset += m.sizeof;
        }
        if (!lastMember) toss("No member property descriptions found.");
        if (!si.sizeof) si.sizeof = offset;
        if (si.sizeof === 1) si.signature === "c" || si.signature === "C" || toss("Unexpected sizeof==1 member", sPropName(structName, k), "with signature", si.signature);
        else {
          if (0 !== si.sizeof % 4) {
            warn("Invalid struct member description", si);
            toss(structName, "sizeof is not aligned. sizeof=" + si.sizeof);
          }
          if (0 !== si.offset % 4) {
            warn("Invalid struct member description", si);
            toss(structName, "offset is not aligned. offset=" + si.offset);
          }
        }
        if (si.sizeof < offset) {
          warn("Suspect struct descriptor:", si, "offset =", offset);
          toss("Mismatch in the calculated vs. the provided sizeof/offset info.", "Expected sizeof", offset, "but got", si.sizeof, "for", si);
        }
        delete si.autoCalcSizeOffset;
        return StructCtor;
      };
      const StructBinder = function StructBinder2(structName, structInfo) {
        return 1 == arguments.length ? StructBinderImpl.call(StructBinder2, structName) : StructBinderImpl.call(StructBinder2, structName, structInfo);
      };
      StructBinder.StructType = StructType;
      StructBinder.config = config;
      StructBinder.allocCString = __allocCString;
      StructBinder.adaptGetter = __adaptGetter;
      StructBinder.adaptSetter = __adaptSetter;
      StructBinder.adaptStruct = __adaptStruct;
      StructBinder.ptrAdd = __ptrAdd;
      if (!StructBinder.debugFlags) StructBinder.debugFlags = SBF.__makeDebugFlags(SBF.debugFlags);
      return StructBinder;
    };
    sqlite3ApiBootstrap.initializers.push(function(sqlite3) {
      "use strict";
      const toss = (...args) => {
        throw new Error(args.join(" "));
      };
      const capi = sqlite3.capi, wasm = sqlite3.wasm, util = sqlite3.util;
      WhWasmUtilInstaller(wasm);
      const bindingSignatures = {
        core: [
          [
            "sqlite3_aggregate_context",
            "void*",
            "sqlite3_context*",
            "int"
          ],
          [
            "sqlite3_backup_init",
            "sqlite3_backup*",
            "sqlite3*",
            "string",
            "sqlite3*",
            "string"
          ],
          [
            "sqlite3_backup_step",
            "int",
            "sqlite3_backup*",
            "int"
          ],
          [
            "sqlite3_backup_finish",
            "int",
            "sqlite3_backup*"
          ],
          [
            "sqlite3_backup_remaining",
            "int",
            "sqlite3_backup*"
          ],
          [
            "sqlite3_backup_pagecount",
            "int",
            "sqlite3_backup*"
          ],
          [
            "sqlite3_bind_double",
            "int",
            "sqlite3_stmt*",
            "int",
            "f64"
          ],
          [
            "sqlite3_bind_int",
            "int",
            "sqlite3_stmt*",
            "int",
            "int"
          ],
          [
            "sqlite3_bind_null",
            void 0,
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_bind_parameter_count",
            "int",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_bind_parameter_index",
            "int",
            "sqlite3_stmt*",
            "string"
          ],
          [
            "sqlite3_bind_parameter_name",
            "string",
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_bind_pointer",
            "int",
            "sqlite3_stmt*",
            "int",
            "*",
            "string:static",
            "*"
          ],
          [
            "sqlite3_bind_zeroblob",
            "int",
            "sqlite3_stmt*",
            "int",
            "int"
          ],
          [
            "sqlite3_busy_handler",
            "int",
            [
              "sqlite3*",
              new wasm.xWrap.FuncPtrAdapter({
                signature: "i(pi)",
                contextKey: (argv, argIndex) => argv[0]
              }),
              "*"
            ]
          ],
          [
            "sqlite3_busy_timeout",
            "int",
            "sqlite3*",
            "int"
          ],
          [
            "sqlite3_changes",
            "int",
            "sqlite3*"
          ],
          [
            "sqlite3_clear_bindings",
            "int",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_close_v2",
            "int",
            "sqlite3*"
          ],
          [
            "sqlite3_collation_needed",
            "int",
            "sqlite3*",
            "*",
            "*"
          ],
          [
            "sqlite3_column_blob",
            "*",
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_column_bytes",
            "int",
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_column_count",
            "int",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_column_decltype",
            "string",
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_column_double",
            "f64",
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_column_int",
            "int",
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_column_name",
            "string",
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_column_type",
            "int",
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_column_value",
            "sqlite3_value*",
            "sqlite3_stmt*",
            "int"
          ],
          [
            "sqlite3_commit_hook",
            "void*",
            [
              "sqlite3*",
              new wasm.xWrap.FuncPtrAdapter({
                name: "sqlite3_commit_hook",
                signature: "i(p)",
                contextKey: (argv) => argv[0]
              }),
              "*"
            ]
          ],
          [
            "sqlite3_compileoption_get",
            "string",
            "int"
          ],
          [
            "sqlite3_compileoption_used",
            "int",
            "string"
          ],
          [
            "sqlite3_complete",
            "int",
            "string:flexible"
          ],
          [
            "sqlite3_context_db_handle",
            "sqlite3*",
            "sqlite3_context*"
          ],
          [
            "sqlite3_data_count",
            "int",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_db_filename",
            "string",
            "sqlite3*",
            "string"
          ],
          [
            "sqlite3_db_handle",
            "sqlite3*",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_db_name",
            "string",
            "sqlite3*",
            "int"
          ],
          [
            "sqlite3_db_readonly",
            "int",
            "sqlite3*",
            "string"
          ],
          [
            "sqlite3_db_status",
            "int",
            "sqlite3*",
            "int",
            "*",
            "*",
            "int"
          ],
          [
            "sqlite3_errcode",
            "int",
            "sqlite3*"
          ],
          [
            "sqlite3_errmsg",
            "string",
            "sqlite3*"
          ],
          [
            "sqlite3_error_offset",
            "int",
            "sqlite3*"
          ],
          [
            "sqlite3_errstr",
            "string",
            "int"
          ],
          [
            "sqlite3_exec",
            "int",
            [
              "sqlite3*",
              "string:flexible",
              new wasm.xWrap.FuncPtrAdapter({
                signature: "i(pipp)",
                bindScope: "transient",
                callProxy: (callback) => {
                  let aNames;
                  return (pVoid, nCols, pColVals, pColNames) => {
                    try {
                      const aVals = wasm.cArgvToJs(nCols, pColVals);
                      if (!aNames) aNames = wasm.cArgvToJs(nCols, pColNames);
                      return callback(aVals, aNames) | 0;
                    } catch (e) {
                      return e.resultCode || capi.SQLITE_ERROR;
                    }
                  };
                }
              }),
              "*",
              "**"
            ]
          ],
          [
            "sqlite3_expanded_sql",
            "string",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_extended_errcode",
            "int",
            "sqlite3*"
          ],
          [
            "sqlite3_extended_result_codes",
            "int",
            "sqlite3*",
            "int"
          ],
          [
            "sqlite3_file_control",
            "int",
            "sqlite3*",
            "string",
            "int",
            "*"
          ],
          [
            "sqlite3_finalize",
            "int",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_free",
            void 0,
            "*"
          ],
          [
            "sqlite3_get_autocommit",
            "int",
            "sqlite3*"
          ],
          [
            "sqlite3_get_auxdata",
            "*",
            "sqlite3_context*",
            "int"
          ],
          ["sqlite3_initialize", void 0],
          [
            "sqlite3_interrupt",
            void 0,
            "sqlite3*"
          ],
          [
            "sqlite3_is_interrupted",
            "int",
            "sqlite3*"
          ],
          ["sqlite3_keyword_count", "int"],
          [
            "sqlite3_keyword_name",
            "int",
            [
              "int",
              "**",
              "*"
            ]
          ],
          [
            "sqlite3_keyword_check",
            "int",
            ["string", "int"]
          ],
          ["sqlite3_libversion", "string"],
          ["sqlite3_libversion_number", "int"],
          [
            "sqlite3_limit",
            "int",
            [
              "sqlite3*",
              "int",
              "int"
            ]
          ],
          [
            "sqlite3_malloc",
            "*",
            "int"
          ],
          [
            "sqlite3_next_stmt",
            "sqlite3_stmt*",
            ["sqlite3*", "sqlite3_stmt*"]
          ],
          [
            "sqlite3_open",
            "int",
            "string",
            "*"
          ],
          [
            "sqlite3_open_v2",
            "int",
            "string",
            "*",
            "int",
            "string"
          ],
          [
            "sqlite3_realloc",
            "*",
            "*",
            "int"
          ],
          [
            "sqlite3_reset",
            "int",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_result_blob",
            void 0,
            "sqlite3_context*",
            "*",
            "int",
            "*"
          ],
          [
            "sqlite3_result_double",
            void 0,
            "sqlite3_context*",
            "f64"
          ],
          [
            "sqlite3_result_error",
            void 0,
            "sqlite3_context*",
            "string",
            "int"
          ],
          [
            "sqlite3_result_error_code",
            void 0,
            "sqlite3_context*",
            "int"
          ],
          [
            "sqlite3_result_error_nomem",
            void 0,
            "sqlite3_context*"
          ],
          [
            "sqlite3_result_error_toobig",
            void 0,
            "sqlite3_context*"
          ],
          [
            "sqlite3_result_int",
            void 0,
            "sqlite3_context*",
            "int"
          ],
          [
            "sqlite3_result_null",
            void 0,
            "sqlite3_context*"
          ],
          [
            "sqlite3_result_pointer",
            void 0,
            "sqlite3_context*",
            "*",
            "string:static",
            "*"
          ],
          [
            "sqlite3_result_subtype",
            void 0,
            "sqlite3_value*",
            "int"
          ],
          [
            "sqlite3_result_text",
            void 0,
            "sqlite3_context*",
            "string",
            "int",
            "*"
          ],
          [
            "sqlite3_result_zeroblob",
            void 0,
            "sqlite3_context*",
            "int"
          ],
          [
            "sqlite3_rollback_hook",
            "void*",
            [
              "sqlite3*",
              new wasm.xWrap.FuncPtrAdapter({
                name: "sqlite3_rollback_hook",
                signature: "v(p)",
                contextKey: (argv) => argv[0]
              }),
              "*"
            ]
          ],
          [
            "sqlite3_set_auxdata",
            void 0,
            [
              "sqlite3_context*",
              "int",
              "*",
              "*"
            ]
          ],
          [
            "sqlite3_set_errmsg",
            "int",
            "sqlite3*",
            "int",
            "string"
          ],
          ["sqlite3_shutdown", void 0],
          ["sqlite3_sourceid", "string"],
          [
            "sqlite3_sql",
            "string",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_status",
            "int",
            "int",
            "*",
            "*",
            "int"
          ],
          [
            "sqlite3_step",
            "int",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_stmt_busy",
            "int",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_stmt_readonly",
            "int",
            "sqlite3_stmt*"
          ],
          [
            "sqlite3_stmt_status",
            "int",
            "sqlite3_stmt*",
            "int",
            "int"
          ],
          [
            "sqlite3_strglob",
            "int",
            "string",
            "string"
          ],
          [
            "sqlite3_stricmp",
            "int",
            "string",
            "string"
          ],
          [
            "sqlite3_strlike",
            "int",
            "string",
            "string",
            "int"
          ],
          [
            "sqlite3_strnicmp",
            "int",
            "string",
            "string",
            "int"
          ],
          [
            "sqlite3_table_column_metadata",
            "int",
            "sqlite3*",
            "string",
            "string",
            "string",
            "**",
            "**",
            "*",
            "*",
            "*"
          ],
          [
            "sqlite3_total_changes",
            "int",
            "sqlite3*"
          ],
          [
            "sqlite3_trace_v2",
            "int",
            [
              "sqlite3*",
              "int",
              new wasm.xWrap.FuncPtrAdapter({
                name: "sqlite3_trace_v2::callback",
                signature: "i(ippp)",
                contextKey: (argv, argIndex) => argv[0]
              }),
              "*"
            ]
          ],
          [
            "sqlite3_txn_state",
            "int",
            ["sqlite3*", "string"]
          ],
          [
            "sqlite3_uri_boolean",
            "int",
            "sqlite3_filename",
            "string",
            "int"
          ],
          [
            "sqlite3_uri_key",
            "string",
            "sqlite3_filename",
            "int"
          ],
          [
            "sqlite3_uri_parameter",
            "string",
            "sqlite3_filename",
            "string"
          ],
          [
            "sqlite3_user_data",
            "void*",
            "sqlite3_context*"
          ],
          [
            "sqlite3_value_blob",
            "*",
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_bytes",
            "int",
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_double",
            "f64",
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_dup",
            "sqlite3_value*",
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_free",
            void 0,
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_frombind",
            "int",
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_int",
            "int",
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_nochange",
            "int",
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_numeric_type",
            "int",
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_pointer",
            "*",
            "sqlite3_value*",
            "string:static"
          ],
          [
            "sqlite3_value_subtype",
            "int",
            "sqlite3_value*"
          ],
          [
            "sqlite3_value_type",
            "int",
            "sqlite3_value*"
          ],
          [
            "sqlite3_vfs_find",
            "*",
            "string"
          ],
          [
            "sqlite3_vfs_register",
            "int",
            "sqlite3_vfs*",
            "int"
          ],
          [
            "sqlite3_vfs_unregister",
            "int",
            "sqlite3_vfs*"
          ]
        ],
        /**
        Functions which require BigInt (int64) support are separated
        from the others because we need to conditionally bind them or
        apply dummy impls, depending on the capabilities of the
        environment.  (That said: we never actually build without
        BigInt support, and such builds are untested.)
        
        Not all of these functions directly require int64 but are only
        for use with APIs which require int64. For example, the
        vtab-related functions.
        */
        int64: [
          [
            "sqlite3_bind_int64",
            "int",
            [
              "sqlite3_stmt*",
              "int",
              "i64"
            ]
          ],
          [
            "sqlite3_changes64",
            "i64",
            ["sqlite3*"]
          ],
          [
            "sqlite3_column_int64",
            "i64",
            ["sqlite3_stmt*", "int"]
          ],
          [
            "sqlite3_deserialize",
            "int",
            "sqlite3*",
            "string",
            "*",
            "i64",
            "i64",
            "int"
          ],
          [
            "sqlite3_last_insert_rowid",
            "i64",
            ["sqlite3*"]
          ],
          [
            "sqlite3_malloc64",
            "*",
            "i64"
          ],
          [
            "sqlite3_msize",
            "i64",
            "*"
          ],
          [
            "sqlite3_overload_function",
            "int",
            [
              "sqlite3*",
              "string",
              "int"
            ]
          ],
          [
            "sqlite3_realloc64",
            "*",
            "*",
            "i64"
          ],
          [
            "sqlite3_result_int64",
            void 0,
            "*",
            "i64"
          ],
          [
            "sqlite3_result_zeroblob64",
            "int",
            "*",
            "i64"
          ],
          [
            "sqlite3_serialize",
            "*",
            "sqlite3*",
            "string",
            "*",
            "int"
          ],
          [
            "sqlite3_set_last_insert_rowid",
            void 0,
            ["sqlite3*", "i64"]
          ],
          [
            "sqlite3_status64",
            "int",
            "int",
            "*",
            "*",
            "int"
          ],
          [
            "sqlite3_db_status64",
            "int",
            "sqlite3*",
            "int",
            "*",
            "*",
            "int"
          ],
          [
            "sqlite3_total_changes64",
            "i64",
            ["sqlite3*"]
          ],
          [
            "sqlite3_update_hook",
            "*",
            [
              "sqlite3*",
              new wasm.xWrap.FuncPtrAdapter({
                name: "sqlite3_update_hook::callback",
                signature: "v(pippj)",
                contextKey: (argv) => argv[0],
                callProxy: (callback) => {
                  return (p, op, z0, z1, rowid) => {
                    callback(p, op, wasm.cstrToJs(z0), wasm.cstrToJs(z1), rowid);
                  };
                }
              }),
              "*"
            ]
          ],
          [
            "sqlite3_uri_int64",
            "i64",
            [
              "sqlite3_filename",
              "string",
              "i64"
            ]
          ],
          [
            "sqlite3_value_int64",
            "i64",
            "sqlite3_value*"
          ]
        ],
        /**
        Functions which are intended solely for API-internal use by the
        WASM components, not client code. These get installed into
        sqlite3.util. Some of them get exposed to clients via variants
        in sqlite3_js_...().
        
        2024-01-11: these were renamed, with two underscores in the
        prefix, to ensure that clients do not accidentally depend on
        them.  They have always been documented as internal-use-only,
        so no clients "should" be depending on the old names.
        */
        wasmInternal: [
          [
            "sqlite3__wasm_db_reset",
            "int",
            "sqlite3*"
          ],
          [
            "sqlite3__wasm_db_vfs",
            "sqlite3_vfs*",
            "sqlite3*",
            "string"
          ],
          [
            "sqlite3__wasm_vfs_create_file",
            "int",
            "sqlite3_vfs*",
            "string",
            "*",
            "int"
          ],
          [
            "sqlite3__wasm_posix_create_file",
            "int",
            "string",
            "*",
            "int"
          ],
          [
            "sqlite3__wasm_vfs_unlink",
            "int",
            "sqlite3_vfs*",
            "string"
          ],
          [
            "sqlite3__wasm_qfmt_token",
            "string:dealloc",
            "string",
            "int"
          ]
        ]
      };
      if (!!wasm.exports.sqlite3_progress_handler) bindingSignatures.core.push([
        "sqlite3_progress_handler",
        void 0,
        [
          "sqlite3*",
          "int",
          new wasm.xWrap.FuncPtrAdapter({
            name: "xProgressHandler",
            signature: "i(p)",
            bindScope: "context",
            contextKey: (argv, argIndex) => argv[0]
          }),
          "*"
        ]
      ]);
      if (!!wasm.exports.sqlite3_stmt_explain) bindingSignatures.core.push([
        "sqlite3_stmt_explain",
        "int",
        "sqlite3_stmt*",
        "int"
      ], [
        "sqlite3_stmt_isexplain",
        "int",
        "sqlite3_stmt*"
      ]);
      if (!!wasm.exports.sqlite3_set_authorizer) bindingSignatures.core.push([
        "sqlite3_set_authorizer",
        "int",
        [
          "sqlite3*",
          new wasm.xWrap.FuncPtrAdapter({
            name: "sqlite3_set_authorizer::xAuth",
            signature: "i(pissss)",
            contextKey: (argv, argIndex) => argv[0],
            /**
            We use callProxy here to ensure (A) that exceptions
            thrown from callback() have well-defined behavior and (B)
            that its result is coerced to an integer.
            */
            callProxy: (callback) => {
              return (pV, iCode, s0, s1, s2, s3) => {
                try {
                  s0 = s0 && wasm.cstrToJs(s0);
                  s1 = s1 && wasm.cstrToJs(s1);
                  s2 = s2 && wasm.cstrToJs(s2);
                  s3 = s3 && wasm.cstrToJs(s3);
                  return callback(pV, iCode, s0, s1, s2, s3) | 0;
                } catch (e) {
                  return e.resultCode || capi.SQLITE_ERROR;
                }
              };
            }
          }),
          "*"
        ]
      ]);
      if (!!wasm.exports.sqlite3_column_origin_name) bindingSignatures.core.push([
        "sqlite3_column_database_name",
        "string",
        "sqlite3_stmt*",
        "int"
      ], [
        "sqlite3_column_origin_name",
        "string",
        "sqlite3_stmt*",
        "int"
      ], [
        "sqlite3_column_table_name",
        "string",
        "sqlite3_stmt*",
        "int"
      ]);
      if (wasm.bigIntEnabled && !!wasm.exports.sqlite3_declare_vtab) bindingSignatures.int64.push([
        "sqlite3_create_module",
        "int",
        [
          "sqlite3*",
          "string",
          "sqlite3_module*",
          "*"
        ]
      ], [
        "sqlite3_create_module_v2",
        "int",
        [
          "sqlite3*",
          "string",
          "sqlite3_module*",
          "*",
          "*"
        ]
      ], [
        "sqlite3_declare_vtab",
        "int",
        ["sqlite3*", "string:flexible"]
      ], [
        "sqlite3_drop_modules",
        "int",
        ["sqlite3*", "**"]
      ], [
        "sqlite3_vtab_collation",
        "string",
        "sqlite3_index_info*",
        "int"
      ], [
        "sqlite3_vtab_distinct",
        "int",
        "sqlite3_index_info*"
      ], [
        "sqlite3_vtab_in",
        "int",
        "sqlite3_index_info*",
        "int",
        "int"
      ], [
        "sqlite3_vtab_in_first",
        "int",
        "sqlite3_value*",
        "**"
      ], [
        "sqlite3_vtab_in_next",
        "int",
        "sqlite3_value*",
        "**"
      ], [
        "sqlite3_vtab_nochange",
        "int",
        "sqlite3_context*"
      ], [
        "sqlite3_vtab_on_conflict",
        "int",
        "sqlite3*"
      ], [
        "sqlite3_vtab_rhs_value",
        "int",
        "sqlite3_index_info*",
        "int",
        "**"
      ]);
      if (wasm.bigIntEnabled && !!wasm.exports.sqlite3_preupdate_hook) bindingSignatures.int64.push([
        "sqlite3_preupdate_blobwrite",
        "int",
        "sqlite3*"
      ], [
        "sqlite3_preupdate_count",
        "int",
        "sqlite3*"
      ], [
        "sqlite3_preupdate_depth",
        "int",
        "sqlite3*"
      ], [
        "sqlite3_preupdate_hook",
        "*",
        [
          "sqlite3*",
          new wasm.xWrap.FuncPtrAdapter({
            name: "sqlite3_preupdate_hook",
            signature: "v(ppippjj)",
            contextKey: (argv) => argv[0],
            callProxy: (callback) => {
              return (p, db, op, zDb, zTbl, iKey1, iKey2) => {
                callback(p, db, op, wasm.cstrToJs(zDb), wasm.cstrToJs(zTbl), iKey1, iKey2);
              };
            }
          }),
          "*"
        ]
      ], [
        "sqlite3_preupdate_new",
        "int",
        [
          "sqlite3*",
          "int",
          "**"
        ]
      ], [
        "sqlite3_preupdate_old",
        "int",
        [
          "sqlite3*",
          "int",
          "**"
        ]
      ]);
      if (wasm.bigIntEnabled && !!wasm.exports.sqlite3changegroup_add && !!wasm.exports.sqlite3session_create && !!wasm.exports.sqlite3_preupdate_hook) {
        const __ipsProxy = {
          signature: "i(ps)",
          callProxy: (callback) => {
            return (p, s) => {
              try {
                return callback(p, wasm.cstrToJs(s)) | 0;
              } catch (e) {
                return e.resultCode || capi.SQLITE_ERROR;
              }
            };
          }
        };
        bindingSignatures.int64.push([
          "sqlite3changegroup_add",
          "int",
          [
            "sqlite3_changegroup*",
            "int",
            "void*"
          ]
        ], [
          "sqlite3changegroup_add_strm",
          "int",
          [
            "sqlite3_changegroup*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xInput",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*"
          ]
        ], [
          "sqlite3changegroup_delete",
          void 0,
          ["sqlite3_changegroup*"]
        ], [
          "sqlite3changegroup_new",
          "int",
          ["**"]
        ], [
          "sqlite3changegroup_output",
          "int",
          [
            "sqlite3_changegroup*",
            "int*",
            "**"
          ]
        ], [
          "sqlite3changegroup_output_strm",
          "int",
          [
            "sqlite3_changegroup*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xOutput",
              signature: "i(ppi)",
              bindScope: "transient"
            }),
            "void*"
          ]
        ], [
          "sqlite3changeset_apply",
          "int",
          [
            "sqlite3*",
            "int",
            "void*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xFilter",
              bindScope: "transient",
              ...__ipsProxy
            }),
            new wasm.xWrap.FuncPtrAdapter({
              name: "xConflict",
              signature: "i(pip)",
              bindScope: "transient"
            }),
            "void*"
          ]
        ], [
          "sqlite3changeset_apply_strm",
          "int",
          [
            "sqlite3*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xInput",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xFilter",
              bindScope: "transient",
              ...__ipsProxy
            }),
            new wasm.xWrap.FuncPtrAdapter({
              name: "xConflict",
              signature: "i(pip)",
              bindScope: "transient"
            }),
            "void*"
          ]
        ], [
          "sqlite3changeset_apply_v2",
          "int",
          [
            "sqlite3*",
            "int",
            "void*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xFilter",
              bindScope: "transient",
              ...__ipsProxy
            }),
            new wasm.xWrap.FuncPtrAdapter({
              name: "xConflict",
              signature: "i(pip)",
              bindScope: "transient"
            }),
            "void*",
            "**",
            "int*",
            "int"
          ]
        ], [
          "sqlite3changeset_apply_v2_strm",
          "int",
          [
            "sqlite3*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xInput",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xFilter",
              bindScope: "transient",
              ...__ipsProxy
            }),
            new wasm.xWrap.FuncPtrAdapter({
              name: "xConflict",
              signature: "i(pip)",
              bindScope: "transient"
            }),
            "void*",
            "**",
            "int*",
            "int"
          ]
        ], [
          "sqlite3changeset_apply_v3",
          "int",
          [
            "sqlite3*",
            "int",
            "void*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xFilter",
              signature: "i(pp)",
              bindScope: "transient"
            }),
            new wasm.xWrap.FuncPtrAdapter({
              name: "xConflict",
              signature: "i(pip)",
              bindScope: "transient"
            }),
            "void*",
            "**",
            "int*",
            "int"
          ]
        ], [
          "sqlite3changeset_apply_v3_strm",
          "int",
          [
            "sqlite3*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xInput",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xFilter",
              signature: "i(pp)",
              bindScope: "transient"
            }),
            new wasm.xWrap.FuncPtrAdapter({
              name: "xConflict",
              signature: "i(pip)",
              bindScope: "transient"
            }),
            "void*",
            "**",
            "int*",
            "int"
          ]
        ], [
          "sqlite3changeset_concat",
          "int",
          [
            "int",
            "void*",
            "int",
            "void*",
            "int*",
            "**"
          ]
        ], [
          "sqlite3changeset_concat_strm",
          "int",
          [
            new wasm.xWrap.FuncPtrAdapter({
              name: "xInputA",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xInputB",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xOutput",
              signature: "i(ppi)",
              bindScope: "transient"
            }),
            "void*"
          ]
        ], [
          "sqlite3changeset_conflict",
          "int",
          [
            "sqlite3_changeset_iter*",
            "int",
            "**"
          ]
        ], [
          "sqlite3changeset_finalize",
          "int",
          ["sqlite3_changeset_iter*"]
        ], [
          "sqlite3changeset_fk_conflicts",
          "int",
          ["sqlite3_changeset_iter*", "int*"]
        ], [
          "sqlite3changeset_invert",
          "int",
          [
            "int",
            "void*",
            "int*",
            "**"
          ]
        ], [
          "sqlite3changeset_invert_strm",
          "int",
          [
            new wasm.xWrap.FuncPtrAdapter({
              name: "xInput",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xOutput",
              signature: "i(ppi)",
              bindScope: "transient"
            }),
            "void*"
          ]
        ], [
          "sqlite3changeset_new",
          "int",
          [
            "sqlite3_changeset_iter*",
            "int",
            "**"
          ]
        ], [
          "sqlite3changeset_next",
          "int",
          ["sqlite3_changeset_iter*"]
        ], [
          "sqlite3changeset_old",
          "int",
          [
            "sqlite3_changeset_iter*",
            "int",
            "**"
          ]
        ], [
          "sqlite3changeset_op",
          "int",
          [
            "sqlite3_changeset_iter*",
            "**",
            "int*",
            "int*",
            "int*"
          ]
        ], [
          "sqlite3changeset_pk",
          "int",
          [
            "sqlite3_changeset_iter*",
            "**",
            "int*"
          ]
        ], [
          "sqlite3changeset_start",
          "int",
          [
            "**",
            "int",
            "*"
          ]
        ], [
          "sqlite3changeset_start_strm",
          "int",
          [
            "**",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xInput",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*"
          ]
        ], [
          "sqlite3changeset_start_v2",
          "int",
          [
            "**",
            "int",
            "*",
            "int"
          ]
        ], [
          "sqlite3changeset_start_v2_strm",
          "int",
          [
            "**",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xInput",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*",
            "int"
          ]
        ], [
          "sqlite3session_attach",
          "int",
          ["sqlite3_session*", "string"]
        ], [
          "sqlite3session_changeset",
          "int",
          [
            "sqlite3_session*",
            "int*",
            "**"
          ]
        ], [
          "sqlite3session_changeset_size",
          "i64",
          ["sqlite3_session*"]
        ], [
          "sqlite3session_changeset_strm",
          "int",
          [
            "sqlite3_session*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xOutput",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*"
          ]
        ], [
          "sqlite3session_config",
          "int",
          ["int", "void*"]
        ], [
          "sqlite3session_create",
          "int",
          [
            "sqlite3*",
            "string",
            "**"
          ]
        ], [
          "sqlite3session_diff",
          "int",
          [
            "sqlite3_session*",
            "string",
            "string",
            "**"
          ]
        ], [
          "sqlite3session_enable",
          "int",
          ["sqlite3_session*", "int"]
        ], [
          "sqlite3session_indirect",
          "int",
          ["sqlite3_session*", "int"]
        ], [
          "sqlite3session_isempty",
          "int",
          ["sqlite3_session*"]
        ], [
          "sqlite3session_memory_used",
          "i64",
          ["sqlite3_session*"]
        ], [
          "sqlite3session_object_config",
          "int",
          [
            "sqlite3_session*",
            "int",
            "void*"
          ]
        ], [
          "sqlite3session_patchset",
          "int",
          [
            "sqlite3_session*",
            "*",
            "**"
          ]
        ], [
          "sqlite3session_patchset_strm",
          "int",
          [
            "sqlite3_session*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xOutput",
              signature: "i(ppp)",
              bindScope: "transient"
            }),
            "void*"
          ]
        ], [
          "sqlite3session_table_filter",
          void 0,
          [
            "sqlite3_session*",
            new wasm.xWrap.FuncPtrAdapter({
              name: "xFilter",
              ...__ipsProxy,
              contextKey: (argv, argIndex) => argv[0]
            }),
            "*"
          ]
        ]);
      }
      sqlite3.StructBinder = Jaccwabyt({
        heap: wasm.heap8u,
        alloc: wasm.alloc,
        dealloc: wasm.dealloc,
        bigIntEnabled: wasm.bigIntEnabled,
        pointerIR: wasm.ptr.ir,
        memberPrefix: "$"
      });
      {
        const __xString = wasm.xWrap.argAdapter("string");
        wasm.xWrap.argAdapter("string:flexible", (v2) => __xString(util.flexibleString(v2)));
        wasm.xWrap.argAdapter("string:static", function(v2) {
          if (wasm.isPtr(v2)) return v2;
          v2 = "" + v2;
          return this[v2] ??= wasm.allocCString(v2);
        }.bind(/* @__PURE__ */ Object.create(null)));
        const __xArgPtr = wasm.xWrap.argAdapter("*");
        const nilType = function() {
        };
        wasm.xWrap.argAdapter("sqlite3_filename", __xArgPtr)("sqlite3_backup*", __xArgPtr)("sqlite3_context*", __xArgPtr)("sqlite3_value*", __xArgPtr)("void*", __xArgPtr)("sqlite3_changegroup*", __xArgPtr)("sqlite3_changeset_iter*", __xArgPtr)("sqlite3_session*", __xArgPtr)("sqlite3_stmt*", (v2) => __xArgPtr(v2 instanceof (sqlite3?.oo1?.Stmt || nilType) ? v2.pointer : v2))("sqlite3*", (v2) => __xArgPtr(v2 instanceof (sqlite3?.oo1?.DB || nilType) ? v2.pointer : v2))("sqlite3_vfs*", (v2) => {
          if ("string" === typeof v2) return capi.sqlite3_vfs_find(v2) || sqlite3.SQLite3Error.toss(capi.SQLITE_NOTFOUND, "Unknown sqlite3_vfs name:", v2);
          return __xArgPtr(v2 instanceof (capi.sqlite3_vfs || nilType) ? v2.pointer : v2);
        });
        if (wasm.exports.sqlite3_declare_vtab) wasm.xWrap.argAdapter("sqlite3_index_info*", (v2) => __xArgPtr(v2 instanceof (capi.sqlite3_index_info || nilType) ? v2.pointer : v2))("sqlite3_module*", (v2) => __xArgPtr(v2 instanceof (capi.sqlite3_module || nilType) ? v2.pointer : v2));
        const __xRcPtr = wasm.xWrap.resultAdapter("*");
        wasm.xWrap.resultAdapter("sqlite3*", __xRcPtr)("sqlite3_backup*", __xRcPtr)("sqlite3_context*", __xRcPtr)("sqlite3_stmt*", __xRcPtr)("sqlite3_value*", __xRcPtr)("sqlite3_vfs*", __xRcPtr)("void*", __xRcPtr);
        for (const e of bindingSignatures.core) capi[e[0]] = wasm.xWrap.apply(null, e);
        for (const e of bindingSignatures.wasmInternal) util[e[0]] = wasm.xWrap.apply(null, e);
        for (const e of bindingSignatures.int64) capi[e[0]] = wasm.bigIntEnabled ? wasm.xWrap.apply(null, e) : () => toss(e[0] + "() is unavailable due to lack", "of BigInt support in this build.");
        delete bindingSignatures.core;
        delete bindingSignatures.int64;
        delete bindingSignatures.wasmInternal;
        util.sqlite3__wasm_db_error = function(pDb2, resultCode, message) {
          if (!pDb2) return capi.SQLITE_MISUSE;
          if (resultCode instanceof sqlite3.WasmAllocError) {
            resultCode = capi.SQLITE_NOMEM;
            message = 0;
          } else if (resultCode instanceof Error) {
            message = message || "" + resultCode;
            resultCode = resultCode.resultCode || capi.SQLITE_ERROR;
          }
          return capi.sqlite3_set_errmsg(pDb2, resultCode, message) || resultCode;
        };
      }
      {
        const cJson = wasm.xCall("sqlite3__wasm_enum_json");
        if (!cJson) toss("Maintenance required: increase sqlite3__wasm_enum_json()'s", "static buffer size!");
        const j = wasm.cstrToJs(cJson);
        wasm.ctype = JSON.parse(j);
        if (wasm.exports.sqlite3__wasm_disposal_notifier) {
          util.disposers = Object.assign(/* @__PURE__ */ Object.create(null), {
            db: [],
            stmt: []
          });
          util.disposers[1] = util.disposers.db;
          util.disposers[2] = util.disposers.stmt;
          const funcNr = wasm.installFunction("v(ip)", (tid, ptr) => {
            const li = util.disposers[tid] ?? toss("Internal bug: invalid disposal type ID", tid);
            for (const d of li) try {
              d(ptr);
            } catch (e) {
              sqlite3.config.error("on-dispose handler type", tid, "threw:", e, d);
            }
          });
          wasm.pokePtr(wasm.exports.sqlite3__wasm_disposal_notifier(), funcNr);
        } else toss("Expecting WasmDisposalNotifier to have been exported.");
        const defineGroups = [
          "access",
          "authorizer",
          "blobFinalizers",
          "changeset",
          "config",
          "dataTypes",
          "dbConfig",
          "dbStatus",
          "encodings",
          "fcntl",
          "flock",
          "ioCap",
          "limits",
          "openFlags",
          "prepareFlags",
          "resultCodes",
          "sqlite3Status",
          "stmtStatus",
          "syncFlags",
          "trace",
          "txnState",
          "udfFlags",
          "version"
        ];
        if (wasm.bigIntEnabled) defineGroups.push("serialize", "session", "vtab");
        for (const t2 of defineGroups) for (const e of Object.entries(wasm.ctype[t2])) capi[e[0]] = e[1];
        if (!wasm.functionEntry(capi.SQLITE_WASM_DEALLOC)) toss("Internal error: cannot resolve exported function", "entry SQLITE_WASM_DEALLOC (==" + capi.SQLITE_WASM_DEALLOC + ").");
        const __rcMap = /* @__PURE__ */ Object.create(null);
        for (const e of Object.entries(wasm.ctype["resultCodes"])) __rcMap[e[1]] = e[0];
        capi.sqlite3_js_rc_str = (rc) => __rcMap[rc];
        const notThese = Object.assign(/* @__PURE__ */ Object.create(null), {
          WasmTestStruct: true,
          WasmDisposalNotifier: true,
          sqlite3_index_info: !wasm.bigIntEnabled,
          sqlite3_index_constraint: !wasm.bigIntEnabled,
          sqlite3_index_orderby: !wasm.bigIntEnabled,
          sqlite3_index_constraint_usage: !wasm.bigIntEnabled
        });
        for (const s of wasm.ctype.structs) if (!notThese[s.name]) capi[s.name] = sqlite3.StructBinder(s);
        if (capi.sqlite3_index_info) {
          for (const k2 of [
            "sqlite3_index_constraint",
            "sqlite3_index_orderby",
            "sqlite3_index_constraint_usage"
          ]) {
            capi.sqlite3_index_info[k2] = capi[k2];
            delete capi[k2];
          }
          capi.sqlite3_vtab_config = wasm.xWrap("sqlite3__wasm_vtab_config", "int", [
            "sqlite3*",
            "int",
            "int"
          ]);
        }
      }
      const __dbArgcMismatch = (pDb2, f, n) => {
        return util.sqlite3__wasm_db_error(pDb2, capi.SQLITE_MISUSE, f + "() requires " + n + " argument" + (1 === n ? "" : "s") + ".");
      };
      const __errEncoding = (pDb2) => {
        return util.sqlite3__wasm_db_error(pDb2, capi.SQLITE_FORMAT, "SQLITE_UTF8 is the only supported encoding.");
      };
      const __argPDb = wasm.xWrap.argAdapter("sqlite3*");
      const __argStr = (str2) => wasm.isPtr(str2) ? wasm.cstrToJs(str2) : str2;
      const __dbCleanupMap = function(pDb2, mode) {
        pDb2 = __argPDb(pDb2);
        let m = this.dbMap.get(pDb2);
        if (!mode) {
          this.dbMap.delete(pDb2);
          return m;
        } else if (!m && mode > 0) this.dbMap.set(pDb2, m = /* @__PURE__ */ Object.create(null));
        return m;
      }.bind(Object.assign(/* @__PURE__ */ Object.create(null), { dbMap: /* @__PURE__ */ new Map() }));
      __dbCleanupMap.addCollation = function(pDb2, name) {
        const m = __dbCleanupMap(pDb2, 1);
        if (!m.collation) m.collation = /* @__PURE__ */ new Set();
        m.collation.add(__argStr(name).toLowerCase());
      };
      __dbCleanupMap._addUDF = function(pDb2, name, arity, map) {
        name = __argStr(name).toLowerCase();
        let u = map.get(name);
        if (!u) map.set(name, u = /* @__PURE__ */ new Set());
        u.add(arity < 0 ? -1 : arity);
      };
      __dbCleanupMap.addFunction = function(pDb2, name, arity) {
        const m = __dbCleanupMap(pDb2, 1);
        if (!m.udf) m.udf = /* @__PURE__ */ new Map();
        this._addUDF(pDb2, name, arity, m.udf);
      };
      if (wasm.exports.sqlite3_create_window_function) __dbCleanupMap.addWindowFunc = function(pDb2, name, arity) {
        const m = __dbCleanupMap(pDb2, 1);
        if (!m.wudf) m.wudf = /* @__PURE__ */ new Map();
        this._addUDF(pDb2, name, arity, m.wudf);
      };
      __dbCleanupMap.cleanup = function(pDb2) {
        pDb2 = __argPDb(pDb2);
        for (const obj of [
          ["sqlite3_busy_handler", 3],
          ["sqlite3_commit_hook", 3],
          ["sqlite3_preupdate_hook", 3],
          ["sqlite3_progress_handler", 4],
          ["sqlite3_rollback_hook", 3],
          ["sqlite3_set_authorizer", 3],
          ["sqlite3_trace_v2", 4],
          ["sqlite3_update_hook", 3]
        ]) {
          const [name, arity] = obj;
          if (!wasm.exports[name]) continue;
          const closeArgs = [pDb2];
          closeArgs.length = arity;
          try {
            capi[name](...closeArgs);
          } catch (e) {
            sqlite3.config.warn("close-time call of", name + "(", closeArgs, ") threw:", e);
          }
        }
        const m = __dbCleanupMap(pDb2, 0);
        if (!m) return;
        if (m.collation) {
          for (const name of m.collation) try {
            capi.sqlite3_create_collation_v2(pDb2, name, capi.SQLITE_UTF8, 0, 0, 0);
          } catch (e) {
          }
          delete m.collation;
        }
        let i = 0;
        for (; i < 2; ++i) {
          const fmap = i ? m.wudf : m.udf;
          if (!fmap) continue;
          const func = i ? capi.sqlite3_create_window_function : capi.sqlite3_create_function_v2;
          for (const e of fmap) {
            const name = e[0], arities = e[1];
            const fargs = [
              pDb2,
              name,
              0,
              capi.SQLITE_UTF8,
              0,
              0,
              0,
              0,
              0
            ];
            if (i) fargs.push(0);
            for (const arity of arities) try {
              fargs[2] = arity;
              func.apply(null, fargs);
            } catch (e2) {
            }
            arities.clear();
          }
          fmap.clear();
        }
        delete m.udf;
        delete m.wudf;
      };
      util.disposers.db.push(__dbCleanupMap.cleanup);
      if (capi.sqlite3session_create) {
        const __sqlite3SessionDelete = wasm.xWrap("sqlite3session_delete", void 0, ["sqlite3_session*"]);
        capi.sqlite3session_delete = function(pSession) {
          if (1 !== arguments.length) return __dbArgcMismatch(pDb, "sqlite3session_delete", 1);
          else if (pSession) capi.sqlite3session_table_filter(pSession, 0, 0);
          __sqlite3SessionDelete(pSession);
        };
      }
      {
        const contextKey = (argv, argIndex) => {
          return "argv[" + argIndex + "]:" + argv[0] + ":" + wasm.cstrToJs(argv[1]).toLowerCase();
        };
        const __sqlite3CreateCollationV2 = wasm.xWrap("sqlite3_create_collation_v2", "int", [
          "sqlite3*",
          "string",
          "int",
          "*",
          new wasm.xWrap.FuncPtrAdapter({
            name: "xCompare",
            signature: "i(pipip)",
            contextKey
          }),
          new wasm.xWrap.FuncPtrAdapter({
            name: "xDestroy",
            signature: "v(p)",
            contextKey
          })
        ]);
        capi.sqlite3_create_collation_v2 = function(pDb2, zName, eTextRep, pArg, xCompare, xDestroy) {
          if (6 !== arguments.length) return __dbArgcMismatch(pDb2, "sqlite3_create_collation_v2", 6);
          else if (0 === (eTextRep & 15)) eTextRep |= capi.SQLITE_UTF8;
          else if (capi.SQLITE_UTF8 !== (eTextRep & 15)) return __errEncoding(pDb2);
          try {
            const rc = __sqlite3CreateCollationV2(pDb2, zName, eTextRep, pArg, xCompare, xDestroy);
            if (0 === rc && xCompare instanceof Function) __dbCleanupMap.addCollation(pDb2, zName);
            return rc;
          } catch (e) {
            return util.sqlite3__wasm_db_error(pDb2, e);
          }
        };
        capi.sqlite3_create_collation = (pDb2, zName, eTextRep, pArg, xCompare) => {
          return 5 === arguments.length ? capi.sqlite3_create_collation_v2(pDb2, zName, eTextRep, pArg, xCompare, 0) : __dbArgcMismatch(pDb2, "sqlite3_create_collation", 5);
        };
      }
      {
        const contextKey = function(argv, argIndex) {
          return argv[0] + ":" + (argv[2] < 0 ? -1 : argv[2]) + ":" + argIndex + ":" + wasm.cstrToJs(argv[1]).toLowerCase();
        };
        const __cfProxy = Object.assign(/* @__PURE__ */ Object.create(null), {
          xInverseAndStep: {
            signature: "v(pip)",
            contextKey,
            callProxy: (callback) => {
              return (pCtx, argc, pArgv) => {
                try {
                  callback(pCtx, ...capi.sqlite3_values_to_js(argc, pArgv));
                } catch (e) {
                  capi.sqlite3_result_error_js(pCtx, e);
                }
              };
            }
          },
          xFinalAndValue: {
            signature: "v(p)",
            contextKey,
            callProxy: (callback) => {
              return (pCtx) => {
                try {
                  capi.sqlite3_result_js(pCtx, callback(pCtx));
                } catch (e) {
                  capi.sqlite3_result_error_js(pCtx, e);
                }
              };
            }
          },
          xFunc: {
            signature: "v(pip)",
            contextKey,
            callProxy: (callback) => {
              return (pCtx, argc, pArgv) => {
                try {
                  capi.sqlite3_result_js(pCtx, callback(pCtx, ...capi.sqlite3_values_to_js(argc, pArgv)));
                } catch (e) {
                  capi.sqlite3_result_error_js(pCtx, e);
                }
              };
            }
          },
          xDestroy: {
            signature: "v(p)",
            contextKey,
            callProxy: (callback) => {
              return (pVoid) => {
                try {
                  callback(pVoid);
                } catch (e) {
                  sqlite3.config.error("UDF xDestroy(", pVoid, ") threw:", e);
                }
              };
            }
          }
        });
        const __sqlite3CreateFunction = wasm.xWrap("sqlite3_create_function_v2", "int", [
          "sqlite3*",
          "string",
          "int",
          "int",
          "*",
          new wasm.xWrap.FuncPtrAdapter({
            name: "xFunc",
            ...__cfProxy.xFunc
          }),
          new wasm.xWrap.FuncPtrAdapter({
            name: "xStep",
            ...__cfProxy.xInverseAndStep
          }),
          new wasm.xWrap.FuncPtrAdapter({
            name: "xFinal",
            ...__cfProxy.xFinalAndValue
          }),
          new wasm.xWrap.FuncPtrAdapter({
            name: "xDestroy",
            ...__cfProxy.xDestroy
          })
        ]);
        const __sqlite3CreateWindowFunction = wasm.exports.sqlite3_create_window_function ? wasm.xWrap("sqlite3_create_window_function", "int", [
          "sqlite3*",
          "string",
          "int",
          "int",
          "*",
          new wasm.xWrap.FuncPtrAdapter({
            name: "xStep",
            ...__cfProxy.xInverseAndStep
          }),
          new wasm.xWrap.FuncPtrAdapter({
            name: "xFinal",
            ...__cfProxy.xFinalAndValue
          }),
          new wasm.xWrap.FuncPtrAdapter({
            name: "xValue",
            ...__cfProxy.xFinalAndValue
          }),
          new wasm.xWrap.FuncPtrAdapter({
            name: "xInverse",
            ...__cfProxy.xInverseAndStep
          }),
          new wasm.xWrap.FuncPtrAdapter({
            name: "xDestroy",
            ...__cfProxy.xDestroy
          })
        ]) : void 0;
        capi.sqlite3_create_function_v2 = function f(pDb2, funcName, nArg, eTextRep, pApp, xFunc, xStep, xFinal, xDestroy) {
          if (f.length !== arguments.length) return __dbArgcMismatch(pDb2, "sqlite3_create_function_v2", f.length);
          else if (0 === (eTextRep & 15)) eTextRep |= capi.SQLITE_UTF8;
          else if (capi.SQLITE_UTF8 !== (eTextRep & 15)) return __errEncoding(pDb2);
          try {
            const rc = __sqlite3CreateFunction(pDb2, funcName, nArg, eTextRep, pApp, xFunc, xStep, xFinal, xDestroy);
            if (0 === rc && (xFunc instanceof Function || xStep instanceof Function || xFinal instanceof Function || xDestroy instanceof Function)) __dbCleanupMap.addFunction(pDb2, funcName, nArg);
            return rc;
          } catch (e) {
            sqlite3.config.error("sqlite3_create_function_v2() setup threw:", e);
            return util.sqlite3__wasm_db_error(pDb2, e, "Creation of UDF threw: " + e);
          }
        };
        capi.sqlite3_create_function = function f(pDb2, funcName, nArg, eTextRep, pApp, xFunc, xStep, xFinal) {
          return f.length === arguments.length ? capi.sqlite3_create_function_v2(pDb2, funcName, nArg, eTextRep, pApp, xFunc, xStep, xFinal, 0) : __dbArgcMismatch(pDb2, "sqlite3_create_function", f.length);
        };
        if (__sqlite3CreateWindowFunction) capi.sqlite3_create_window_function = function f(pDb2, funcName, nArg, eTextRep, pApp, xStep, xFinal, xValue, xInverse, xDestroy) {
          if (f.length !== arguments.length) return __dbArgcMismatch(pDb2, "sqlite3_create_window_function", f.length);
          else if (0 === (eTextRep & 15)) eTextRep |= capi.SQLITE_UTF8;
          else if (capi.SQLITE_UTF8 !== (eTextRep & 15)) return __errEncoding(pDb2);
          try {
            const rc = __sqlite3CreateWindowFunction(pDb2, funcName, nArg, eTextRep, pApp, xStep, xFinal, xValue, xInverse, xDestroy);
            if (0 === rc && (xStep instanceof Function || xFinal instanceof Function || xValue instanceof Function || xInverse instanceof Function || xDestroy instanceof Function)) __dbCleanupMap.addWindowFunc(pDb2, funcName, nArg);
            return rc;
          } catch (e) {
            sqlite3.config.error("sqlite3_create_window_function() setup threw:", e);
            return util.sqlite3__wasm_db_error(pDb2, e, "Creation of UDF threw: " + e);
          }
        };
        else delete capi.sqlite3_create_window_function;
        capi.sqlite3_create_function_v2.udfSetResult = capi.sqlite3_create_function.udfSetResult = capi.sqlite3_result_js;
        if (capi.sqlite3_create_window_function) capi.sqlite3_create_window_function.udfSetResult = capi.sqlite3_result_js;
        capi.sqlite3_create_function_v2.udfConvertArgs = capi.sqlite3_create_function.udfConvertArgs = capi.sqlite3_values_to_js;
        if (capi.sqlite3_create_window_function) capi.sqlite3_create_window_function.udfConvertArgs = capi.sqlite3_values_to_js;
        capi.sqlite3_create_function_v2.udfSetError = capi.sqlite3_create_function.udfSetError = capi.sqlite3_result_error_js;
        if (capi.sqlite3_create_window_function) capi.sqlite3_create_window_function.udfSetError = capi.sqlite3_result_error_js;
      }
      wasm.xWrap.FuncPtrAdapter.warnOnUse = true;
      {
        const __flexiString = (v2, n) => {
          if ("string" === typeof v2) n = -1;
          else if (util.isSQLableTypedArray(v2)) {
            n = v2.byteLength;
            v2 = wasm.typedArrayToString(v2 instanceof ArrayBuffer ? new Uint8Array(v2) : v2);
          } else if (Array.isArray(v2)) {
            v2 = v2.join("");
            n = -1;
          }
          return [v2, n];
        };
        const __prepare = {
          /**
          This binding expects a JS string as its 2nd argument and
          null as its final argument. In order to compile multiple
          statements from a single string, the "full" impl (see
          below) must be used.
          */
          basic: wasm.xWrap("sqlite3_prepare_v3", "int", [
            "sqlite3*",
            "string",
            "int",
            "int",
            "**",
            "**"
          ]),
          /**
          Impl which requires that the 2nd argument be a pointer to the
          SQL string, instead of being converted to a JS string. This
          variant is necessary for cases where we require a non-NULL
          value for the final argument (prepare/step of multiple
          statements from one input string). For simpler cases, where
          only the first statement in the SQL string is required, the
          wrapper named sqlite3_prepare_v2() is sufficient and easier
          to use because it doesn't require dealing with pointers.
          */
          full: wasm.xWrap("sqlite3_prepare_v3", "int", [
            "sqlite3*",
            "*",
            "int",
            "int",
            "**",
            "**"
          ])
        };
        capi.sqlite3_prepare_v3 = function f(pDb2, sql, sqlLen, prepFlags, ppStmt, pzTail) {
          if (f.length !== arguments.length) return __dbArgcMismatch(pDb2, "sqlite3_prepare_v3", f.length);
          const [xSql, xSqlLen] = __flexiString(sql, Number(sqlLen));
          switch (typeof xSql) {
            case "string":
              return __prepare.basic(pDb2, xSql, xSqlLen, prepFlags, ppStmt, null);
            case typeof wasm.ptr.null:
              return __prepare.full(pDb2, wasm.ptr.coerce(xSql), xSqlLen, prepFlags, ppStmt, pzTail);
            default:
              return util.sqlite3__wasm_db_error(pDb2, capi.SQLITE_MISUSE, "Invalid SQL argument type for sqlite3_prepare_v2/v3(). typeof=" + typeof xSql);
          }
        };
        capi.sqlite3_prepare_v2 = function f(pDb2, sql, sqlLen, ppStmt, pzTail) {
          return f.length === arguments.length ? capi.sqlite3_prepare_v3(pDb2, sql, sqlLen, 0, ppStmt, pzTail) : __dbArgcMismatch(pDb2, "sqlite3_prepare_v2", f.length);
        };
      }
      {
        const __bindText = wasm.xWrap("sqlite3_bind_text", "int", [
          "sqlite3_stmt*",
          "int",
          "string",
          "int",
          "*"
        ]);
        const __bindBlob = wasm.xWrap("sqlite3_bind_blob", "int", [
          "sqlite3_stmt*",
          "int",
          "*",
          "int",
          "*"
        ]);
        capi.sqlite3_bind_text = function f(pStmt, iCol, text, nText, xDestroy) {
          if (f.length !== arguments.length) return __dbArgcMismatch(capi.sqlite3_db_handle(pStmt), "sqlite3_bind_text", f.length);
          else if (wasm.isPtr(text) || null === text) return __bindText(pStmt, iCol, text, nText, xDestroy);
          else if (text instanceof ArrayBuffer) text = new Uint8Array(text);
          else if (Array.isArray(text)) text = text.join("");
          let p, n;
          try {
            if (util.isSQLableTypedArray(text)) {
              p = wasm.allocFromTypedArray(text);
              n = text.byteLength;
            } else if ("string" === typeof text) [p, n] = wasm.allocCString(text, true);
            else return util.sqlite3__wasm_db_error(capi.sqlite3_db_handle(pStmt), capi.SQLITE_MISUSE, "Invalid 3rd argument type for sqlite3_bind_text().");
            return __bindText(pStmt, iCol, p, n, capi.SQLITE_WASM_DEALLOC);
          } catch (e) {
            wasm.dealloc(p);
            return util.sqlite3__wasm_db_error(capi.sqlite3_db_handle(pStmt), e);
          }
        };
        capi.sqlite3_bind_blob = function f(pStmt, iCol, pMem, nMem, xDestroy) {
          if (f.length !== arguments.length) return __dbArgcMismatch(capi.sqlite3_db_handle(pStmt), "sqlite3_bind_blob", f.length);
          else if (wasm.isPtr(pMem) || null === pMem) return __bindBlob(pStmt, iCol, pMem, nMem, xDestroy);
          else if (pMem instanceof ArrayBuffer) pMem = new Uint8Array(pMem);
          else if (Array.isArray(pMem)) pMem = pMem.join("");
          let p, n;
          try {
            if (util.isBindableTypedArray(pMem)) {
              p = wasm.allocFromTypedArray(pMem);
              n = nMem >= 0 ? nMem : pMem.byteLength;
            } else if ("string" === typeof pMem) [p, n] = wasm.allocCString(pMem, true);
            else return util.sqlite3__wasm_db_error(capi.sqlite3_db_handle(pStmt), capi.SQLITE_MISUSE, "Invalid 3rd argument type for sqlite3_bind_blob().");
            return __bindBlob(pStmt, iCol, p, n, capi.SQLITE_WASM_DEALLOC);
          } catch (e) {
            wasm.dealloc(p);
            return util.sqlite3__wasm_db_error(capi.sqlite3_db_handle(pStmt), e);
          }
        };
      }
      if (!capi.sqlite3_column_text) {
        const argStmt = wasm.xWrap.argAdapter("sqlite3_stmt*"), argInt = wasm.xWrap.argAdapter("int"), argValue = wasm.xWrap.argAdapter("sqlite3_value*"), newStr = (cstr, n) => wasm.typedArrayToString(wasm.heap8u(), Number(cstr), Number(cstr) + n);
        capi.sqlite3_column_text = function(stmt, colIndex) {
          const a0 = argStmt(stmt), a1 = argInt(colIndex);
          const cstr = wasm.exports.sqlite3_column_text(a0, a1);
          return cstr ? newStr(cstr, wasm.exports.sqlite3_column_bytes(a0, a1)) : null;
        };
        capi.sqlite3_value_text = function(val) {
          const a0 = argValue(val);
          const cstr = wasm.exports.sqlite3_value_text(a0);
          return cstr ? newStr(cstr, wasm.exports.sqlite3_value_bytes(a0)) : null;
        };
      }
      capi.sqlite3_config = function(op, ...args) {
        if (arguments.length < 2) return capi.SQLITE_MISUSE;
        switch (op) {
          case capi.SQLITE_CONFIG_COVERING_INDEX_SCAN:
          case capi.SQLITE_CONFIG_MEMSTATUS:
          case capi.SQLITE_CONFIG_SMALL_MALLOC:
          case capi.SQLITE_CONFIG_SORTERREF_SIZE:
          case capi.SQLITE_CONFIG_STMTJRNL_SPILL:
          case capi.SQLITE_CONFIG_URI:
            return wasm.exports.sqlite3__wasm_config_i(op, args[0]);
          case capi.SQLITE_CONFIG_LOOKASIDE:
            return wasm.exports.sqlite3__wasm_config_ii(op, args[0], args[1]);
          case capi.SQLITE_CONFIG_MEMDB_MAXSIZE:
            return wasm.exports.sqlite3__wasm_config_j(op, args[0]);
          case capi.SQLITE_CONFIG_GETMALLOC:
          case capi.SQLITE_CONFIG_GETMUTEX:
          case capi.SQLITE_CONFIG_GETPCACHE2:
          case capi.SQLITE_CONFIG_GETPCACHE:
          case capi.SQLITE_CONFIG_HEAP:
          case capi.SQLITE_CONFIG_LOG:
          case capi.SQLITE_CONFIG_MALLOC:
          case capi.SQLITE_CONFIG_MMAP_SIZE:
          case capi.SQLITE_CONFIG_MULTITHREAD:
          case capi.SQLITE_CONFIG_MUTEX:
          case capi.SQLITE_CONFIG_PAGECACHE:
          case capi.SQLITE_CONFIG_PCACHE2:
          case capi.SQLITE_CONFIG_PCACHE:
          case capi.SQLITE_CONFIG_PCACHE_HDRSZ:
          case capi.SQLITE_CONFIG_PMASZ:
          case capi.SQLITE_CONFIG_SERIALIZED:
          case capi.SQLITE_CONFIG_SINGLETHREAD:
          case capi.SQLITE_CONFIG_SQLLOG:
          case capi.SQLITE_CONFIG_WIN32_HEAPSIZE:
          default:
            return capi.SQLITE_NOTFOUND;
        }
      };
      {
        const __autoExtFptr = /* @__PURE__ */ new Set();
        capi.sqlite3_auto_extension = function(fPtr) {
          if (fPtr instanceof Function) fPtr = wasm.installFunction("i(ppp)", fPtr);
          else if (1 !== arguments.length || !wasm.isPtr(fPtr)) return capi.SQLITE_MISUSE;
          const rc = wasm.exports.sqlite3_auto_extension(fPtr);
          if (fPtr !== arguments[0]) {
            if (0 === rc) __autoExtFptr.add(fPtr);
            else wasm.uninstallFunction(fPtr);
          }
          return rc;
        };
        capi.sqlite3_cancel_auto_extension = function(fPtr) {
          if (!fPtr || 1 !== arguments.length || !wasm.isPtr(fPtr)) return 0;
          return wasm.exports.sqlite3_cancel_auto_extension(fPtr);
        };
        capi.sqlite3_reset_auto_extension = function() {
          wasm.exports.sqlite3_reset_auto_extension();
          for (const fp of __autoExtFptr) wasm.uninstallFunction(fp);
          __autoExtFptr.clear();
        };
      }
      {
        const __jsOnDisposeTypes = (() => {
          const jodt = util.nu({
            "sqlite3*": null,
            "sqlite3_stmt*": null
          });
          for (const e of [["db", "sqlite3*"], ["stmt", "sqlite3_stmt*"]]) {
            const [disposerKey, typeName] = e;
            util.disposers[disposerKey].push((ptr) => {
              const di = jodt[typeName];
              const set = di?.get?.(ptr);
              if (!set) return;
              di.delete(ptr);
              for (const f of set) try {
                f(ptr);
              } catch (e2) {
                sqlite3.config.error("sqlite3_js_on_pointer_dispose(", t, ptr, f, ") callback threw", e2);
              }
            });
          }
          return jodt;
        })();
        capi.sqlite3_js_on_pointer_dispose = function(typeName, ptr, callback) {
          if (!ptr || !wasm.isPtr(ptr)) return null;
          else if (!(callback instanceof Function) && !(callback = wasm.functionEntry(callback))) return;
          else if (!Object.prototype.hasOwnProperty.call(__jsOnDisposeTypes, typeName)) return false;
          const map = __jsOnDisposeTypes[typeName] ??= /* @__PURE__ */ new Map();
          if (!map.get(ptr)?.add?.(callback)) map.set(ptr, /* @__PURE__ */ new Set([callback]));
          return true;
        };
      }
      const StructBinder = sqlite3.StructBinder;
      const installMethod = function callee(tgt, name, func, applyArgcCheck = callee.installMethodArgcCheck) {
        if (1 === arguments.length) return (n, f) => callee(tgt, n, f, applyArgcCheck);
        if (!(tgt instanceof StructBinder.StructType)) toss("Usage error: target object is-not-a StructType.");
        else if (!(func instanceof Function) && !wasm.functionEntry(func)) toss("Usage error: expecting a Function or WASM pointer to one.");
        if (!callee.argcProxy) {
          callee.argcProxy = function(tgt2, funcName, func2, sig) {
            return function(...args) {
              if (func2.length !== arguments.length) toss("Argument mismatch for", tgt2.structInfo.name + "::" + funcName + ": Native signature is:", sig);
              return func2.apply(this, args);
            };
          };
          callee.removeFuncList = function() {
            if (this.ondispose.__removeFuncList) {
              this.ondispose.__removeFuncList.forEach((v2, ndx) => {
                if (wasm.isPtr(v2)) try {
                  wasm.uninstallFunction(v2);
                } catch (e) {
                }
              });
              delete this.ondispose.__removeFuncList;
            }
          };
        }
        const sigN = tgt.memberSignature(name);
        if (sigN.length < 2) toss("Member", name, "does not have a function pointer signature:", sigN);
        const memKey = tgt.memberKey(name);
        const fProxy = applyArgcCheck && !wasm.isPtr(func) ? callee.argcProxy(tgt, memKey, func, sigN) : func;
        if (wasm.isPtr(fProxy)) {
          if (!fProxy || !wasm.functionEntry(fProxy)) toss("Pointer", fProxy, "is not a WASM function table entry.");
          tgt[memKey] = fProxy;
        } else {
          const pFunc = wasm.installFunction(fProxy, sigN);
          tgt[memKey] = pFunc;
          if (!tgt.ondispose?.__removeFuncList) {
            tgt.addOnDispose("ondispose.__removeFuncList handler", callee.removeFuncList);
            tgt.ondispose.__removeFuncList = [];
          }
          tgt.ondispose.__removeFuncList.push(memKey, pFunc);
        }
        return (n, f) => callee(tgt, n, f, applyArgcCheck);
      };
      installMethod.installMethodArgcCheck = false;
      const installMethods = function(structInstance, methods, applyArgcCheck = installMethod.installMethodArgcCheck) {
        const seen = /* @__PURE__ */ new Map();
        for (const k2 of Object.keys(methods)) {
          const m = methods[k2];
          const prior = seen.get(m);
          if (prior) {
            const mkey = structInstance.memberKey(k2);
            structInstance[mkey] = structInstance[structInstance.memberKey(prior)];
          } else {
            installMethod(structInstance, k2, m, applyArgcCheck);
            seen.set(m, k2);
          }
        }
        return structInstance;
      };
      StructBinder.StructType.prototype.installMethod = function callee(name, func, applyArgcCheck = installMethod.installMethodArgcCheck) {
        return arguments.length < 3 && name && "object" === typeof name ? installMethods(this, ...arguments) : installMethod(this, ...arguments);
      };
      StructBinder.StructType.prototype.installMethods = function(methods, applyArgcCheck = installMethod.installMethodArgcCheck) {
        return installMethods(this, methods, applyArgcCheck);
      };
    });
    sqlite3ApiBootstrap.initializers.push(function(sqlite3) {
      const toss3 = (...args) => {
        throw new sqlite3.SQLite3Error(...args);
      };
      const capi = sqlite3.capi, wasm = sqlite3.wasm, util = sqlite3.util;
      sqlite3.__isUnderTest ? console.debug.bind(console) : sqlite3.config.debug;
      sqlite3.__isUnderTest ? console.warn.bind(console) : sqlite3.config.warn;
      sqlite3.__isUnderTest ? console.error.bind(console) : sqlite3.config.error;
      const __ptrMap = /* @__PURE__ */ new WeakMap();
      const __disposerMap = /* @__PURE__ */ new Map();
      const __doesNotOwnHandle = /* @__PURE__ */ new Set();
      const __stmtMap = /* @__PURE__ */ new WeakMap();
      const getOwnOption = (opts, p, dflt) => {
        const d = Object.getOwnPropertyDescriptor(opts, p);
        return d ? d.value : dflt;
      };
      const checkSqlite3Rc = function(dbPtr, sqliteResultCode) {
        if (sqliteResultCode) {
          if (dbPtr instanceof DB) dbPtr = dbPtr.pointer;
          toss3(sqliteResultCode, "sqlite3 result code", sqliteResultCode + ":", dbPtr ? capi.sqlite3_errmsg(dbPtr) : capi.sqlite3_errstr(sqliteResultCode));
        }
        return arguments[0];
      };
      const __dbTraceToConsole = wasm.installFunction("i(ippp)", function(t2, c, p, x) {
        if (capi.SQLITE_TRACE_STMT === t2) console.log("SQL TRACE #" + ++this.counter, "via sqlite3@" + c + "[" + capi.sqlite3_db_filename(c, null) + "]", wasm.cstrToJs(x));
      }.bind({ counter: 0 }));
      const __vfsPostOpenCallback = /* @__PURE__ */ Object.create(null);
      const dbCtorHelper = function ctor(...args) {
        const opt = ctor.normalizeArgs(...args);
        let pDb2;
        if (pDb2 = opt["sqlite3*"]) {
          if (!opt["sqlite3*:takeOwnership"]) __doesNotOwnHandle.add(this);
          this.filename = capi.sqlite3_db_filename(pDb2, "main");
        } else {
          let fn = opt.filename, vfsName = opt.vfs, flagsStr = opt.flags;
          if ("string" !== typeof fn && !wasm.isPtr(fn) || "string" !== typeof flagsStr || vfsName && "string" !== typeof vfsName && !wasm.isPtr(vfsName)) {
            sqlite3.config.error("Invalid DB ctor args", opt, arguments);
            toss3("Invalid arguments for DB constructor:", arguments, "opts:", opt);
          }
          let oflags = 0;
          if (flagsStr.indexOf("c") >= 0) oflags |= capi.SQLITE_OPEN_CREATE | capi.SQLITE_OPEN_READWRITE;
          if (flagsStr.indexOf("w") >= 0) oflags |= capi.SQLITE_OPEN_READWRITE;
          if (0 === oflags) oflags |= capi.SQLITE_OPEN_READONLY;
          oflags |= capi.SQLITE_OPEN_EXRESCODE;
          const stack = wasm.pstack.pointer;
          try {
            const pPtr = wasm.pstack.allocPtr();
            let rc = capi.sqlite3_open_v2(fn, pPtr, oflags, vfsName || wasm.ptr.null);
            pDb2 = wasm.peekPtr(pPtr);
            checkSqlite3Rc(pDb2, rc);
            capi.sqlite3_extended_result_codes(pDb2, 1);
            if (flagsStr.indexOf("t") >= 0) capi.sqlite3_trace_v2(pDb2, capi.SQLITE_TRACE_STMT, __dbTraceToConsole, pDb2);
          } catch (e) {
            if (pDb2) capi.sqlite3_close_v2(pDb2);
            throw e;
          } finally {
            wasm.pstack.restore(stack);
          }
          this.filename = wasm.isPtr(fn) ? wasm.cstrToJs(fn) : fn;
        }
        __ptrMap.set(this, pDb2);
        __stmtMap.set(this, /* @__PURE__ */ Object.create(null));
        if (!__disposerMap.has(pDb2)) __disposerMap.set(pDb2, this);
        if (!opt["sqlite3*"]) try {
          const pVfs = capi.sqlite3_js_db_vfs(pDb2) || toss3("Internal error: cannot get VFS for new db handle.");
          const postInitSql = __vfsPostOpenCallback[pVfs];
          if (postInitSql) {
            if (postInitSql instanceof Function) postInitSql(this, sqlite3);
            else checkSqlite3Rc(pDb2, capi.sqlite3_exec(pDb2, postInitSql, 0, 0, 0));
          }
        } catch (e) {
          this.close();
          throw e;
        }
      };
      dbCtorHelper.setVfsPostOpenCallback = function(pVfs, callback) {
        if (!(callback instanceof Function)) toss3("dbCtorHelper.setVfsPostOpenCallback() should not be used with a non-function argument.", arguments);
        __vfsPostOpenCallback[pVfs] = callback;
      };
      dbCtorHelper.normalizeArgs = function(filename = ":memory:", flags = "c", vfs = null) {
        const arg = {};
        if (1 === arguments.length && arguments[0] && "object" === typeof arguments[0]) {
          Object.assign(arg, arguments[0]);
          if (void 0 === arg.flags) arg.flags = "c";
          if (void 0 === arg.vfs) arg.vfs = null;
          if (void 0 === arg.filename) arg.filename = ":memory:";
        } else {
          arg.filename = filename;
          arg.flags = flags;
          arg.vfs = vfs;
        }
        return arg;
      };
      const DB = function(...args) {
        dbCtorHelper.apply(this, args);
      };
      DB.dbCtorHelper = dbCtorHelper;
      const BindTypes = {
        null: 1,
        number: 2,
        string: 3,
        boolean: 4,
        blob: 5
      };
      if (wasm.bigIntEnabled) BindTypes.bigint = BindTypes.number;
      const Stmt = function() {
        if (BindTypes !== arguments[2]) toss3(capi.SQLITE_MISUSE, "Do not call the Stmt constructor directly. Use DB.prepare().");
        this.db = arguments[0];
        __ptrMap.set(this, arguments[1]);
        if (arguments.length > 3 && !arguments[3]) __doesNotOwnHandle.add(this);
        else __disposerMap.set(arguments[1], this);
      };
      const affirmDbOpen = function(db) {
        if (!db.pointer) toss3("DB has been closed.");
        return db;
      };
      const affirmColIndex = function(stmt, ndx) {
        if (ndx !== (ndx | 0) || ndx < 0 || ndx >= stmt.columnCount) toss3("Column index", ndx, "is out of range.");
        return stmt;
      };
      const parseExecArgs = function(db, args) {
        const out2 = /* @__PURE__ */ Object.create(null);
        out2.opt = /* @__PURE__ */ Object.create(null);
        switch (args.length) {
          case 1:
            if ("string" === typeof args[0] || util.isSQLableTypedArray(args[0])) out2.sql = args[0];
            else if (Array.isArray(args[0])) out2.sql = args[0];
            else if (args[0] && "object" === typeof args[0]) {
              out2.opt = args[0];
              out2.sql = out2.opt.sql;
            }
            break;
          case 2:
            out2.sql = args[0];
            out2.opt = args[1];
            break;
          default:
            toss3("Invalid argument count for exec().");
        }
        out2.sql = util.flexibleString(out2.sql);
        if ("string" !== typeof out2.sql) toss3("Missing SQL argument or unsupported SQL value type.");
        const opt = out2.opt;
        switch (opt.returnValue) {
          case "resultRows":
            if (!opt.resultRows) opt.resultRows = [];
            out2.returnVal = () => opt.resultRows;
            break;
          case "saveSql":
            if (!opt.saveSql) opt.saveSql = [];
            out2.returnVal = () => opt.saveSql;
            break;
          case void 0:
          case "this":
            out2.returnVal = () => db;
            break;
          default:
            toss3("Invalid returnValue value:", opt.returnValue);
        }
        if (!opt.callback && !opt.returnValue && void 0 !== opt.rowMode) {
          if (!opt.resultRows) opt.resultRows = [];
          out2.returnVal = () => opt.resultRows;
        }
        if (opt.callback || opt.resultRows) switch (void 0 === opt.rowMode ? "array" : opt.rowMode) {
          case "object":
            out2.cbArg = (stmt, cache) => {
              if (!cache.columnNames) cache.columnNames = stmt.getColumnNames([]);
              const row = stmt.get([]);
              const rv = /* @__PURE__ */ Object.create(null);
              for (const i in cache.columnNames) rv[cache.columnNames[i]] = row[i];
              return rv;
            };
            break;
          case "array":
            out2.cbArg = (stmt) => stmt.get([]);
            break;
          case "stmt":
            if (Array.isArray(opt.resultRows)) toss3("exec(): invalid rowMode for a resultRows array: must", "be one of 'array', 'object',", "a result column number, or column name reference.");
            out2.cbArg = (stmt) => stmt;
            break;
          default:
            if (util.isInt32(opt.rowMode)) {
              out2.cbArg = (stmt) => stmt.get(opt.rowMode);
              break;
            } else if ("string" === typeof opt.rowMode && opt.rowMode.length > 1 && "$" === opt.rowMode[0]) {
              const $colName = opt.rowMode.substr(1);
              out2.cbArg = (stmt) => {
                const rc = stmt.get(/* @__PURE__ */ Object.create(null))[$colName];
                return void 0 === rc ? toss3(capi.SQLITE_NOTFOUND, "exec(): unknown result column:", $colName) : rc;
              };
              break;
            }
            toss3("Invalid rowMode:", opt.rowMode);
        }
        return out2;
      };
      const __selectFirstRow = (db, sql, bind, ...getArgs) => {
        const stmt = db.prepare(sql);
        try {
          const rc = stmt.bind(bind).step() ? stmt.get(...getArgs) : void 0;
          stmt.reset();
          return rc;
        } finally {
          stmt.finalize();
        }
      };
      const __selectAll = (db, sql, bind, rowMode) => db.exec({
        sql,
        bind,
        rowMode,
        returnValue: "resultRows"
      });
      const __stmtGetColumn = (stmt, ndx, asType) => {
        switch (void 0 === asType ? capi.sqlite3_column_type(stmt.pointer, ndx) : asType) {
          case capi.SQLITE_NULL:
            return null;
          case capi.SQLITE_INTEGER:
            if (wasm.bigIntEnabled) {
              const rc = capi.sqlite3_column_int64(stmt.pointer, ndx);
              if (rc >= Number.MIN_SAFE_INTEGER && rc <= Number.MAX_SAFE_INTEGER) return Number(rc).valueOf();
              return rc;
            } else {
              const rc = capi.sqlite3_column_double(stmt.pointer, ndx);
              if (rc > Number.MAX_SAFE_INTEGER || rc < Number.MIN_SAFE_INTEGER) toss3("Integer is out of range for JS integer range: " + rc);
              return util.isInt32(rc) ? rc | 0 : rc;
            }
          case capi.SQLITE_FLOAT:
            return capi.sqlite3_column_double(stmt.pointer, ndx);
          case capi.SQLITE_TEXT:
            return capi.sqlite3_column_text(stmt.pointer, ndx);
          case capi.SQLITE_BLOB: {
            const n = capi.sqlite3_column_bytes(stmt.pointer, ndx), ptr = capi.sqlite3_column_blob(stmt.pointer, ndx), rc = new Uint8Array(n);
            if (n) {
              rc.set(wasm.heap8u().slice(Number(ptr), Number(ptr) + n), 0);
              if (stmt.db._blobXfer instanceof Array) stmt.db._blobXfer.push(rc.buffer);
            }
            return rc;
          }
          default:
            toss3("Don't know how to translate", "type of result column #" + ndx + ".");
        }
        toss3("Not reached.");
      };
      DB.checkRc = (db, resultCode) => checkSqlite3Rc(db, resultCode);
      const __disposerUnowned = (lbl, ptr, disposer) => {
        const unowned = Array.from(__doesNotOwnHandle).filter((x) => ptr === x.pointer);
        if (unowned.length) {
          sqlite3.config.warn("Closing", lbl, "handle", ptr, "out from under shared holders.", unowned);
          for (const u of unowned) __doesNotOwnHandle.delete(u);
          for (const u of unowned) disposer(ptr, u);
        }
      };
      const __oo1NativeDisposerDB = (ptr, o) => {
        o ??= __disposerMap.get(ptr);
        if (!o) return;
        __doesNotOwnHandle.delete(o);
        if (o === __disposerMap.get(ptr)) {
          __disposerMap.delete(ptr);
          __disposerUnowned("DB", ptr, __oo1NativeDisposerDB);
        }
        const st = __stmtMap.get(o);
        __stmtMap.delete(o);
        if (st) for (const s of Object.values(st)) try {
          s.finalize();
        } catch (ex) {
        }
        __ptrMap.delete(o);
      };
      const __oo1NativeDisposerStmt = (ptr, o) => {
        o ??= __disposerMap.get(ptr);
        if (!o) return;
        delete __stmtMap.get(o.db)?.[ptr];
        delete o.db;
        __execLock.delete(o);
        __stmtMayGet.delete(o);
        __doesNotOwnHandle.delete(o);
        if (o === __disposerMap.get(ptr)) {
          __disposerMap.delete(ptr);
          __disposerUnowned("Stmt", ptr, __oo1NativeDisposerStmt);
        }
        __ptrMap.delete(o);
      };
      util.disposers.db.push(__oo1NativeDisposerDB);
      util.disposers.stmt.push(__oo1NativeDisposerStmt);
      const __tryToRollBack = (dbPtr, sql) => {
        if (dbPtr && !capi.sqlite3_get_autocommit(dbPtr)) try {
          capi.sqlite3_exec(dbPtr, sql, null, null, null);
        } catch (e) {
        }
      };
      DB.prototype = {
        /** Returns true if this db handle is open, else false. */
        isOpen: function() {
          return !!this.pointer;
        },
        /** Throws if this given DB has been closed, else returns `this`. */
        affirmOpen: function() {
          return affirmDbOpen(this);
        },
        /**
        Finalizes all open statements and closes this database
        connection (with one exception noted below). This is a no-op if
        the db has already been closed. After calling close(),
        `this.pointer` will resolve to `undefined`, and that can be
        used to check whether the db instance is still opened.
        
        If this.onclose.before is a function then it is called before
        any close-related cleanup.
        
        If this.onclose.after is a function then it is called after the
        db is closed but before auxiliary state like this.filename is
        cleared.
        
        Both onclose handlers are passed this object, with the onclose
        object as their "this," noting that the db will have been
        closed when onclose.after is called. If this db is not opened
        when close() is called, neither of the handlers are called. Any
        exceptions the handlers throw are ignored because "destructors
        must not throw".
        
        Garbage collection of a db handle, if it happens at all, will
        never trigger close(), so onclose handlers are not a reliable
        way to implement close-time cleanup or maintenance of a db.
        
        If this instance was created using DB.wrapHandle() and does not
        own this.pointer then it does not close the db handle but it
        does perform all other work, such as calling onclose callbacks
        (which are local to that instance) and disassociating this
        object from its native this.pointer.
        
        As of version 3.55.0, DB objects are disassociated from their
        native counterpart if the native is passed to
        sqlite3_close_v2().  A side-effect of that is that this
        function becomes a no-op if a db handle is closed that way.
        i.e. onclose handlers will not be called. Prior to that change,
        passing such a pointer to sqlite3_close_v2() invoked undefined
        behavior. Design note: the onclose handlers are not called in
        that case because they are feature of this method, not of the
        db handle. We "could", with only a small amount of acrobatics,
        call onclose handlers even in that case, but it does not seem
        like the right thing to do. Clients wishing to apply the
        callbacks regardless of how the handle is closed simply need to
        bind the onclose handlers to the underlying db pointer using
        sqlite3_js_on_pointer_dispose().
        */
        close: function() {
          const pDb2 = this.pointer;
          if (pDb2) {
            const owns = !__doesNotOwnHandle.delete(this);
            const onclose = this.onclose;
            delete this.onclose;
            if (onclose?.before instanceof Function) try {
              onclose.before(this);
            } catch (e) {
            }
            __oo1NativeDisposerDB(pDb2, this);
            if (owns) capi.sqlite3_close_v2(pDb2);
            if (onclose?.after instanceof Function) try {
              this.onclose.after(this);
            } catch (e) {
            }
            delete this.filename;
          }
        },
        /**
        Returns the number of changes, as per sqlite3_changes()
        (if the first argument is false) or sqlite3_total_changes()
        (if it's true). If the 2nd argument is true, it uses
        sqlite3_changes64() or sqlite3_total_changes64(), which
        will trigger an exception if this build does not have
        BigInt support enabled.
        */
        changes: function(total = false, sixtyFour = false) {
          const p = affirmDbOpen(this).pointer;
          if (total) return sixtyFour ? capi.sqlite3_total_changes64(p) : capi.sqlite3_total_changes(p);
          else return sixtyFour ? capi.sqlite3_changes64(p) : capi.sqlite3_changes(p);
        },
        /**
        Similar to the this.filename but returns the
        sqlite3_db_filename() value for the given database name,
        defaulting to "main".  The argument may be either a JS string
        or a pointer to a WASM-allocated C-string.
        
        this.filename may be in the form of a URI-style string, whereas
        the returned string contains only the filename part.
        */
        dbFilename: function(dbName = "main") {
          return capi.sqlite3_db_filename(affirmDbOpen(this).pointer, dbName);
        },
        /**
        Returns the name of the given 0-based db number, as documented
        for sqlite3_db_name().
        */
        dbName: function(dbNumber = 0) {
          return capi.sqlite3_db_name(affirmDbOpen(this).pointer, dbNumber);
        },
        /**
        Returns the name of the sqlite3_vfs used by the given database
        of this connection (defaulting to 'main'). The argument may be
        either a JS string or a WASM C-string. Returns undefined if the
        given db name is invalid. Throws if this object has been
        close()d.
        */
        dbVfsName: function(dbName = 0) {
          let rc;
          const pVfs = capi.sqlite3_js_db_vfs(affirmDbOpen(this).pointer, dbName);
          if (pVfs) {
            const v2 = new capi.sqlite3_vfs(pVfs);
            try {
              rc = wasm.cstrToJs(v2.$zName);
            } finally {
              v2.dispose();
            }
          }
          return rc;
        },
        /**
        Compiles the given SQL and returns a prepared Stmt. This is
        the only way to create new Stmt objects. Throws on error.
        
        The given SQL must be a string, a Uint8Array holding SQL, a
        WASM pointer to memory holding the NUL-terminated SQL string,
        or an array of strings. In the latter case, the array is
        concatenated together, with no separators, to form the SQL
        string (arrays are often a convenient way to formulate long
        statements).  If the SQL contains no statements, an
        SQLite3Error is thrown.
        
        Design note: the C API permits empty SQL, reporting it as a 0
        result code and a NULL stmt pointer. Supporting that case here
        would cause extra work for all clients: any use of the Stmt API
        on such a statement will necessarily throw, so clients would be
        required to check `stmt.pointer` after calling `prepare()` in
        order to determine whether the Stmt instance is empty or not.
        Long-time practice (with other sqlite3 script bindings)
        suggests that the empty-prepare case is sufficiently rare that
        supporting it here would simply hurt overall usability.
        */
        prepare: function(sql) {
          affirmDbOpen(this);
          const stack = wasm.pstack.pointer;
          let ppStmt, pStmt;
          try {
            ppStmt = wasm.pstack.alloc(8);
            DB.checkRc(this, capi.sqlite3_prepare_v2(this.pointer, sql, -1, ppStmt, null));
            pStmt = wasm.peekPtr(ppStmt);
          } finally {
            wasm.pstack.restore(stack);
          }
          if (!pStmt) toss3("Cannot prepare empty SQL.");
          const stmt = new Stmt(this, pStmt, BindTypes);
          __stmtMap.get(this)[pStmt] = stmt;
          return stmt;
        },
        /**
        Executes one or more SQL statements in the form of a single
        string. Its arguments must be either (sql,optionsObject) or
        (optionsObject). In the latter case, optionsObject.sql must
        contain the SQL to execute. By default it returns this object
        but that can be changed via the `returnValue` option as
        described below. Throws on error.
        
        If no SQL is provided, or a non-string is provided, an
        exception is triggered. Empty SQL, on the other hand, is
        simply a no-op.
        
        The optional options object may contain any of the following
        properties:
        
        - `sql` = the SQL to run (unless it's provided as the first
        argument). This must be of type string, Uint8Array, or an array
        of strings. In the latter case they're concatenated together
        as-is, _with no separator_ between elements, before evaluation.
        The array form is often simpler for long hand-written queries.
        
        - `bind` = a single value valid as an argument for
        Stmt.bind(). This is _only_ applied to the _first_ non-empty
        statement in the SQL which has any bindable parameters. (Empty
        statements are skipped entirely.)
        
        - `saveSql` = an optional array. If set, the SQL of each
        executed statement is appended to this array before the
        statement is executed (but after it is prepared - we don't have
        the string until after that). Empty SQL statements are elided
        but can have odd effects in the output. e.g. SQL of: `"select
        1; -- empty\n; select 2"` will result in an array containing
        `["select 1;", "--empty \n; select 2"]`. That's simply how
        sqlite3 records the SQL for the 2nd statement.
        
        ==================================================================
        The following options apply _only_ to the _first_ statement
        which has a non-zero result column count, regardless of whether
        the statement actually produces any result rows.
        ==================================================================
        
        - `columnNames`: if this is an array, the column names of the
        result set are stored in this array before the callback (if
        any) is triggered (regardless of whether the query produces any
        result rows). If no statement has result columns, this value is
        unchanged. Achtung: an SQL result may have multiple columns
        with identical names.
        
        - `callback` = a function which gets called for each row of the
        result set, but only if that statement has any result rows. The
        callback's "this" is the options object, noting that this
        function synthesizes one if the caller does not pass one to
        exec(). The first argument passed to the callback is described
        below. The second argument is always the current Stmt object,
        as it's needed if the caller wants to fetch the column names or
        some such (noting that they could also be fetched via
        `this.columnNames`, if the client provides the `columnNames`
        option). If the callback returns a literal `false` (as opposed
        to any other falsy value, e.g. an implicit `undefined` return),
        any ongoing statement-`step()` iteration stops without an
        error. The return value of the callback is otherwise ignored.
        
        ACHTUNG: The callback MUST NOT modify the Stmt object. Calling
        any of the Stmt.get() variants, Stmt.getColumnName(), or
        similar, is legal, but calling step() or finalize() is
        not. Member methods which are illegal in this context will
        trigger an exception, but clients must also refrain from using
        any lower-level (C-style) APIs which might modify the
        statement.
        
        The first argument passed to the callback defaults to an array of
        values from the current result row but may be changed with ...
        
        - `rowMode` = specifies the type of he callback's first argument.
        It may be any of...
        
        A) A string describing what type of argument should be passed
        as the first argument to the callback:
        
        A.1) `'array'` (the default) causes the results of
        `stmt.get([])` to be passed to the `callback` and/or appended
        to `resultRows`.
        
        A.2) `'object'` causes the results of
        `stmt.get(Object.create(null))` to be passed to the
        `callback` and/or appended to `resultRows`.  Achtung: an SQL
        result may have multiple columns with identical names. In
        that case, the right-most column will be the one set in this
        object!
        
        A.3) `'stmt'` causes the current Stmt to be passed to the
        callback, but this mode will trigger an exception if
        `resultRows` is an array because appending the transient
        statement to the array would be downright unhelpful.  This
        option is a legacy feature, retained for backwards
        compatibility.  The statement object is passed as the second
        argument to the callback, as described above.
        
        B) An integer, indicating a zero-based column in the result
        row. Only that one single value, in JS form, will be passed on.
        
        C) A string with a minimum length of 2 and leading character of
        '$' will fetch the row as an object, extract that one field,
        and pass that field's value to the callback. These keys are
        case-sensitive so must match the case used in the
        SQL. e.g. `"select a A from t"` with a `rowMode` of `'$A'`
        would work but `'$a'` would not. A reference to a column not in
        the result set will trigger an exception on the first row (as
        the check is not performed until rows are fetched).  Note that
        `$` is a legal identifier character in JS so need not be
        quoted.
        
        Any other `rowMode` value triggers an exception.
        
        - `resultRows`: if this is an array, it functions similarly to
        the `callback` option: each row of the result set (if any),
        with the exception that the `rowMode` 'stmt' is not legal. It
        is legal to use both `resultRows` and `callback`, but
        `resultRows` is likely much simpler to use for small data sets
        and can be used over a WebWorker-style message interface.
        exec() throws if `resultRows` is set and `rowMode` is 'stmt'.
        
        - `returnValue`: is a string specifying what this function
        should return:
        
        A) The default value is (usually) `"this"`, meaning that the
        DB object itself should be returned. The exception is if
        the caller passes neither of `callback` nor `returnValue`
        but does pass an explicit `rowMode` then the default
        `returnValue` is `"resultRows"`, described below.
        
        B) `"resultRows"` means to return the value of the
        `resultRows` option. If `resultRows` is not set, this
        function behaves as if it were set to an empty array.
        
        C) `"saveSql"` means to return the value of the
        `saveSql` option. If `saveSql` is not set, this
        function behaves as if it were set to an empty array.
        
        Potential TODOs:
        
        - `bind`: permit an array of arrays/objects to bind. The first
        sub-array would act on the first statement which has bindable
        parameters (as it does now). The 2nd would act on the next such
        statement, etc.
        
        - `callback` and `resultRows`: permit an array entries with
        semantics similar to those described for `bind` above.
        
        OTOH, this function already does too much.
        */
        exec: function() {
          affirmDbOpen(this);
          const arg = parseExecArgs(this, arguments);
          if (!arg.sql) return toss3("exec() requires an SQL string.");
          const opt = arg.opt;
          const callback = opt.callback;
          const resultRows = Array.isArray(opt.resultRows) ? opt.resultRows : void 0;
          let stmt;
          let bind = opt.bind;
          let evalFirstResult = !!(arg.cbArg || opt.columnNames || resultRows);
          const stack = wasm.scopedAllocPush();
          const saveSql = Array.isArray(opt.saveSql) ? opt.saveSql : void 0;
          try {
            const isTA = util.isSQLableTypedArray(arg.sql);
            let sqlByteLen = isTA ? arg.sql.byteLength : wasm.jstrlen(arg.sql);
            const ppStmt = wasm.scopedAlloc(2 * wasm.ptr.size + (sqlByteLen + 1));
            const pzTail = wasm.ptr.add(ppStmt, wasm.ptr.size);
            let pSql = wasm.ptr.add(pzTail, wasm.ptr.size);
            const pSqlEnd = wasm.ptr.add(pSql, sqlByteLen);
            if (isTA) wasm.heap8().set(arg.sql, pSql);
            else wasm.jstrcpy(arg.sql, wasm.heap8(), pSql, sqlByteLen, false);
            wasm.poke8(wasm.ptr.add(pSql, sqlByteLen), 0);
            while (pSql && wasm.peek8(pSql)) {
              wasm.pokePtr([ppStmt, pzTail], 0);
              DB.checkRc(this, capi.sqlite3_prepare_v3(this.pointer, pSql, sqlByteLen, 0, ppStmt, pzTail));
              const pStmt = wasm.peekPtr(ppStmt);
              pSql = wasm.peekPtr(pzTail);
              sqlByteLen = Number(wasm.ptr.add(pSqlEnd, -pSql));
              if (!pStmt) continue;
              if (saveSql) saveSql.push(capi.sqlite3_sql(pStmt).trim());
              stmt = new Stmt(this, pStmt, BindTypes);
              if (bind && stmt.parameterCount) {
                stmt.bind(bind);
                bind = null;
              }
              if (evalFirstResult && stmt.columnCount) {
                let gotColNames = Array.isArray(opt.columnNames) ? 0 : 1;
                evalFirstResult = false;
                if (arg.cbArg || resultRows) {
                  const cbArgCache = /* @__PURE__ */ Object.create(null);
                  for (; stmt.step(); __execLock.delete(stmt)) {
                    if (0 === gotColNames++) stmt.getColumnNames(cbArgCache.columnNames = opt.columnNames || []);
                    __execLock.add(stmt);
                    const row = arg.cbArg(stmt, cbArgCache);
                    if (resultRows) resultRows.push(row);
                    if (callback && false === callback.call(opt, row, stmt)) break;
                  }
                  __execLock.delete(stmt);
                }
                if (0 === gotColNames) stmt.getColumnNames(opt.columnNames);
              } else stmt.step();
              stmt.reset().finalize();
              stmt = null;
            }
          } finally {
            if (stmt) {
              __execLock.delete(stmt);
              stmt.finalize();
            }
            wasm.scopedAllocPop(stack);
          }
          return arg.returnVal();
        },
        /**
        Creates a new UDF (User-Defined Function) which is accessible
        via SQL code. This function may be called in any of the
        following forms:
        
        - (name, function)
        - (name, function, optionsObject)
        - (name, optionsObject)
        - (optionsObject)
        
        In the final two cases, the function must be defined as the
        `callback` property of the options object (optionally called
        `xFunc` to align with the C API documentation). In the final
        case, the function's name must be the 'name' property.
        
        The first two call forms can only be used for creating scalar
        functions. Creating an aggregate or window function requires
        the options-object form (see below for details).
        
        UDFs can be removed as documented for
        sqlite3_create_function_v2() and
        sqlite3_create_window_function(), but doing so will "leak" the
        JS-created WASM binding of those functions (meaning that their
        entries in the WASM indirect function table still
        exist). Eliminating that potential leak is a pending TODO.
        
        On success, returns this object. Throws on error.
        
        When called from SQL arguments to the UDF, and its result,
        will be converted between JS and SQL with as much fidelity as
        is feasible, triggering an exception if a type conversion
        cannot be determined. The docs for sqlite3_create_function_v2()
        describe the conversions in more detail.
        
        The values set in the options object differ for scalar and
        aggregate functions:
        
        - Scalar: set the `xFunc` function-type property to the UDF
        function.
        
        - Aggregate: set the `xStep` and `xFinal` function-type
        properties to the "step" and "final" callbacks for the
        aggregate. Do not set the `xFunc` property.
        
        - Window: set the `xStep`, `xFinal`, `xValue`, and `xInverse`
        function-type properties. Do not set the `xFunc` property.
        
        The options object may optionally have an `xDestroy`
        function-type property, as per sqlite3_create_function_v2().
        Its argument will be the WASM-pointer-type value of the `pApp`
        property, and this function will throw if `pApp` is defined but
        is not null, undefined, or a numeric (WASM pointer)
        value. i.e. `pApp`, if set, must be value suitable for use as a
        WASM pointer argument, noting that `null` or `undefined` will
        translate to 0 for that purpose.
        
        The options object may contain flags to modify how
        the function is defined:
        
        - `arity`: the number of arguments which SQL calls to this
        function expect or require. The default value is `xFunc.length`
        or `xStep.length` (i.e. the number of declared parameters it
        has) **MINUS 1** (see below for why). As a special case, if the
        `length` is 0, its arity is also 0 instead of -1. A negative
        arity value means that the function is variadic and may accept
        any number of arguments, up to sqlite3's compile-time
        limits. sqlite3 will enforce the argument count if is zero or
        greater. The callback always receives a pointer to an
        `sqlite3_context` object as its first argument. Any arguments
        after that are from SQL code. The leading context argument does
        _not_ count towards the function's arity. See the docs for
        sqlite3.capi.sqlite3_create_function_v2() for why that argument
        is needed in the interface.
        
        The following options-object properties correspond to flags
        documented at:
        
        https://sqlite.org/c3ref/create_function.html
        
        - `deterministic` = sqlite3.capi.SQLITE_DETERMINISTIC
        - `directOnly` = sqlite3.capi.SQLITE_DIRECTONLY
        - `innocuous` = sqlite3.capi.SQLITE_INNOCUOUS
        
        Sidebar: the ability to add new WASM-accessible functions to
        the runtime requires that the WASM build is compiled with the
        equivalent functionality as that provided by Emscripten's
        `-sALLOW_TABLE_GROWTH` flag.
        */
        createFunction: function f(name, xFunc, opt) {
          const isFunc = (f2) => f2 instanceof Function;
          switch (arguments.length) {
            case 1:
              opt = name;
              name = opt.name;
              xFunc = opt.xFunc || 0;
              break;
            case 2:
              if (!isFunc(xFunc)) {
                opt = xFunc;
                xFunc = opt.xFunc || 0;
              }
          }
          if (!opt) opt = {};
          if ("string" !== typeof name) toss3("Invalid arguments: missing function name.");
          let xStep = opt.xStep || 0;
          let xFinal = opt.xFinal || 0;
          const xValue = opt.xValue || 0;
          const xInverse = opt.xInverse || 0;
          let isWindow = void 0;
          if (isFunc(xFunc)) {
            isWindow = false;
            if (isFunc(xStep) || isFunc(xFinal)) toss3("Ambiguous arguments: scalar or aggregate?");
            xStep = xFinal = null;
          } else if (isFunc(xStep)) {
            if (!isFunc(xFinal)) toss3("Missing xFinal() callback for aggregate or window UDF.");
            xFunc = null;
          } else if (isFunc(xFinal)) toss3("Missing xStep() callback for aggregate or window UDF.");
          else toss3("Missing function-type properties.");
          if (false === isWindow) {
            if (isFunc(xValue) || isFunc(xInverse)) toss3("xValue and xInverse are not permitted for non-window UDFs.");
          } else if (isFunc(xValue)) {
            if (!isFunc(xInverse)) toss3("xInverse must be provided if xValue is.");
            isWindow = true;
          } else if (isFunc(xInverse)) toss3("xValue must be provided if xInverse is.");
          const pApp = opt.pApp;
          if (void 0 !== pApp && null !== pApp && !wasm.isPtr(pApp)) toss3("Invalid value for pApp property. Must be a legal WASM pointer value.");
          const xDestroy = opt.xDestroy || 0;
          if (xDestroy && !isFunc(xDestroy)) toss3("xDestroy property must be a function.");
          let fFlags = 0;
          if (getOwnOption(opt, "deterministic")) fFlags |= capi.SQLITE_DETERMINISTIC;
          if (getOwnOption(opt, "directOnly")) fFlags |= capi.SQLITE_DIRECTONLY;
          if (getOwnOption(opt, "innocuous")) fFlags |= capi.SQLITE_INNOCUOUS;
          name = name.toLowerCase();
          const xArity = xFunc || xStep;
          const arity = getOwnOption(opt, "arity");
          const arityArg = "number" === typeof arity ? arity : xArity.length ? xArity.length - 1 : 0;
          let rc;
          if (isWindow) rc = capi.sqlite3_create_window_function(this.pointer, name, arityArg, capi.SQLITE_UTF8 | fFlags, pApp || 0, xStep, xFinal, xValue, xInverse, xDestroy);
          else rc = capi.sqlite3_create_function_v2(this.pointer, name, arityArg, capi.SQLITE_UTF8 | fFlags, pApp || 0, xFunc, xStep, xFinal, xDestroy);
          DB.checkRc(this, rc);
          return this;
        },
        /**
        Prepares the given SQL, step()s it one time, and returns
        the value of the first result column. If it has no results,
        undefined is returned.
        
        If passed a second argument, it is treated like an argument
        to Stmt.bind(), so may be any type supported by that
        function. Passing the undefined value is the same as passing
        no value, which is useful when...
        
        If passed a 3rd argument, it is expected to be one of the
        SQLITE_{typename} constants. Passing the undefined value is
        the same as not passing a value.
        
        Throws on error (e.g. malformed SQL).
        */
        selectValue: function(sql, bind, asType) {
          return __selectFirstRow(this, sql, bind, 0, asType);
        },
        /**
        Runs the given query and returns an array of the values from
        the first result column of each row of the result set. The 2nd
        argument is an optional value for use in a single-argument call
        to Stmt.bind(). The 3rd argument may be any value suitable for
        use as the 2nd argument to Stmt.get(). If a 3rd argument is
        desired but no bind data are needed, pass `undefined` for the 2nd
        argument.
        
        If there are no result rows, an empty array is returned.
        */
        selectValues: function(sql, bind, asType) {
          const stmt = this.prepare(sql), rc = [];
          try {
            affirmColIndex(stmt, 0);
            stmt.bind(bind);
            while (stmt.step()) rc.push(__stmtGetColumn(stmt, 0, asType));
            stmt.reset();
          } finally {
            stmt.finalize();
          }
          return rc;
        },
        /**
        Prepares the given SQL, step()s it one time, and returns an
        array containing the values of the first result row. If it has
        no results, `undefined` is returned.
        
        If passed a second argument other than `undefined`, it is
        treated like an argument to Stmt.bind(), so may be any type
        supported by that function.
        
        Throws on error (e.g. malformed SQL).
        */
        selectArray: function(sql, bind) {
          return __selectFirstRow(this, sql, bind, []);
        },
        /**
        Prepares the given SQL, step()s it one time, and returns an
        object containing the key/value pairs of the first result
        row. If it has no results, `undefined` is returned.
        
        Note that the order of returned object's keys is not guaranteed
        to be the same as the order of the fields in the query string.
        
        If passed a second argument other than `undefined`, it is
        treated like an argument to Stmt.bind(), so may be any type
        supported by that function.
        
        Throws on error (e.g. malformed SQL).
        */
        selectObject: function(sql, bind) {
          return __selectFirstRow(this, sql, bind, {});
        },
        /**
        Runs the given SQL and returns an array of all results, with
        each row represented as an array, as per the 'array' `rowMode`
        option to `exec()`. An empty result set resolves
        to an empty array. The second argument, if any, is treated as
        the 'bind' option to a call to exec().
        */
        selectArrays: function(sql, bind) {
          return __selectAll(this, sql, bind, "array");
        },
        /**
        Works identically to selectArrays() except that each value
        in the returned array is an object, as per the 'object' `rowMode`
        option to `exec()`.
        */
        selectObjects: function(sql, bind) {
          return __selectAll(this, sql, bind, "object");
        },
        /**
        Returns the number of currently-opened Stmt handles for this db
        handle, or 0 if this DB instance is closed. Only handles
        prepared via this.prepare() are counted, and not handles
        prepared using capi.sqlite3_prepare_v3() (or equivalent).
        */
        openStatementCount: function() {
          return this.pointer ? Object.keys(__stmtMap.get(this)).length : 0;
        },
        /**
        Starts a transaction, calls the given callback, and then either
        rolls back or commits the transaction, depending on whether the
        callback throws. The callback is passed this db object as its
        only argument. On success, returns the result of the
        callback. Throws or propagates an exception on error.
        
        Transactions may not be nested, so this will throw if it is
        called recursively. For nested transactions, use the
        savepoint() method or manually manage SAVEPOINTs using exec().
        
        If called with 2 arguments, the first must be a keyword which
        is legal immediately after a BEGIN statement, e.g. one of
        "DEFERRED", "IMMEDIATE", or "EXCLUSIVE", though the exact list
        of supported keywords is not hard-coded here, in order to be
        future-compatible, if the argument does not look like a single
        keyword then an exception is triggered with a description of
        the problem.
        */
        transaction: function(callback) {
          let opener = "BEGIN";
          if (arguments.length > 1) {
            if (/[^a-zA-Z]/.test(arguments[0])) toss3(capi.SQLITE_MISUSE, "Invalid argument for BEGIN qualifier.");
            opener += " " + arguments[0];
            callback = arguments[1];
          }
          affirmDbOpen(this).exec(opener);
          try {
            const rc = callback(this);
            this.exec("COMMIT");
            return rc;
          } catch (e) {
            __tryToRollBack(this.pointer, "ROLLBACK");
            throw e;
          }
        },
        /**
        This works similarly to transaction() but uses sqlite3's SAVEPOINT
        feature. This function starts a savepoint (with an unspecified name)
        and calls the given callback function, passing it this db object.
        If the callback returns, the savepoint is released (committed). If
        the callback throws, the savepoint is rolled back. If it does not
        throw, it returns the result of the callback.
        */
        savepoint: function(callback) {
          affirmDbOpen(this).exec("SAVEPOINT oo1");
          try {
            const rc = callback(this);
            this.exec("RELEASE oo1");
            return rc;
          } catch (e) {
            __tryToRollBack(this.pointer, "ROLLBACK to SAVEPOINT oo1; RELEASE SAVEPOINT oo1");
            throw e;
          }
        },
        /**
        A convenience form of DB.checkRc(this,resultCode). If it does
        not throw, it returns this object.
        */
        checkRc: function(resultCode) {
          return checkSqlite3Rc(this, resultCode);
        }
      };
      DB.wrapHandle = function(pDb2, takeOwnership = false) {
        if (!pDb2 || !wasm.isPtr(pDb2)) throw new sqlite3.SQLite3Error(capi.SQLITE_MISUSE, "Argument must be a WASM sqlite3 pointer");
        return new DB({
          "sqlite3*": pDb2,
          "sqlite3*:takeOwnership": !!takeOwnership
        });
      };
      const affirmStmtOpen = function(stmt) {
        if (!stmt.pointer) toss3("Stmt has been closed.");
        return stmt;
      };
      const isSupportedBindType = function(v2) {
        let t2 = BindTypes[null === v2 || void 0 === v2 ? "null" : typeof v2];
        switch (t2) {
          case BindTypes.boolean:
          case BindTypes.null:
          case BindTypes.number:
          case BindTypes.string:
            return t2;
          case BindTypes.bigint:
            return wasm.bigIntEnabled ? t2 : void 0;
          default:
            return util.isBindableTypedArray(v2) ? BindTypes.blob : void 0;
        }
      };
      const affirmSupportedBindType = function(v2) {
        return isSupportedBindType(v2) || toss3("Unsupported bind() argument type:", typeof v2);
      };
      const affirmParamIndex = function(stmt, key) {
        const n = "number" === typeof key ? key : capi.sqlite3_bind_parameter_index(stmt.pointer, key);
        if (0 === n || !util.isInt32(n)) toss3("Invalid bind() parameter name: " + key);
        else if (n < 1 || n > stmt.parameterCount) toss3("Bind index", key, "is out of range.");
        return n;
      };
      const __execLock = /* @__PURE__ */ new Set();
      const __stmtMayGet = /* @__PURE__ */ new Set();
      const affirmNotLockedByExec = function(stmt, currentOpName) {
        if (__execLock.has(stmt)) toss3("Operation is illegal when statement is locked:", currentOpName);
        return stmt;
      };
      const bindOne = function f(stmt, ndx, bindType, val) {
        affirmNotLockedByExec(affirmStmtOpen(stmt), "bind()");
        if (!f._) {
          f._tooBigInt = (v2) => toss3("BigInt value is too big to store without precision loss:", v2);
          f._ = { string: function(stmt2, ndx2, val2, asBlob) {
            const [pStr, n] = wasm.allocCString(val2, true);
            return (asBlob ? capi.sqlite3_bind_blob : capi.sqlite3_bind_text)(stmt2.pointer, ndx2, pStr, n, capi.SQLITE_WASM_DEALLOC);
          } };
        }
        affirmSupportedBindType(val);
        ndx = affirmParamIndex(stmt, ndx);
        let rc = 0;
        switch (null === val || void 0 === val ? BindTypes.null : bindType) {
          case BindTypes.null:
            rc = capi.sqlite3_bind_null(stmt.pointer, ndx);
            break;
          case BindTypes.string:
            rc = f._.string(stmt, ndx, val, false);
            break;
          case BindTypes.number: {
            let m;
            if (util.isInt32(val)) m = capi.sqlite3_bind_int;
            else if ("bigint" === typeof val) {
              if (!util.bigIntFits64(val)) f._tooBigInt(val);
              else if (wasm.bigIntEnabled) m = capi.sqlite3_bind_int64;
              else if (util.bigIntFitsDouble(val)) {
                val = Number(val);
                m = capi.sqlite3_bind_double;
              } else f._tooBigInt(val);
            } else {
              val = Number(val);
              if (wasm.bigIntEnabled && Number.isInteger(val) && util.bigIntFits64(val)) m = capi.sqlite3_bind_int64;
              else m = capi.sqlite3_bind_double;
            }
            rc = m(stmt.pointer, ndx, val);
            break;
          }
          case BindTypes.boolean:
            rc = capi.sqlite3_bind_int(stmt.pointer, ndx, val ? 1 : 0);
            break;
          case BindTypes.blob: {
            if ("string" === typeof val) {
              rc = f._.string(stmt, ndx, val, true);
              break;
            } else if (val instanceof ArrayBuffer) val = new Uint8Array(val);
            else if (!util.isBindableTypedArray(val)) toss3("Binding a value as a blob requires", "that it be a string, Uint8Array, Int8Array, or ArrayBuffer.");
            const pBlob = wasm.alloc(val.byteLength || 1);
            wasm.heap8().set(val.byteLength ? val : [0], Number(pBlob));
            rc = capi.sqlite3_bind_blob(stmt.pointer, ndx, pBlob, val.byteLength, capi.SQLITE_WASM_DEALLOC);
            break;
          }
          default:
            sqlite3.config.warn("Unsupported bind() argument type:", val);
            toss3("Unsupported bind() argument type: " + typeof val);
        }
        if (rc) DB.checkRc(stmt.db.pointer, rc);
        return stmt;
      };
      Stmt.prototype = {
        /**
        "Finalizes" this statement. This is a no-op if the statement
        has already been finalized. Returns the result of
        sqlite3_finalize() (0 on success, non-0 on error), or the
        undefined value if the statement has already been
        finalized. Regardless of success or failure, most methods in
        this class will throw if called after this is.
        
        This method always throws if called when it is illegal to do
        so. Namely, when triggered via a per-row callback handler of a
        DB.exec() call.
        
        If Stmt does not own its underlying (sqlite3_stmt*) (see
        Stmt.wrapHandle()) then this function will not pass it to
        sqlite3_finalize() and will return 0.
        
        As of version 3.55, passing this object to sqlite3_finalize()
        is well-behaved, in that it will clean up the various
        oo1-related internal bookkeeping. It will, however, also bypass
        the statement-locking checks, enabling it to be (illegally)
        finalized at times when this method would otherwise throw.
        In prior versions doing so would leave this object holding
        a stale pointer.
        */
        finalize: function() {
          const ptr = this.pointer;
          if (ptr) {
            affirmNotLockedByExec(this, "finalize()");
            if (__doesNotOwnHandle.delete(this)) {
              __oo1NativeDisposerStmt(ptr, this);
              return 0;
            }
            return capi.sqlite3_finalize(ptr);
          }
        },
        /**
        Clears all bound values. Returns this object.  Throws if this
        statement has been finalized or if modification of the
        statement is currently illegal (e.g. in the per-row callback of
        a DB.exec() call).
        */
        clearBindings: function() {
          affirmNotLockedByExec(affirmStmtOpen(this), "clearBindings()");
          capi.sqlite3_clear_bindings(this.pointer);
          __stmtMayGet.delete(this);
          return this;
        },
        /**
        Resets this statement so that it may be step()ed again from the
        beginning. Returns this object. Throws if this statement has
        been finalized, if it may not legally be reset because it is
        currently being used from a DB.exec() callback, or if the
        underlying call to sqlite3_reset() returns non-0.
        
        If passed a truthy argument then this.clearBindings() is
        also called, otherwise any existing bindings, along with
        any memory allocated for them, are retained.
        
        Clients must not use capi.sqlite3_reset() with this object
        because this method does book-keeping specific to this class,
        e.g. the pieces which ensure that the column-fetching methods
        throw when called without a corresponding step().
        
        In versions 3.42.0 and earlier, this function did not throw if
        sqlite3_reset() returns non-0, but it was discovered that
        throwing (or significant extra client-side code) is necessary
        in order to avoid certain silent failure scenarios, as
        discussed at:
        
        https://sqlite.org/forum/forumpost/36f7a2e7494897df
        */
        reset: function(alsoClearBinds) {
          affirmNotLockedByExec(this, "reset()");
          if (alsoClearBinds) this.clearBindings();
          const rc = capi.sqlite3_reset(affirmStmtOpen(this).pointer);
          __stmtMayGet.delete(this);
          checkSqlite3Rc(this.db, rc);
          return this;
        },
        /**
        Works like reset() except that it returns the underlying
        C-level result code instead of throwing if that code represents
        an error.
        
        Clients must not use capi.sqlite3_reset() for this purpose
        because this method (like reset()) does book-keeping specific
        to this class.
        
        Throws if an exec() is underway.
        
        The use case this addresses is when a step() fails due to,
        e.g., a locking error: a following reset() will report that
        locking error by throwing and that's sometimes inconvenient.
        
        Added in 3.54.
        */
        resetNoThrow: function(alsoClearBinds) {
          affirmNotLockedByExec(this, "reset()");
          if (alsoClearBinds) this.clearBindings();
          const rc = capi.sqlite3_reset(affirmStmtOpen(this).pointer);
          __stmtMayGet.delete(this);
          return rc;
        },
        /**
        Binds one or more values to its bindable parameters. It
        accepts 1 or 2 arguments:
        
        If passed a single argument, it must be either an array, an
        object, or a value of a bindable type (see below).
        
        If passed 2 arguments, the first one is the 1-based bind
        index or bindable parameter name and the second one must be
        a value of a bindable type.
        
        Bindable value types:
        
        - null is bound as NULL.
        
        - undefined as a standalone value is a no-op intended to
        simplify certain client-side use cases: passing undefined as
        a value to this function will not actually bind anything and
        this function will skip confirmation that binding is even
        legal. (Those semantics simplify certain client-side uses.)
        Conversely, a value of undefined as an array or object
        property when binding an array/object (see below) is treated
        the same as null.
        
        - Numbers are bound as either doubles or integers: doubles if
        they are larger than 32 bits, else double or int32, depending
        on whether they have a fractional part. Booleans are bound as
        integer 0 or 1. It is not expected the distinction of binding
        doubles which have no fractional parts and integers is
        significant for the majority of clients due to sqlite3's data
        typing model. If BigInt support is enabled then this routine
        will bind BigInt values as 64-bit integers if they'll fit in
        64 bits. If that support disabled, it will store the BigInt
        as an int32 or a double if it can do so without loss of
        precision. If the BigInt is _too BigInt_ then it will throw.
        
        - Strings are bound as strings (use bindAsBlob() to force
        blob binding).
        
        - Uint8Array, Int8Array, and ArrayBuffer instances are bound as
        blobs.
        
        If passed an array, each element of the array is bound at
        the parameter index equal to the array index plus 1
        (because arrays are 0-based but binding is 1-based).
        
        If passed an object, each object key is treated as a
        bindable parameter name. The object keys _must_ match any
        bindable parameter names, including any `$`, `@`, or `:`
        prefix. Because `$` is a legal identifier chararacter in
        JavaScript, that is the suggested prefix for bindable
        parameters: `stmt.bind({$a: 1, $b: 2})`.
        
        It returns this object on success and throws on
        error. Errors include:
        
        - Any bind index is out of range, a named bind parameter
        does not match, or this statement has no bindable
        parameters.
        
        - Any value to bind is of an unsupported type.
        
        - Passed no arguments or more than two.
        
        - The statement has been finalized.
        */
        bind: function() {
          affirmStmtOpen(this);
          let ndx, arg;
          switch (arguments.length) {
            case 1:
              ndx = 1;
              arg = arguments[0];
              break;
            case 2:
              ndx = arguments[0];
              arg = arguments[1];
              break;
            default:
              toss3("Invalid bind() arguments.");
          }
          if (void 0 === arg) return this;
          else if (!this.parameterCount) toss3("This statement has no bindable parameters.");
          __stmtMayGet.delete(this);
          if (null === arg) return bindOne(this, ndx, BindTypes.null, arg);
          else if (Array.isArray(arg)) {
            if (1 !== arguments.length) toss3("When binding an array, an index argument is not permitted.");
            arg.forEach((v2, i) => bindOne(this, i + 1, affirmSupportedBindType(v2), v2));
            return this;
          } else if (arg instanceof ArrayBuffer) arg = new Uint8Array(arg);
          if ("object" === typeof arg && !util.isBindableTypedArray(arg)) {
            if (1 !== arguments.length) toss3("When binding an object, an index argument is not permitted.");
            Object.keys(arg).forEach((k2) => bindOne(this, k2, affirmSupportedBindType(arg[k2]), arg[k2]));
            return this;
          } else return bindOne(this, ndx, affirmSupportedBindType(arg), arg);
        },
        /**
        Special case of bind() which binds the given value using the
        BLOB binding mechanism instead of the default selected one for
        the value. The ndx may be a numbered or named bind index. The
        value must be of type string, null/undefined (both get treated
        as null), or a TypedArray of a type supported by the bind()
        API. This API cannot bind numbers as blobs.
        
        If passed a single argument, a bind index of 1 is assumed and
        the first argument is the value.
        */
        bindAsBlob: function(ndx, arg) {
          affirmStmtOpen(this);
          if (1 === arguments.length) {
            arg = ndx;
            ndx = 1;
          }
          const t2 = affirmSupportedBindType(arg);
          if (BindTypes.string !== t2 && BindTypes.blob !== t2 && BindTypes.null !== t2) toss3("Invalid value type for bindAsBlob()");
          return bindOne(this, ndx, BindTypes.blob, arg);
        },
        /**
        Steps the statement one time. If the result indicates that a
        row of data is available, a truthy value is returned.  If no
        row of data is available, a falsy value is returned.  Throws on
        error.
        */
        step: function() {
          affirmNotLockedByExec(this, "step()");
          const rc = capi.sqlite3_step(affirmStmtOpen(this).pointer);
          switch (rc) {
            case capi.SQLITE_DONE:
              __stmtMayGet.delete(this);
              return false;
            case capi.SQLITE_ROW:
              __stmtMayGet.add(this);
              return true;
            default:
              __stmtMayGet.delete(this);
              sqlite3.config.warn("sqlite3_step() rc=", rc, capi.sqlite3_js_rc_str(rc), "SQL =", capi.sqlite3_sql(this.pointer));
              DB.checkRc(this.db.pointer, rc);
          }
        },
        /**
        Functions exactly like step() except that...
        
        1) On success, it calls this.reset() and returns this object.
        
        2) On error, it throws and does not call reset().
        
        This is intended to simplify constructs like:
        
        ```
        for(...) {
        stmt.bind(...).stepReset();
        }
        ```
        
        Note that the reset() call makes it illegal to call this.get()
        after the step.
        */
        stepReset: function() {
          this.step();
          return this.reset();
        },
        /**
        Functions like step() except that it calls finalize() on this
        statement immediately after stepping, even if the step() call
        throws.
        
        On success, it returns true if the step indicated that a row of
        data was available, else it returns a falsy value.
        
        This is intended to simplify use cases such as:
        
        ```
        aDb.prepare("insert into foo(a) values(?)").bind(123).stepFinalize();
        ```
        */
        stepFinalize: function() {
          try {
            const rc = this.step();
            this.reset();
            return rc;
          } finally {
            try {
              this.finalize();
            } catch (e) {
            }
          }
        },
        /**
        Fetches the value from the given 0-based column index of
        the current data row, throwing if index is out of range.
        
        Requires that step() has just returned a truthy value, else
        an exception is thrown.
        
        By default it will determine the data type of the result
        automatically. If passed a second argument, it must be one of
        the enumeration values for sqlite3 types, which are defined as
        members of the sqlite3.capi namespace: SQLITE_INTEGER,
        SQLITE_FLOAT, SQLITE_TEXT, SQLITE_BLOB. Any other value, except
        for undefined, will trigger an exception. Passing undefined is
        the same as not passing a value. It is legal to, e.g., fetch an
        integer value as a string, in which case sqlite3 will convert
        the value to a string.
        
        Blobs are returned as Uint8Array instances.
        
        If ndx is an array, this function behaves a differently: it
        assigns the indexes of the array, from 0 to the number of
        result columns, to the values of the corresponding column,
        and returns that array.
        
        If ndx is a plain object, this function behaves even
        differentlier: it assigns the properties of the object to
        the values of their corresponding result columns and returns
        that object.
        
        Performance note: this class does not cache its column names
        because a reprepare may change them and we have(?) no(?) way of
        hooking into that to invalidate the cache. A side effect of
        that is that this function, when ndx is an object, has to copy
        those names from the WASM side on each call. When fetching many
        objects, DB.exec() can do so more efficiently by caching those
        names for the duration of the query. In large result sets the
        runtime difference is human-perceivable.
        
        Behavior change notice: prior to 3.54, the asType argument was
        ignored when ndx is an array or object, the justification being
        that we're generally fetching rows of mixed data types. As of
        3.54, it still behaves that way when passed the undefined value
        resp. is not passed a value, but will coerce each column to the
        requested type if it is not the undefined value. It is not
        believed that this change adversely affects any existing
        client-level code because this argument was ignored and
        applications passing a non-undefined value were not necessarily
        getting back what they had specified (or did so only because
        all of the data was of that type, in which case the new
        behavior is identical for those queries).
        
        Potential TODO: add type ID SQLITE_JSON, which fetches the
        result as a string and passes it (if it's not null) to
        JSON.parse(), returning the result of that. Until then,
        getJSON() can be used for that.
        */
        get: function(ndx, asType) {
          if (!__stmtMayGet.has(affirmStmtOpen(this))) toss3("Stmt.step() has not (recently) returned true.");
          if (Array.isArray(ndx)) {
            let i = 0;
            const n = this.columnCount;
            while (i < n) {
              ndx[i] = __stmtGetColumn(this, i, asType);
              ++i;
            }
            return ndx;
          } else if (ndx && "object" === typeof ndx) {
            let i = 0;
            const n = this.columnCount;
            while (i < n) {
              ndx[capi.sqlite3_column_name(this.pointer, i)] = __stmtGetColumn(this, i, asType);
              ++i;
            }
            return ndx;
          }
          affirmColIndex(this, ndx);
          return __stmtGetColumn(this, ndx, asType);
        },
        /** Equivalent to get(ndx) but coerces the result to an
        integer. */
        getInt: function(ndx) {
          return this.get(ndx, capi.SQLITE_INTEGER);
        },
        /** Equivalent to get(ndx) but coerces the result to a
        float. */
        getFloat: function(ndx) {
          return this.get(ndx, capi.SQLITE_FLOAT);
        },
        /** Equivalent to get(ndx) but coerces the result to a
        string. */
        getString: function(ndx) {
          return this.get(ndx, capi.SQLITE_TEXT);
        },
        /** Equivalent to get(ndx) but coerces the result to a
        Uint8Array. */
        getBlob: function(ndx) {
          return this.get(ndx, capi.SQLITE_BLOB);
        },
        /**
        A convenience wrapper around get() which fetches the value
        as a string and then, if it is not null, passes it to
        JSON.parse(), returning that result. Throws if parsing
        fails. If the result is null, null is returned. An empty
        string, on the other hand, will trigger an exception.
        */
        getJSON: function(ndx) {
          const s = this.get(ndx, capi.SQLITE_STRING);
          return null === s ? s : JSON.parse(s);
        },
        /**
        Returns the result column name of the given index, or
        throws if index is out of bounds or this statement has been
        finalized. This can be used without having run step()
        first.
        */
        getColumnName: function(ndx) {
          return capi.sqlite3_column_name(affirmColIndex(affirmStmtOpen(this), ndx).pointer, ndx);
        },
        /**
        If this statement potentially has result columns, this function
        returns an array of all such names. If passed an array, it is
        used as the target and all names are appended to it. Returns
        the target array. Throws if this statement cannot have result
        columns. This object's columnCount property holds the number of
        columns.
        */
        getColumnNames: function(tgt = []) {
          affirmColIndex(affirmStmtOpen(this), 0);
          const n = this.columnCount;
          for (let i = 0; i < n; ++i) tgt.push(capi.sqlite3_column_name(this.pointer, i));
          return tgt;
        },
        /**
        If this statement has named bindable parameters and the
        given name matches one, its 1-based bind index is
        returned. If no match is found, 0 is returned. If it has no
        bindable parameters, the undefined value is returned.
        */
        getParamIndex: function(name) {
          return affirmStmtOpen(this).parameterCount ? capi.sqlite3_bind_parameter_index(this.pointer, name) : void 0;
        },
        /**
        If this statement has named bindable parameters and the given
        index refers to one, its name is returned, else null is
        returned. If this statement has no bound parameters, undefined
        is returned.
        
        Added in 3.47.
        */
        getParamName: function(ndx) {
          return affirmStmtOpen(this).parameterCount ? capi.sqlite3_bind_parameter_name(this.pointer, ndx) : void 0;
        },
        /**
        Behaves like sqlite3_stmt_busy() but throws if this statement
        is closed and returns a value of type boolean instead of integer.
        
        Added in 3.47.
        */
        isBusy: function() {
          return 0 !== capi.sqlite3_stmt_busy(affirmStmtOpen(this));
        },
        /**
        Behaves like sqlite3_stmt_readonly() but throws if this statement
        is closed and returns a value of type boolean instead of integer.
        
        Added in 3.47.
        */
        isReadOnly: function() {
          return 0 !== capi.sqlite3_stmt_readonly(affirmStmtOpen(this));
        }
      };
      {
        const prop = {
          enumerable: true,
          get: function() {
            return __ptrMap.get(this);
          },
          set: () => toss3("The pointer property is read-only.")
        };
        Object.defineProperty(Stmt.prototype, "pointer", prop);
        Object.defineProperty(DB.prototype, "pointer", prop);
      }
      Object.defineProperty(Stmt.prototype, "columnCount", {
        enumerable: false,
        get: function() {
          return capi.sqlite3_column_count(this.pointer);
        },
        set: () => toss3("The columnCount property is read-only.")
      });
      Object.defineProperty(Stmt.prototype, "parameterCount", {
        enumerable: false,
        get: function() {
          return capi.sqlite3_bind_parameter_count(this.pointer);
        },
        set: () => toss3("The parameterCount property is read-only.")
      });
      Stmt.wrapHandle = function(oo1db, pStmt, takeOwnership = false) {
        if (!(oo1db instanceof DB) || !oo1db.pointer) throw new sqlite3.SQLite3Error(sqlite3.SQLITE_MISUSE, "First argument must be an opened sqlite3.oo1.DB instance");
        if (!pStmt || !wasm.isPtr(pStmt)) throw new sqlite3.SQLite3Error(sqlite3.SQLITE_MISUSE, "Second argument must be a WASM sqlite3_stmt pointer");
        return new Stmt(oo1db, pStmt, BindTypes, !!takeOwnership);
      };
      sqlite3.oo1 = {
        DB,
        Stmt
      };
    });
    sqlite3ApiBootstrap.initializers.push(function(sqlite3) {
      const util = sqlite3.util;
      sqlite3.initWorker1API = function() {
        "use strict";
        const toss = (...args) => {
          throw new Error(args.join(" "));
        };
        if (!(globalThis.WorkerGlobalScope instanceof Function)) toss("initWorker1API() must be run from a Worker thread.");
        const sqlite32 = this.sqlite3 || toss("Missing this.sqlite3 object.");
        const DB = sqlite32.oo1.DB;
        const getDbId = function(db) {
          let id = wState.idMap.get(db);
          if (id) return id;
          id = "db#" + ++wState.idSeq + ":" + Math.floor(Math.random() * 1e8) + ":" + Math.floor(Math.random() * 1e8);
          wState.idMap.set(db, id);
          return id;
        };
        const wState = {
          /**
          Each opened DB is added to this.dbList, and the first entry in
          that list is the default db. As each db is closed, its entry is
          removed from the list.
          */
          dbList: [],
          /** Sequence number of dbId generation. */
          idSeq: 0,
          /** Map of DB instances to dbId. */
          idMap: /* @__PURE__ */ new WeakMap(),
          /** Temp holder for "transferable" postMessage() state. */
          xfer: [],
          open: function(opt) {
            const db = new DB(opt);
            this.dbs[getDbId(db)] = db;
            if (this.dbList.indexOf(db) < 0) this.dbList.push(db);
            return db;
          },
          close: function(db, alsoUnlink) {
            if (db) {
              delete this.dbs[getDbId(db)];
              const filename = db.filename;
              const pVfs = util.sqlite3__wasm_db_vfs(db.pointer, 0);
              db.close();
              const ddNdx = this.dbList.indexOf(db);
              if (ddNdx >= 0) this.dbList.splice(ddNdx, 1);
              if (alsoUnlink && filename && pVfs) util.sqlite3__wasm_vfs_unlink(pVfs, filename);
            }
          },
          /**
          Posts the given worker message value. If xferList is provided,
          it must be an array, in which case a copy of it passed as
          postMessage()'s second argument and xferList.length is set to
          0.
          */
          post: function(msg, xferList) {
            if (xferList && xferList.length) {
              globalThis.postMessage(msg, Array.from(xferList));
              xferList.length = 0;
            } else globalThis.postMessage(msg);
          },
          /** Map of DB IDs to DBs. */
          dbs: /* @__PURE__ */ Object.create(null),
          /** Fetch the DB for the given id. Throw if require=true and the
          id is not valid, else return the db or undefined. */
          getDb: function(id, require3 = true) {
            return this.dbs[id] || (require3 ? toss("Unknown (or closed) DB ID:", id) : void 0);
          }
        };
        const affirmDbOpen = function(db = wState.dbList[0]) {
          return db && db.pointer ? db : toss("DB is not opened.");
        };
        const getMsgDb = function(msgData, affirmExists = true) {
          const db = wState.getDb(msgData.dbId, false) || wState.dbList[0];
          return affirmExists ? affirmDbOpen(db) : db;
        };
        const getDefaultDbId = function() {
          return wState.dbList[0] && getDbId(wState.dbList[0]);
        };
        const wMsgHandler = {
          open: function(ev) {
            const oargs = /* @__PURE__ */ Object.create(null), args = ev.args || /* @__PURE__ */ Object.create(null);
            if (args.simulateError) toss("Throwing because of simulateError flag.");
            const rc = /* @__PURE__ */ Object.create(null);
            oargs.vfs = args.vfs;
            oargs.filename = args.filename || "";
            const db = wState.open(oargs);
            rc.filename = db.filename;
            rc.persistent = !!sqlite32.capi.sqlite3_js_db_uses_vfs(db.pointer, "opfs");
            rc.dbId = getDbId(db);
            rc.vfs = db.dbVfsName();
            return rc;
          },
          close: function(ev) {
            const db = getMsgDb(ev, false);
            const response = { filename: db && db.filename };
            if (db) {
              const doUnlink = ev.args && "object" === typeof ev.args ? !!ev.args.unlink : false;
              wState.close(db, doUnlink);
            }
            return response;
          },
          exec: function(ev) {
            const rc = "string" === typeof ev.args ? { sql: ev.args } : ev.args || /* @__PURE__ */ Object.create(null);
            if ("stmt" === rc.rowMode) toss("Invalid rowMode for 'exec': stmt mode", "does not work in the Worker API.");
            else if (!rc.sql) toss("'exec' requires input SQL.");
            const db = getMsgDb(ev);
            if (rc.callback || Array.isArray(rc.resultRows)) db._blobXfer = wState.xfer;
            const theCallback = rc.callback;
            let rowNumber = 0;
            const hadColNames = !!rc.columnNames;
            if ("string" === typeof theCallback) {
              if (!hadColNames) rc.columnNames = [];
              rc.callback = function(row, stmt) {
                wState.post({
                  type: theCallback,
                  columnNames: rc.columnNames,
                  rowNumber: ++rowNumber,
                  row
                }, wState.xfer);
              };
            }
            try {
              const changeCount = !!rc.countChanges ? db.changes(true, 64 === rc.countChanges) : void 0;
              db.exec(rc);
              if (void 0 !== changeCount) rc.changeCount = db.changes(true, 64 === rc.countChanges) - changeCount;
              const lastInsertRowId = !!rc.lastInsertRowId ? sqlite32.capi.sqlite3_last_insert_rowid(db) : void 0;
              if (void 0 !== lastInsertRowId) rc.lastInsertRowId = lastInsertRowId;
              if (rc.callback instanceof Function) {
                rc.callback = theCallback;
                wState.post({
                  type: theCallback,
                  columnNames: rc.columnNames,
                  rowNumber: null,
                  row: void 0
                });
              }
            } finally {
              delete db._blobXfer;
              if (rc.callback) rc.callback = theCallback;
            }
            return rc;
          },
          "config-get": function() {
            const rc = /* @__PURE__ */ Object.create(null), src = sqlite32.config;
            ["bigIntEnabled"].forEach(function(k2) {
              if (Object.getOwnPropertyDescriptor(src, k2)) rc[k2] = src[k2];
            });
            rc.version = sqlite32.version;
            rc.vfsList = sqlite32.capi.sqlite3_js_vfs_list();
            return rc;
          },
          /**
          Exports the database to a byte array, as per
          sqlite3_serialize(). Response is an object:
          
          {
          byteArray:  Uint8Array (db file contents),
          filename: the current db filename,
          mimetype: 'application/x-sqlite3'
          }
          */
          export: function(ev) {
            const db = getMsgDb(ev);
            const response = {
              byteArray: sqlite32.capi.sqlite3_js_db_export(db.pointer),
              filename: db.filename,
              mimetype: "application/x-sqlite3"
            };
            wState.xfer.push(response.byteArray.buffer);
            return response;
          },
          toss: function(ev) {
            toss("Testing worker exception");
          }
        };
        globalThis.onmessage = async function(ev) {
          ev = ev.data;
          let result, dbId = ev.dbId, evType = ev.type;
          const arrivalTime = performance.now();
          try {
            if (wMsgHandler.hasOwnProperty(evType) && wMsgHandler[evType] instanceof Function) result = await wMsgHandler[evType](ev);
            else toss("Unknown db worker message type:", ev.type);
          } catch (err2) {
            evType = "error";
            result = {
              operation: ev.type,
              message: err2.message,
              errorClass: err2.name,
              input: ev
            };
            if (err2.stack) result.stack = "string" === typeof err2.stack ? err2.stack.split(/\n\s*/) : err2.stack;
          }
          if (!dbId) dbId = result.dbId || getDefaultDbId();
          wState.post({
            type: evType,
            dbId,
            messageId: ev.messageId,
            workerReceivedTime: arrivalTime,
            workerRespondTime: performance.now(),
            departureTime: ev.departureTime,
            result
          }, wState.xfer);
        };
        globalThis.postMessage({
          type: "sqlite3-api",
          result: "worker1-ready"
        });
      }.bind({ sqlite3 });
    });
    sqlite3ApiBootstrap.initializers.push(function(sqlite3) {
      const wasm = sqlite3.wasm, capi = sqlite3.capi, toss = sqlite3.util.toss3;
      const vfs = /* @__PURE__ */ Object.create(null);
      sqlite3.vfs = vfs;
      capi.sqlite3_vfs.prototype.registerVfs = function(asDefault = false) {
        if (!(this instanceof sqlite3.capi.sqlite3_vfs)) toss("Expecting a sqlite3_vfs-type argument.");
        const rc = capi.sqlite3_vfs_register(this, asDefault ? 1 : 0);
        if (rc) toss("sqlite3_vfs_register(", this, ") failed with rc", rc);
        if (this.pointer !== capi.sqlite3_vfs_find(this.$zName)) toss("BUG: sqlite3_vfs_find(vfs.$zName) failed for just-installed VFS", this);
        return this;
      };
      vfs.installVfs = function(opt) {
        let count = 0;
        const propList = ["io", "vfs"];
        for (const key of propList) {
          const o = opt[key];
          if (o) {
            ++count;
            o.struct.installMethods(o.methods, !!o.applyArgcCheck);
            if ("vfs" === key) {
              if (!o.struct.$zName && "string" === typeof o.name) o.struct.addOnDispose(o.struct.$zName = wasm.allocCString(o.name));
              o.struct.registerVfs(!!o.asDefault);
            }
          }
        }
        if (!count) toss("Misuse: installVfs() options object requires at least", "one of:", propList);
        return this;
      };
    });
    sqlite3ApiBootstrap.initializers.push(function(sqlite3) {
      if (!sqlite3.wasm.exports.sqlite3_declare_vtab) return;
      const wasm = sqlite3.wasm, capi = sqlite3.capi, toss = sqlite3.util.toss3;
      const vtab = /* @__PURE__ */ Object.create(null);
      sqlite3.vtab = vtab;
      const sii = capi.sqlite3_index_info;
      sii.prototype.nthConstraint = function(n, asPtr = false) {
        if (n < 0 || n >= this.$nConstraint) return false;
        const ptr = wasm.ptr.add(this.$aConstraint, sii.sqlite3_index_constraint.structInfo.sizeof * n);
        return asPtr ? ptr : new sii.sqlite3_index_constraint(ptr);
      };
      sii.prototype.nthConstraintUsage = function(n, asPtr = false) {
        if (n < 0 || n >= this.$nConstraint) return false;
        const ptr = wasm.ptr.add(this.$aConstraintUsage, sii.sqlite3_index_constraint_usage.structInfo.sizeof * n);
        return asPtr ? ptr : new sii.sqlite3_index_constraint_usage(ptr);
      };
      sii.prototype.nthOrderBy = function(n, asPtr = false) {
        if (n < 0 || n >= this.$nOrderBy) return false;
        const ptr = wasm.ptr.add(this.$aOrderBy, sii.sqlite3_index_orderby.structInfo.sizeof * n);
        return asPtr ? ptr : new sii.sqlite3_index_orderby(ptr);
      };
      const __xWrapFactory = function(methodName, StructType) {
        return function(ptr, removeMapping = false) {
          if (0 === arguments.length) ptr = new StructType();
          if (ptr instanceof StructType) {
            this.set(ptr.pointer, ptr);
            return ptr;
          } else if (!wasm.isPtr(ptr)) sqlite3.SQLite3Error.toss("Invalid argument to", methodName + "()");
          let rc = this.get(ptr);
          if (removeMapping) this.delete(ptr);
          return rc;
        }.bind(/* @__PURE__ */ new Map());
      };
      const StructPtrMapper = function(name, StructType) {
        const __xWrap = __xWrapFactory(name, StructType);
        return Object.assign(/* @__PURE__ */ Object.create(null), {
          /** The StructType object for this object's API. */
          StructType,
          /**
          Creates a new StructType object, writes its `pointer`
          value to the given output pointer, and returns that
          object. Its intended usage depends on StructType:
          
          sqlite3_vtab: to be called from sqlite3_module::xConnect()
          or xCreate() implementations.
          
          sqlite3_vtab_cursor: to be called from xOpen().
          
          This will throw if allocation of the StructType instance
          fails or if ppOut is not a pointer-type value.
          */
          create: (ppOut) => {
            const rc = __xWrap();
            wasm.pokePtr(ppOut, rc.pointer);
            return rc;
          },
          /**
          Returns the StructType object previously mapped to the
          given pointer using create(). Its intended usage depends
          on StructType:
          
          sqlite3_vtab: to be called from sqlite3_module methods which
          take a (sqlite3_vtab*) pointer _except_ for
          xDestroy()/xDisconnect(), which should use unget() or dispose().
          
          sqlite3_vtab_cursor: to be called from any sqlite3_module methods
          which take a `sqlite3_vtab_cursor*` argument except xClose(),
          which should use unget() or dispose().
          
          Rule to remember: _never_ call dispose() on an instance
          returned by this function.
          */
          get: (pCObj) => __xWrap(pCObj),
          /**
          Identical to get() but also disconnects the mapping between the
          given pointer and the returned StructType object, such that
          future calls to this function or get() with the same pointer
          will return the undefined value. Its intended usage depends
          on StructType:
          
          sqlite3_vtab: to be called from sqlite3_module::xDisconnect() or
          xDestroy() implementations or in error handling of a failed
          xCreate() or xConnect().
          
          sqlite3_vtab_cursor: to be called from xClose() or during
          cleanup in a failed xOpen().
          
          Calling this method obligates the caller to call dispose() on
          the returned object when they're done with it.
          */
          unget: (pCObj) => __xWrap(pCObj, true),
          /**
          Works like unget() plus it calls dispose() on the
          StructType object.
          */
          dispose: (pCObj) => __xWrap(pCObj, true)?.dispose?.()
        });
      };
      vtab.xVtab = StructPtrMapper("xVtab", capi.sqlite3_vtab);
      vtab.xCursor = StructPtrMapper("xCursor", capi.sqlite3_vtab_cursor);
      vtab.xIndexInfo = (pIdxInfo) => new capi.sqlite3_index_info(pIdxInfo);
      vtab.xError = function f(methodName, err2, defaultRc) {
        if (f.errorReporter instanceof Function) try {
          f.errorReporter("sqlite3_module::" + methodName + "(): " + err2.message);
        } catch (e) {
        }
        let rc;
        if (err2 instanceof sqlite3.WasmAllocError) rc = capi.SQLITE_NOMEM;
        else if (arguments.length > 2) rc = defaultRc;
        else if (err2 instanceof sqlite3.SQLite3Error) rc = err2.resultCode;
        return rc || capi.SQLITE_ERROR;
      };
      vtab.xError.errorReporter = sqlite3.config.error.bind(sqlite3.config);
      vtab.xRowid = (ppRowid64, value) => wasm.poke(ppRowid64, value, "i64");
      vtab.setupModule = function(opt) {
        let createdMod = false;
        const mod = this instanceof capi.sqlite3_module ? this : opt.struct || (createdMod = new capi.sqlite3_module());
        try {
          const methods = opt.methods || toss("Missing 'methods' object.");
          for (const e of Object.entries({
            xConnect: "xCreate",
            xDisconnect: "xDestroy"
          })) {
            const k2 = e[0], v2 = e[1];
            if (true === methods[k2]) methods[k2] = methods[v2];
            else if (true === methods[v2]) methods[v2] = methods[k2];
          }
          if (opt.catchExceptions) {
            const fwrap = function(methodName, func) {
              if (["xConnect", "xCreate"].indexOf(methodName) >= 0) return function(pDb2, pAux, argc, argv, ppVtab, pzErr) {
                try {
                  return func(...arguments) || 0;
                } catch (e) {
                  if (!(e instanceof sqlite3.WasmAllocError)) {
                    wasm.dealloc(wasm.peekPtr(pzErr));
                    wasm.pokePtr(pzErr, wasm.allocCString(e.message));
                  }
                  return vtab.xError(methodName, e);
                }
              };
              else return function(...args) {
                try {
                  return func(...args) || 0;
                } catch (e) {
                  return vtab.xError(methodName, e);
                }
              };
            };
            const mnames = [
              "xCreate",
              "xConnect",
              "xBestIndex",
              "xDisconnect",
              "xDestroy",
              "xOpen",
              "xClose",
              "xFilter",
              "xNext",
              "xEof",
              "xColumn",
              "xRowid",
              "xUpdate",
              "xBegin",
              "xSync",
              "xCommit",
              "xRollback",
              "xFindFunction",
              "xRename",
              "xSavepoint",
              "xRelease",
              "xRollbackTo",
              "xShadowName"
            ];
            const remethods = /* @__PURE__ */ Object.create(null);
            for (const k2 of mnames) {
              const m = methods[k2];
              if (!(m instanceof Function)) continue;
              else if ("xConnect" === k2 && methods.xCreate === m) remethods[k2] = methods.xCreate;
              else if ("xCreate" === k2 && methods.xConnect === m) remethods[k2] = methods.xConnect;
              else remethods[k2] = fwrap(k2, m);
            }
            mod.installMethods(remethods, false);
          } else mod.installMethods(methods, !!opt.applyArgcCheck);
          if (0 === mod.$iVersion) {
            let v2;
            if ("number" === typeof opt.iVersion) v2 = opt.iVersion;
            else if (mod.$xIntegrity) v2 = 4;
            else if (mod.$xShadowName) v2 = 3;
            else if (mod.$xSavePoint || mod.$xRelease || mod.$xRollbackTo) v2 = 2;
            else v2 = 1;
            mod.$iVersion = v2;
          }
        } catch (e) {
          if (createdMod) createdMod.dispose();
          throw e;
        }
        return mod;
      };
      capi.sqlite3_module.prototype.setupModule = function(opt) {
        return vtab.setupModule.call(this, opt);
      };
    });
    sqlite3ApiBootstrap.initializers.push(function(sqlite3) {
      delete sqlite3.capi.sqlite3_kvvfs_methods;
      delete sqlite3.capi.KVVfsFile;
    });
    try {
      const bootstrapConfig = Object.assign(
        /* @__PURE__ */ Object.create(null),
        /** The WASM-environment-dependent configuration for sqlite3ApiBootstrap() */
        {
          memory: "undefined" !== typeof wasmMemory ? wasmMemory : EmscriptenModule["wasmMemory"],
          exports: "undefined" !== typeof wasmExports ? wasmExports : Object.prototype.hasOwnProperty.call(EmscriptenModule, "wasmExports") ? EmscriptenModule["wasmExports"] : EmscriptenModule["asm"]
        },
        sqlite3ApiBootstrap.defaultConfig,
        globalThis.sqlite3ApiConfig ?? {}
      );
      sqlite3InitScriptInfo.debugModule("Bootstrapping lib config", bootstrapConfig);
      return sqlite3ApiBootstrap(bootstrapConfig);
    } catch (e) {
      console.error("sqlite3ApiBootstrap() error:", e);
      throw e;
    }
  };
  return Module;
}
var sqlite3InitModule = (function() {
  const originalInit = sqlite3InitModule$1;
  if (!originalInit) throw new Error("Expecting sqlite3InitModule to be defined by the Emscripten build.");
  const sIMS = Object.assign(/* @__PURE__ */ Object.create(null), {
    moduleScript: globalThis?.document?.currentScript,
    isWorker: "undefined" !== typeof WorkerGlobalScope,
    location: globalThis?.location,
    urlParams: globalThis?.location?.href ? new URL(globalThis.location.href).searchParams : new URLSearchParams(),
    wasmFilename: "sqlite3.wasm"
  });
  sIMS.debugModule = sIMS.urlParams.has("sqlite3.debugModule") ? (...args) => console.warn("sqlite3.debugModule:", ...args) : () => {
  };
  const getPathArgument = (key) => {
    const s = sIMS.urlParams.get(key);
    if (!s) return s;
    if (s.indexOf(":") >= 0 || s.indexOf("//") >= 0 || s.indexOf("\\") >= 0) {
      console.warn("Rejecting path string", key, "because it does not look", "like a local path:", s);
      return null;
    }
    return s;
  };
  if (sIMS.urlParams.has("sqlite3.dir")) {
    const s = getPathArgument("sqlite3.dir");
    if (s) sIMS.sqlite3Dir = s + (s[s.length - 1] === "/" ? "" : "/");
  } else if (sIMS.moduleScript?.src) {
    const li = sIMS.moduleScript.src.split("/");
    li.pop();
    sIMS.sqlite3Dir = li.join("/") + "/";
  }
  const sIM = sqlite3InitModule$1 = function ff(...args) {
    sIMS.emscriptenLocateFile = args[0]?.locateFile;
    sIMS.emscriptenInstantiateWasm = args[0]?.instantiateWasm;
    return originalInit(...args).then((EmscriptenModule) => {
      sIMS.debugModule("sqlite3InitModule() sIMS =", sIMS);
      sIMS.debugModule("sqlite3InitModule() EmscriptenModule =", EmscriptenModule);
      const s = EmscriptenModule.runSQLite3PostLoadInit(sIMS, EmscriptenModule, !!ff.__isUnderTest);
      sIMS.debugModule("sqlite3InitModule() sqlite3 =", s);
      return s;
    }).catch((e) => {
      console.error("Exception loading sqlite3 module:", e);
      throw e;
    });
  };
  if (sIMS.moduleScript?.src) {
    const src = sIMS.moduleScript.src.split("/");
    src.pop();
    sIMS.scriptDir = src.join("/") + "/";
  }
  sIMS.debugModule("extern-post-js.c-pp.js sqlite3InitModuleState =", sIMS);
  return sIM;
})();

// ../core/src/sqlite.ts
var sqlitePromise;
function getSqlite() {
  if (!sqlitePromise) {
    sqlitePromise = sqlite3InitModule({
      print: () => {
      },
      printErr: () => {
      }
    });
  }
  return sqlitePromise;
}
var QueryTimeoutError = class extends Error {
  constructor() {
    super("Query took too long and was stopped.");
    this.name = "QueryTimeoutError";
  }
};
var MemoryDatabase = class _MemoryDatabase {
  constructor(sqlite3, db) {
    this.sqlite3 = sqlite3;
    this.db = db;
  }
  sqlite3;
  db;
  static async fromBytes(bytes, opts = {}) {
    const sqlite3 = await getSqlite();
    const db = new sqlite3.oo1.DB(":memory:", opts.writable ? "c" : "r");
    const ptr = sqlite3.wasm.allocFromTypedArray(bytes);
    const { capi } = sqlite3;
    const rc = capi.sqlite3_deserialize(
      db.pointer,
      "main",
      ptr,
      bytes.byteLength,
      bytes.byteLength,
      capi.SQLITE_DESERIALIZE_FREEONCLOSE | (opts.writable ? capi.SQLITE_DESERIALIZE_RESIZEABLE : capi.SQLITE_DESERIALIZE_READONLY)
    );
    if (rc !== 0) {
      db.close();
      throw new Error(`Could not open the library snapshot (sqlite rc=${rc}).`);
    }
    if (!opts.writable) db.exec("PRAGMA query_only = 1");
    return new _MemoryDatabase(sqlite3, db);
  }
  /** Runs one statement that changes data; returns the number of rows changed. */
  run(sql, params = []) {
    this.db.exec({ sql, bind: params.length ? params : void 0 });
    return this.db.changes();
  }
  exec(sql) {
    this.db.exec(sql);
  }
  /** The current database image. */
  export() {
    return this.sqlite3.capi.sqlite3_js_db_export(this.db.pointer);
  }
  /**
   * All rows as objects. Big result sets are fetched as a single JSON string
   * built inside SQLite and parsed once: crossing the WASM boundary per cell is
   * by far the slowest part of reading 20,000+ tracks (5-10x slower).
   * Falls back to row-by-row for results JSON can't hold (BLOBs) or that have
   * duplicate column names.
   */
  all(sql, params = []) {
    const bind = params.length ? params : void 0;
    const names = this.columnNames(sql);
    if (names && names.length && new Set(names).size === names.length) {
      const cols = names.map((n) => `"${n.replace(/"/g, '""')}"`).join(",");
      try {
        const json = this.db.selectValue(`SELECT json_group_array(json_array(${cols})) FROM (${sql})`, bind);
        const rows2 = JSON.parse(json ?? "[]");
        const out = new Array(rows2.length);
        for (let i = 0; i < rows2.length; i++) {
          const r = rows2[i];
          const o = {};
          for (let c = 0; c < names.length; c++) o[names[c]] = r[c];
          out[i] = o;
        }
        return out;
      } catch {
      }
    }
    return this.db.selectObjects(sql, bind);
  }
  nameCache = /* @__PURE__ */ new Map();
  columnNames(sql) {
    let names = this.nameCache.get(sql);
    if (names === void 0) {
      try {
        const stmt = this.db.prepare(sql);
        try {
          names = stmt.getColumnNames();
        } finally {
          stmt.finalize();
        }
      } catch {
        names = null;
      }
      if (this.nameCache.size > 200) this.nameCache.clear();
      this.nameCache.set(sql, names);
    }
    return names;
  }
  get(sql, params = []) {
    return this.db.selectObject(sql, params.length ? params : void 0) ?? void 0;
  }
  tables() {
    return this.db.selectValues("SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name");
  }
  columns(table) {
    return this.db.selectValues("SELECT name FROM pragma_table_info(?)", [table]);
  }
  /**
   * Runs one read-only statement with a row cap and a wall-clock budget.
   * Returns column names and rows.
   */
  readOnlyQuery(sql, params = [], opts = {}) {
    const maxRows = opts.maxRows ?? 500;
    const deadline = Date.now() + (opts.timeoutMs ?? 3e3);
    const stmt = this.db.prepare(sql);
    try {
      if (!this.sqlite3.capi.sqlite3_stmt_readonly(stmt.pointer)) {
        throw new Error("Only read-only SELECT queries are allowed.");
      }
      if (params.length) stmt.bind(params);
      const columns = stmt.getColumnNames();
      const rows2 = [];
      let truncated = false;
      let steps = 0;
      this.sqlite3.capi.sqlite3_progress_handler(this.db.pointer, 1e4, () => Date.now() > deadline ? 1 : 0, 0);
      while (stmt.step()) {
        if (rows2.length >= maxRows) {
          truncated = true;
          break;
        }
        rows2.push(stmt.get([]));
        if (++steps % 256 === 0 && Date.now() > deadline) throw new QueryTimeoutError();
      }
      return { columns, rows: rows2, truncated };
    } catch (e) {
      if (Date.now() > deadline) throw new QueryTimeoutError();
      throw e;
    } finally {
      this.sqlite3.capi.sqlite3_progress_handler(this.db.pointer, 0, 0, 0);
      stmt.finalize();
    }
  }
  close() {
    this.db.close();
  }
};

// ../core/src/engine.ts
var SNAPSHOT_FORMAT = 2;
var HOT_CUE_SLOTS = { 1: "A", 2: "B", 3: "C", 5: "D", 6: "E", 7: "F", 8: "G", 9: "H" };
function normalise(s) {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
}
function num(v2) {
  const n = typeof v2 === "number" ? v2 : typeof v2 === "bigint" ? Number(v2) : Number(v2 ?? 0);
  return Number.isFinite(n) ? n : 0;
}
function str(v2) {
  return v2 === null || v2 === void 0 ? "" : String(v2);
}
function dateOnly(v2) {
  const s = str(v2).trim();
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
}
function parseRekordboxTime(v2) {
  if (typeof v2 !== "string" || !v2.trim()) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(v2.trim());
  if (!m) return null;
  const zone = !m[4] || m[4] === "Z" ? "Z" : m[4].includes(":") ? m[4] : `${m[4].slice(0, 3)}:${m[4].slice(3)}`;
  const t2 = Date.parse(`${m[1]}T${m[2]}${(m[3] ?? "").slice(0, 4)}${zone}`);
  return Number.isNaN(t2) ? null : t2;
}
async function stampOf(path) {
  try {
    const s = await fsp.stat(path);
    return `${s.size}:${s.mtimeMs}:${s.ino}`;
  } catch {
    return "missing";
  }
}
async function fileStamp(dbPath) {
  const [db, wal] = await Promise.all([stampOf(dbPath), stampOf(dbPath + "-wal")]);
  return { db, wal };
}
function sameStamp(a, b) {
  return !!a && !!b && a.db === b.db && a.wal === b.wal;
}
var Schema = class {
  constructor(db) {
    this.db = db;
    this.tables = new Set(db.tables());
  }
  db;
  tables;
  columns = /* @__PURE__ */ new Map();
  columnsOf(table) {
    let cols = this.columns.get(table);
    if (!cols) {
      cols = this.tables.has(table) ? this.db.columns(table) : [];
      this.columns.set(table, cols);
    }
    return cols;
  }
  hasTable(name) {
    return this.tables.has(name);
  }
  cols(table, wanted) {
    const have = new Set(this.columnsOf(table));
    return wanted.filter((c) => have.has(c));
  }
  col(table, name, fallback = "NULL") {
    return this.columnsOf(table).includes(name) ? `"${name}"` : fallback;
  }
  hasColumns(table, ...names) {
    if (!this.hasTable(table)) return false;
    const have = this.columnsOf(table);
    return names.every((n) => have.includes(n));
  }
  notDeleted(alias, table) {
    return this.columnsOf(table).includes("rb_local_deleted") ? `COALESCE(${alias}.rb_local_deleted,0)=0` : "1=1";
  }
};
function hash53(s) {
  let h1 = 3735928559;
  let h2 = 1103547991;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ h1 >>> 16, 2246822507) ^ Math.imul(h2 ^ h2 >>> 13, 3266489909);
  h2 = Math.imul(h2 ^ h2 >>> 16, 2246822507) ^ Math.imul(h1 ^ h1 >>> 13, 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
var CONTENT_COLS = ["ID", "Title", "ArtistID", "AlbumID", "GenreID", "LabelID", "RemixerID", "KeyID", "BPM", "Length", "Rating", "ColorID", "Commnt", "ReleaseYear", "DateCreated", "StockDate", "created_at", "DJPlayCount", "FolderPath", "FileType", "BitRate", "Analysed", "AnalysisDataPath", "OrgArtistID", "ComposerID", "FileNameL", "ReleaseDate", "ServiceID"];
function buildSnapshot(db, base, prev) {
  const t0 = performance.now();
  const sc = new Schema(db);
  const lookup = (table) => {
    const m = /* @__PURE__ */ new Map();
    if (!sc.hasColumns(table, "ID")) return m;
    const have = sc.columnsOf(table);
    const nameCol = ["Name", "ScaleName", "Commnt"].find((c2) => have.includes(c2));
    if (!nameCol) return m;
    for (const r of db.all(`SELECT ID, ${nameCol} AS N FROM ${table}`)) m.set(str(r.ID), str(r.N));
    return m;
  };
  const artists = lookup("djmdArtist");
  const albums = lookup("djmdAlbum");
  const genres = lookup("djmdGenre");
  const labels = lookup("djmdLabel");
  const keys = lookup("djmdKey");
  const colors = lookup("djmdColor");
  const albumArtist = /* @__PURE__ */ new Map();
  if (sc.hasColumns("djmdAlbum", "ID", "AlbumArtistID")) {
    for (const r of db.all("SELECT ID, AlbumArtistID AS A FROM djmdAlbum")) albumArtist.set(str(r.ID), artists.get(str(r.A)) ?? "");
  }
  const myTagNames = lookup("djmdMyTag");
  const tagsByTrack = /* @__PURE__ */ new Map();
  const tagIdsByTrack = /* @__PURE__ */ new Map();
  if (sc.hasColumns("djmdSongMyTag", "ContentID", "MyTagID")) {
    for (const r of db.all(`SELECT ContentID AS C, MyTagID AS T FROM djmdSongMyTag s WHERE ${sc.notDeleted("s", "djmdSongMyTag")}`)) {
      const c2 = str(r.C);
      const ids = tagIdsByTrack.get(c2) ?? [];
      ids.push(str(r.T));
      tagIdsByTrack.set(c2, ids);
      const name = myTagNames.get(str(r.T));
      if (!name) continue;
      const list = tagsByTrack.get(c2) ?? [];
      list.push(name);
      tagsByTrack.set(c2, list);
    }
  }
  const c = sc.cols("djmdContent", CONTENT_COLS);
  if (!c.includes("ID")) throw new Error("This library has no track table Rekordbox Companion can read (djmdContent.ID is missing).");
  const rows2 = db.all(`SELECT ${c.join(",")} FROM djmdContent t WHERE ${sc.notDeleted("t", "djmdContent")}`);
  const prevById = /* @__PURE__ */ new Map();
  if (prev) for (let i = 0; i < prev.tracks.length; i++) prevById.set(prev.tracks[i].id, { t: prev.tracks[i], sig: prev.sigs[i] });
  const tracks = new Array(rows2.length);
  const sigs = new Array(rows2.length);
  let rebuilt = 0;
  let reused = 0;
  for (let i = 0; i < rows2.length; i++) {
    const r = rows2[i];
    const id = str(r.ID);
    const fk = (map, k3) => map.get(str(r[k3])) ?? "";
    let raw = "";
    for (const col of c) raw += str(r[col]) + "";
    raw += [fk(artists, "ArtistID"), fk(albums, "AlbumID"), fk(genres, "GenreID"), fk(labels, "LabelID"), fk(artists, "RemixerID"), fk(keys, "KeyID"), fk(colors, "ColorID"), fk(albumArtist, "AlbumID"), fk(artists, "OrgArtistID"), fk(artists, "ComposerID"), (tagsByTrack.get(id) ?? []).join(""), (tagIdsByTrack.get(id) ?? []).join("")].join("");
    const sig = hash53(raw);
    const old = prevById.get(id);
    if (old && old.sig === sig) {
      tracks[i] = old.t;
      sigs[i] = sig;
      reused++;
      continue;
    }
    rebuilt++;
    sigs[i] = sig;
    const keyRaw = keys.get(str(r.KeyID)) ?? "";
    const k2 = parseKey(keyRaw);
    const rawPath = str(r.FolderPath);
    const streaming = num(r.ServiceID) > 0 || /^(soundcloud|beatport|tidal|spotify|applemusic|beatsource)[:/]/i.test(rawPath);
    const path = streaming ? rawPath : toLocalPath(rawPath);
    const rawRating = num(r.Rating);
    const rating = rawRating > 5 ? Math.round(rawRating / 51) : rawRating;
    const t2 = {
      id,
      title: str(r.Title),
      artist: artists.get(str(r.ArtistID)) ?? "",
      album: albums.get(str(r.AlbumID)) ?? "",
      genre: genres.get(str(r.GenreID)) ?? "",
      label: labels.get(str(r.LabelID)) ?? "",
      remixer: artists.get(str(r.RemixerID)) ?? "",
      key: keyRaw,
      camelot: camelotCode(k2),
      bpm: Math.round(num(r.BPM)) / 100,
      durationSec: num(r.Length),
      rating: Math.min(5, Math.max(0, rating)),
      color: colors.get(str(r.ColorID)) || null,
      comment: str(r.Commnt),
      year: num(r.ReleaseYear) || null,
      dateAdded: dateOnly(r.StockDate) ?? dateOnly(r.DateCreated) ?? dateOnly(r.created_at),
      playCount: num(r.DJPlayCount),
      path,
      fileType: str(r.FileType),
      bitrate: num(r.BitRate),
      myTags: tagsByTrack.get(id) ?? [],
      analysed: r.Analysed === void 0 ? true : num(r.Analysed) > 0,
      isSample: /[\\/]PioneerDJ[\\/]Sampler[\\/]/i.test(path),
      source: streaming ? "streaming" : "local",
      anlzPath: str(r.AnalysisDataPath) || null,
      _key: k2,
      _text: "",
      _smart: {
        title: str(r.Title),
        artist: artists.get(str(r.ArtistID)) ?? "",
        album: albums.get(str(r.AlbumID)) ?? "",
        albumArtist: albumArtist.get(str(r.AlbumID)) ?? "",
        originalArtist: artists.get(str(r.OrgArtistID)) ?? "",
        composer: artists.get(str(r.ComposerID)) ?? "",
        remixer: artists.get(str(r.RemixerID)) ?? "",
        genre: genres.get(str(r.GenreID)) ?? "",
        label: labels.get(str(r.LabelID)) ?? "",
        key: keyRaw,
        comment: str(r.Commnt),
        fileName: str(r.FileNameL) || path.split(/[\\/]/).pop() || "",
        bpm100: num(r.BPM),
        rating,
        playCount: num(r.DJPlayCount),
        durationSec: num(r.Length),
        year: num(r.ReleaseYear),
        colorId: str(r.ColorID),
        myTagIds: tagIdsByTrack.get(id) ?? [],
        stockDate: dateOnly(r.StockDate),
        createdAt: dateOnly(r.created_at) ?? dateOnly(r.DateCreated),
        releaseDate: dateOnly(r.ReleaseDate)
      }
    };
    t2._text = normalise([t2.title, t2.artist, t2.album, t2.genre, t2.label, t2.remixer, t2.comment, ...t2.myTags].join("  "));
    tracks[i] = t2;
  }
  const removed = prev ? prev.tracks.length - reused : 0;
  const byId = new Set(tracks.map((t2) => t2.id));
  const playlistMembers = /* @__PURE__ */ new Map();
  if (sc.hasColumns("djmdSongPlaylist", "PlaylistID", "ContentID")) {
    for (const r of db.all(`SELECT PlaylistID AS P, ContentID AS C FROM djmdSongPlaylist s WHERE ${sc.notDeleted("s", "djmdSongPlaylist")} ORDER BY PlaylistID, ${sc.col("djmdSongPlaylist", "TrackNo", "rowid")}`)) {
      const p = str(r.P);
      const list = playlistMembers.get(p);
      if (list) list.push(str(r.C));
      else playlistMembers.set(p, [str(r.C)]);
    }
  }
  const playlists = [];
  if (sc.hasColumns("djmdPlaylist", "ID")) {
    const pc = (n, fb = "NULL") => sc.col("djmdPlaylist", n, fb);
    for (const r of db.all(`SELECT ID, ${pc("Name")} AS Name, ${pc("Attribute", "0")} AS Attribute, ${pc("ParentID")} AS ParentID, ${pc("SmartList")} AS SmartList FROM djmdPlaylist p WHERE ${sc.notDeleted("p", "djmdPlaylist")} ORDER BY ${pc("Seq", "rowid")}`)) {
      const attr = num(r.Attribute);
      if (attr !== 0 && attr !== 1 && attr !== 4) continue;
      const id = str(r.ID);
      const parent = str(r.ParentID);
      if (attr === 4) {
        const def = parseSmartList(str(r.SmartList));
        if (def) playlistMembers.set(id, tracks.filter((t2) => !t2.isSample && matchesSmartList(def, t2._smart)).map((t2) => t2.id));
      }
      playlists.push({
        id,
        name: str(r.Name),
        kind: attr === 1 ? "folder" : attr === 4 ? "smart" : "playlist",
        parentId: parent && parent !== "root" ? parent : null,
        trackCount: (playlistMembers.get(id) ?? []).filter((x) => byId.has(x)).length
      });
    }
  }
  const folderIds = new Set(playlists.filter((p) => p.kind === "folder").map((p) => p.id));
  for (const p of playlists) if (p.parentId && !folderIds.has(p.parentId)) p.parentId = null;
  const histories = [];
  const historyMembers = /* @__PURE__ */ new Map();
  const historyLastAt = /* @__PURE__ */ new Map();
  const hasHistory = sc.hasColumns("djmdSongHistory", "HistoryID", "ContentID");
  if (hasHistory) {
    const created = sc.col("djmdSongHistory", "created_at");
    const order = sc.col("djmdSongHistory", "TrackNo", "rowid");
    for (const r of db.all(`SELECT HistoryID AS H, ContentID AS C, ${created} AS T FROM djmdSongHistory s WHERE ${sc.notDeleted("s", "djmdSongHistory")} ORDER BY HistoryID, ${order}`)) {
      const h = str(r.H);
      let list = historyMembers.get(h);
      if (!list) historyMembers.set(h, list = []);
      list.push(str(r.C));
      historyLastAt.set(h, parseRekordboxTime(r.T));
    }
  }
  if (sc.hasColumns("djmdHistory", "ID") && hasHistory) {
    const hc = (n, fb = "NULL") => sc.col("djmdHistory", n, fb);
    for (const r of db.all(`SELECT ID, ${hc("Name")} AS Name, ${hc("Attribute", "0")} AS Attribute, ${hc("DateCreated")} AS DateCreated FROM djmdHistory h WHERE ${sc.notDeleted("h", "djmdHistory")}`)) {
      if (num(r.Attribute) === 1) continue;
      const id = str(r.ID);
      const count = (historyMembers.get(id) ?? []).filter((x) => byId.has(x)).length;
      histories.push({ id, name: str(r.Name), date: dateOnly(r.DateCreated) ?? dateOnly(/(\d{4}-\d{2}-\d{2})/.exec(str(r.Name))?.[1]), trackCount: count });
    }
    histories.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  }
  const cues = /* @__PURE__ */ new Map();
  if (sc.hasColumns("djmdCue", "ContentID", "InMsec")) {
    const cc = sc.cols("djmdCue", ["InMsec", "OutMsec", "Kind", "Comment"]);
    for (const r of db.all(`SELECT ContentID AS __C, ${cc.join(",")} FROM djmdCue c WHERE ${sc.notDeleted("c", "djmdCue")} ORDER BY ContentID, InMsec`)) {
      const kind = num(r.Kind);
      const out = num(r.OutMsec);
      const cue = {
        kind: kind === 0 ? "memory" : "hot",
        slot: kind === 0 ? null : HOT_CUE_SLOTS[kind] ?? null,
        timeMs: num(r.InMsec),
        loopEndMs: out > 0 ? out : null,
        comment: str(r.Comment),
        color: null
      };
      const id = str(r.__C);
      const list = cues.get(id);
      if (list) list.push(cue);
      else cues.set(id, [cue]);
    }
  }
  const dbVersion = sc.hasColumns("djmdProperty", "DBVersion") ? str(db.get("SELECT DBVersion AS V FROM djmdProperty LIMIT 1")?.V) || null : null;
  return {
    snapshot: {
      format: SNAPSHOT_FORMAT,
      dbPath: base.dbPath,
      stamp: base.stamp,
      dbVersion,
      walPages: base.walPages,
      tracks,
      sigs,
      playlists,
      playlistMembers: [...playlistMembers],
      histories,
      historyMembers: [...historyMembers],
      historyLastAt: [...historyLastAt],
      cues: [...cues],
      hasHistory,
      builtAt: (/* @__PURE__ */ new Date()).toISOString(),
      buildMs: Math.round(performance.now() - t0)
    },
    stats: { rebuilt, reused, removed: Math.max(0, removed) }
  };
}
var CACHE_MAGIC = "RBC-SNAPSHOT";
function cacheFileFor(cacheDir, dbPath) {
  const id = createHash("sha1").update(dbPath).digest("hex").slice(0, 16);
  return join2(cacheDir, `library-${id}.v8`);
}
async function readSnapshotCache(cacheDir, dbPath, stamp) {
  const file = cacheFileFor(cacheDir, dbPath);
  if (!existsSync(file)) return null;
  try {
    const data = deserialize(await fsp.readFile(file));
    const s = data?.snapshot;
    if (data?.magic !== CACHE_MAGIC || s?.format !== SNAPSHOT_FORMAT || s.dbPath !== dbPath) return null;
    if (stamp && !sameStamp(stamp, s.stamp)) return null;
    return s;
  } catch {
    return null;
  }
}
async function writeSnapshotCache(cacheDir, snapshot) {
  try {
    await fsp.mkdir(cacheDir, { recursive: true, mode: 448 });
    const file = cacheFileFor(cacheDir, snapshot.dbPath);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, serialize({ magic: CACHE_MAGIC, snapshot }), { mode: 384 });
    await fsp.rename(tmp, file);
  } catch {
  }
}
var LibraryEngine = class {
  constructor(opts) {
    this.opts = opts;
  }
  opts;
  plainMain = null;
  prev = null;
  seeded = false;
  writing = Promise.resolve();
  /** Uses an already-loaded snapshot (e.g. from the disk cache) as the base for the next build. */
  seed(snapshot) {
    this.prev = snapshot;
    this.seeded = true;
  }
  /** The snapshot the next build will reuse tracks from. */
  get previous() {
    return this.prev;
  }
  /** Loads the cached snapshot (any age) as the base for the next build. */
  async prime() {
    const { dbPath, cacheDir } = this.opts;
    if (!this.prev && !this.seeded && cacheDir) {
      this.seeded = true;
      this.prev = await readSnapshotCache(cacheDir, dbPath);
    }
  }
  /** Builds a fresh snapshot. Returns the open database too when `keepDb` is set. */
  async build(keepDb = false) {
    const { dbPath, cacheDir } = this.opts;
    await this.prime();
    const stamp = await fileStamp(dbPath);
    if (isDeviceExport(dbPath)) return this.buildDevice(stamp);
    const walPath = dbPath + "-wal";
    const t0 = performance.now();
    const reuseMain = this.plainMain && this.plainMain.stamp === stamp.db;
    const [dbBytes, walBytes] = await Promise.all([
      reuseMain ? Promise.resolve(null) : fsp.readFile(dbPath),
      existsSync(walPath) ? fsp.readFile(walPath).catch(() => null) : Promise.resolve(null)
    ]);
    const dec = decryptDatabase(dbBytes ?? null, walBytes, void 0, {
      plainMain: reuseMain ? this.plainMain : void 0,
      keepPlainMain: true
    });
    if (dec.plainMain) this.plainMain = { stamp: stamp.db, ...dec.plainMain };
    const decryptMs = performance.now() - t0;
    const db = await MemoryDatabase.fromBytes(dec.bytes);
    try {
      const t1 = performance.now();
      const { snapshot, stats } = buildSnapshot(db, { dbPath, stamp, walPages: dec.walPages }, this.prev);
      this.prev = snapshot;
      const result = {
        snapshot,
        stats: { ...stats, walOnly: !!reuseMain, decryptMs: Math.round(decryptMs), indexMs: Math.round(performance.now() - t1) }
      };
      if (cacheDir) this.writing = this.writing.then(() => writeSnapshotCache(cacheDir, snapshot));
      if (keepDb) return { ...result, db };
      db.close();
      return result;
    } catch (e) {
      db.close();
      throw e;
    }
  }
  /** Builds the snapshot from a USB stick's export.pdb instead of a master.db. */
  async buildDevice(stamp) {
    const { dbPath, cacheDir } = this.opts;
    const t0 = performance.now();
    const snapshot = deviceSnapshot(await fsp.readFile(dbPath), { dbPath, stamp });
    const removed = this.prev?.tracks.length ?? 0;
    this.prev = snapshot;
    if (cacheDir) this.writing = this.writing.then(() => writeSnapshotCache(cacheDir, snapshot));
    return { snapshot, stats: { rebuilt: snapshot.tracks.length, reused: 0, removed, walOnly: false, decryptMs: 0, indexMs: Math.round(performance.now() - t0) } };
  }
  /** Opens the current library as a SQLite database (for raw SQL), reusing the decrypted main file. */
  async openDatabase() {
    const { dbPath } = this.opts;
    if (isDeviceExport(dbPath)) throw new Error("A USB stick's library isn't a SQL database. Use the search and playlist tools instead.");
    const stamp = await fileStamp(dbPath);
    const walPath = dbPath + "-wal";
    const reuseMain = this.plainMain && this.plainMain.stamp === stamp.db;
    const [dbBytes, walBytes] = await Promise.all([
      reuseMain ? Promise.resolve(null) : fsp.readFile(dbPath),
      existsSync(walPath) ? fsp.readFile(walPath).catch(() => null) : Promise.resolve(null)
    ]);
    const dec = decryptDatabase(dbBytes ?? null, walBytes, void 0, {
      plainMain: reuseMain ? this.plainMain : void 0,
      keepPlainMain: true
    });
    if (dec.plainMain) this.plainMain = { stamp: stamp.db, ...dec.plainMain };
    return MemoryDatabase.fromBytes(dec.bytes);
  }
  /** Resolves once any background cache write has finished. */
  idle() {
    return this.writing;
  }
  /** Drops the cached decrypted file (frees memory). */
  forget() {
    this.plainMain = null;
  }
};

// ../core/src/engine-worker.ts
var engine = new LibraryEngine(workerData);
var primed = engine.prime();
var last = null;
parentPort.on("message", async (msg) => {
  try {
    await primed;
    const base = last ?? engine.previous;
    const { snapshot, stats } = await engine.build();
    last = snapshot;
    const { tracks, sigs, ...rest } = snapshot;
    void sigs;
    let reply;
    if (base && msg.haveStamp && sameStamp(base.stamp, msg.haveStamp)) {
      const old = new Set(base.tracks);
      reply = { snapshot: rest, order: tracks.map((t2) => t2.id), changed: tracks.filter((t2) => !old.has(t2)), stats };
    } else {
      reply = { snapshot: { ...rest, tracks }, stats };
    }
    parentPort.postMessage({ id: msg.id, ok: true, reply });
  } catch (e) {
    parentPort.postMessage({ id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});
