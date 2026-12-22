/** Node globals the core uses, for the browser build (injected by esbuild). */
export { Buffer } from 'buffer';

export const process = {
  env: {} as Record<string, string | undefined>,
  platform: 'linux',
  arch: 'x64',
  pid: 1,
  version: '',
  versions: {} as Record<string, string>,
  argv: [] as string[],
  execPath: '',
  cwd: () => '/',
  uptime: () => performance.now() / 1000,
  memoryUsage: () => ({ rss: 0, heapUsed: 0, heapTotal: 0, external: 0, arrayBuffers: 0 }),
  hrtime: Object.assign(() => [0, 0], { bigint: () => BigInt(Math.round(performance.now() * 1e6)) }),
  nextTick: (fn: (...a: unknown[]) => void, ...a: unknown[]) => queueMicrotask(() => fn(...a)),
  on: () => undefined,
  stderr: { write: () => true },
};
