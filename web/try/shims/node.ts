/** Small stand-ins for the other Node modules the core imports. */
import { Buffer } from 'buffer';
import { gunzipSync as gunzip, inflateSync as inflate } from 'fflate';

// node:os
export const homedir = (): string => '/demo';
export const platform = (): string => 'linux';
export const arch = (): string => 'x64';
export const release = (): string => '';
export const tmpdir = (): string => '/tmp';
export const userInfo = () => ({ username: 'demo', homedir: '/demo' });

// node:url
export const fileURLToPath = (u: string | URL): string => decodeURIComponent(new URL(u).pathname);
export const pathToFileURL = (p: string): URL => new URL(`file://${encodeURI(p)}`);

// node:zlib
export const gunzipSync = (b: Uint8Array): Buffer => Buffer.from(gunzip(b));
export const inflateSync = (b: Uint8Array): Buffer => Buffer.from(inflate(b));

// node:v8 (only used for the on-disk cache, which the demo leaves off)
export const serialize = (v: unknown): Buffer => Buffer.from(JSON.stringify(v));
export const deserialize = (b: Uint8Array): unknown => JSON.parse(Buffer.from(b).toString('utf8'));

// node:child_process: there are no other programs in a browser tab
export function execFile(_cmd: string, _args: string[], _opts: object, done: (err: Error | null, stdout: string) => void): void {
  queueMicrotask(() => done(new Error('Not available in the browser'), ''));
}

// node:worker_threads (the library engine falls back to running in-process)
export class Worker {
  constructor() {
    throw new Error('Not available in the browser');
  }
}
