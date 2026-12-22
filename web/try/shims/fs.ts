/**
 * A small in-memory file system with the parts of node:fs the core uses, so
 * the demo library, its backups and its undo history live in this tab only.
 */
import { Buffer } from 'buffer';
import { dirname, normalize } from 'path-browserify';

interface FileNode {
  data: Buffer;
  mtimeMs: number;
  ino: number;
}

const files = new Map<string, FileNode>();
const dirs = new Set<string>(['/']);
let nextIno = 1;

type Data = string | Uint8Array;
type Encoding = BufferEncoding | { encoding?: BufferEncoding | null } | null | undefined;

function key(path: unknown): string {
  const p = normalize(String(path));
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
}

function fail(code: string, call: string, path: string): Error {
  const words: Record<string, string> = { ENOENT: 'no such file or directory', EEXIST: 'file already exists', ENOTDIR: 'not a directory', EISDIR: 'illegal operation on a directory', ENOTEMPTY: 'directory not empty' };
  return Object.assign(new Error(`${code}: ${words[code] ?? 'failed'}, ${call} '${path}'`), { code, syscall: call, path });
}

const inside = (dir: string): string => (dir === '/' ? '/' : `${dir}/`);
const toBuffer = (d: Data): Buffer => (typeof d === 'string' ? Buffer.from(d, 'utf8') : Buffer.from(d));

export function existsSync(path: unknown): boolean {
  const p = key(path);
  return files.has(p) || dirs.has(p);
}

export function readFileSync(path: unknown, enc?: Encoding): Buffer | string {
  const p = key(path);
  const f = files.get(p);
  if (!f) throw fail(dirs.has(p) ? 'EISDIR' : 'ENOENT', 'open', p);
  const encoding = typeof enc === 'string' ? enc : enc?.encoding;
  return encoding ? f.data.toString(encoding) : Buffer.from(f.data);
}

function put(p: string, data: Buffer): void {
  if (dirs.has(p)) throw fail('EISDIR', 'open', p);
  if (!dirs.has(dirname(p))) throw fail('ENOENT', 'open', p);
  files.set(p, { data, mtimeMs: Date.now(), ino: files.get(p)?.ino ?? nextIno++ });
}

export function writeFileSync(path: unknown, data: Data): void {
  put(key(path), toBuffer(data));
}

export function mkdirSync(path: unknown, opts?: { recursive?: boolean }): void {
  const p = key(path);
  if (files.has(p) || (dirs.has(p) && !opts?.recursive)) throw fail('EEXIST', 'mkdir', p);
  const parent = dirname(p);
  if (!dirs.has(parent)) {
    if (!opts?.recursive) throw fail('ENOENT', 'mkdir', p);
    mkdirSync(parent, opts);
  }
  dirs.add(p);
}

class Dirent {
  constructor(
    readonly name: string,
    private readonly dir: boolean,
    readonly parentPath: string,
  ) {}
  isDirectory(): boolean {
    return this.dir;
  }
  isFile(): boolean {
    return !this.dir;
  }
  isSymbolicLink(): boolean {
    return false;
  }
}

export function readdirSync(path: unknown, opts?: { withFileTypes?: boolean }): Array<string | Dirent> {
  const p = key(path);
  if (!dirs.has(p)) throw fail(files.has(p) ? 'ENOTDIR' : 'ENOENT', 'scandir', p);
  const base = inside(p);
  const names = new Map<string, boolean>();
  for (const f of files.keys()) if (f.startsWith(base) && !f.slice(base.length).includes('/')) names.set(f.slice(base.length), false);
  for (const d of dirs) if (d !== p && d.startsWith(base) && !d.slice(base.length).includes('/')) names.set(d.slice(base.length), true);
  const sorted = [...names].sort(([a], [b]) => (a < b ? -1 : 1));
  return sorted.map(([name, dir]) => (opts?.withFileTypes ? new Dirent(name, dir, p) : name));
}

export function statSync(path: unknown) {
  const p = key(path);
  const f = files.get(p);
  if (!f && !dirs.has(p)) throw fail('ENOENT', 'stat', p);
  const mtimeMs = f?.mtimeMs ?? 0;
  return { size: f?.data.length ?? 0, mtimeMs, mtime: new Date(mtimeMs), ino: f?.ino ?? 0, isFile: () => !!f, isDirectory: () => !f };
}

export function rmSync(path: unknown, opts?: { recursive?: boolean; force?: boolean }): void {
  const p = key(path);
  if (files.delete(p)) return;
  if (!dirs.has(p)) {
    if (opts?.force) return;
    throw fail('ENOENT', 'rm', p);
  }
  if (!opts?.recursive) throw fail('EISDIR', 'rm', p);
  const base = inside(p);
  for (const f of [...files.keys()]) if (f.startsWith(base)) files.delete(f);
  for (const d of [...dirs]) if (d === p || d.startsWith(base)) dirs.delete(d);
}

export function renameSync(from: unknown, to: unknown): void {
  const a = key(from);
  const b = key(to);
  if (!dirs.has(dirname(b))) throw fail('ENOENT', 'rename', b);
  const f = files.get(a);
  if (f) {
    if (dirs.has(b)) throw fail('EISDIR', 'rename', b);
    files.delete(a);
    files.set(b, f);
    return;
  }
  if (!dirs.has(a)) throw fail('ENOENT', 'rename', a);
  if (dirs.has(b) && readdirSync(b).length) throw fail('ENOTEMPTY', 'rename', b);
  const base = inside(a);
  for (const [p, node] of [...files]) {
    if (!p.startsWith(base)) continue;
    files.delete(p);
    files.set(`${b}/${p.slice(base.length)}`, node);
  }
  for (const d of [...dirs]) {
    if (d !== a && !d.startsWith(base)) continue;
    dirs.delete(d);
    dirs.add(d === a ? b : `${b}/${d.slice(base.length)}`);
  }
}

/** The bits of a FileHandle the core uses. */
function handle(path: unknown, flags: string) {
  const p = key(path);
  if (/^[wa]/.test(flags)) {
    if (flags.startsWith('w') || !files.has(p)) put(p, Buffer.alloc(0));
  } else if (!existsSync(p)) throw fail('ENOENT', 'open', p);
  return {
    writeFile: async (data: Data) => put(p, toBuffer(data)),
    readFile: async (enc?: Encoding) => readFileSync(p, enc),
    read: async (buf: Uint8Array, offset = 0, length = buf.length - offset, position = 0) => {
      const part = files.get(p)!.data.subarray(position, position + length);
      buf.set(part, offset);
      return { bytesRead: part.length, buffer: buf };
    },
    stat: async () => statSync(p),
    sync: async () => undefined,
    close: async () => undefined,
  };
}

export const promises = {
  access: async (path: unknown) => {
    if (!existsSync(path)) throw fail('ENOENT', 'access', key(path));
  },
  copyFile: async (from: unknown, to: unknown) => put(key(to), readFileSync(from) as Buffer),
  mkdir: async (path: unknown, opts?: { recursive?: boolean }) => mkdirSync(path, opts),
  open: async (path: unknown, flags = 'r') => handle(path, flags),
  readFile: async (path: unknown, enc?: Encoding) => readFileSync(path, enc),
  readdir: async (path: unknown, opts?: { withFileTypes?: boolean }) => readdirSync(path, opts),
  rename: async (from: unknown, to: unknown) => renameSync(from, to),
  rm: async (path: unknown, opts?: { recursive?: boolean; force?: boolean }) => rmSync(path, opts),
  stat: async (path: unknown) => statSync(path),
  statfs: async () => ({ bsize: 4096, bavail: 2 ** 20, bfree: 2 ** 20, blocks: 2 ** 21 }),
  unlink: async (path: unknown) => rmSync(path),
  writeFile: async (path: unknown, data: Data) => writeFileSync(path, data),
};

export const { access, copyFile, mkdir, open, readFile, readdir, rename, rm, stat, statfs, unlink, writeFile } = promises;
export default { existsSync, mkdirSync, promises, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync };
