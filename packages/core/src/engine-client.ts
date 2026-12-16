/**
 * Runs the library engine in a worker thread when possible, so decrypting and
 * indexing a big library never blocks the MCP server or the Stream Deck
 * plugin. Falls back to running in-process (tests, runtimes without workers,
 * or if the worker file is missing or crashes).
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { LibraryEngine, type BuildStats, type EngineOptions, type FileStamp, type LibrarySnapshot } from './engine.js';
import type { MemoryDatabase } from './sqlite.js';
import type { Track } from './library.js';

/** Snapshot minus its track list, plus the tracks that changed since the base the main thread has. */
export interface WorkerReply {
  snapshot: Omit<LibrarySnapshot, 'tracks' | 'sigs'> & { tracks?: Track[] };
  /** Present for a delta reply: every track id, in order. */
  order?: string[];
  /** Present for a delta reply: the tracks that were rebuilt. */
  changed?: Track[];
  stats: BuildStats;
}

/** Finds the compiled worker next to this module (dist) or next to a bundle. */
function workerFile(): string | null {
  for (const name of ['./engine-worker.js', './engine-worker.mjs']) {
    try {
      const p = fileURLToPath(new URL(name, import.meta.url));
      if (existsSync(p)) return p;
    } catch {
      // not a file: URL (e.g. bundled in an unusual way)
    }
  }
  return null;
}

export class EngineClient {
  readonly cacheDir: string | null;
  private local: LibraryEngine | null = null;
  private worker: Worker | null = null;
  private workerFailed: boolean;
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: WorkerReply) => void; reject: (e: Error) => void }>();
  private seedSnapshot: LibrarySnapshot | null = null;

  constructor(
    private readonly engineOpts: EngineOptions,
    opts: { worker?: boolean; workerPath?: string | null } = {},
  ) {
    this.cacheDir = engineOpts.cacheDir ?? null;
    this.workerPath = opts.workerPath ?? (opts.worker ? workerFile() : null);
    this.workerFailed = !this.workerPath || process.env.RBC_WORKER === 'off';
  }

  private readonly workerPath: string | null;

  private localEngine(): LibraryEngine {
    if (!this.local) {
      this.local = new LibraryEngine(this.engineOpts);
      if (this.seedSnapshot) this.local.seed(this.seedSnapshot);
    }
    return this.local;
  }

  /** The snapshot the caller already has (e.g. from the cache): the next build reuses it. */
  seed(snapshot: LibrarySnapshot): void {
    this.seedSnapshot = snapshot;
    this.local?.seed(snapshot);
    // A worker seeds itself from the same cache file, so nothing to send.
  }

  /**
   * Builds a fresh snapshot. `have` and `haveStamp` describe the tracks the
   * caller already holds, so a worker only needs to send what changed.
   */
  async build(have: ReadonlyMap<string, Track>, haveStamp: FileStamp | null): Promise<{ snapshot: LibrarySnapshot; stats: BuildStats; inWorker: boolean; db?: MemoryDatabase }> {
    if (!this.workerFailed) {
      try {
        const reply = await this.call({ type: 'build', haveStamp });
        let tracks = reply.snapshot.tracks;
        if (!tracks) {
          const changed = new Map((reply.changed ?? []).map((t) => [t.id, t]));
          tracks = [];
          for (const id of reply.order ?? []) {
            const t = changed.get(id) ?? have.get(id);
            if (!t) throw new Error(`worker delta is missing track ${id}`);
            tracks.push(t);
          }
        }
        return { snapshot: { ...reply.snapshot, tracks, sigs: [] }, stats: reply.stats, inWorker: true };
      } catch (e) {
        if (!(e instanceof WorkerCrash)) throw e;
        this.workerFailed = true;
        // fall through to in-process
      }
    }
    // In-process: keep the database open, it is already in memory.
    const { snapshot, stats, db } = await this.localEngine().build(true);
    return { snapshot, stats, inWorker: false, db };
  }

  /** Opens the raw database on this thread (for read-only SQL). */
  openDatabase(_dbPath: string): Promise<MemoryDatabase> {
    return this.localEngine().openDatabase();
  }

  /** Resolves once in-process background work (cache writes) has finished. */
  idle(): Promise<void> {
    return this.local?.idle() ?? Promise.resolve();
  }

  close(): void {
    for (const p of this.pending.values()) p.reject(new Error('Library closed.'));
    this.pending.clear();
    void this.worker?.terminate();
    this.worker = null;
    this.local?.forget();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(this.workerPath!, { workerData: this.engineOpts, stdout: true, stderr: true });
    // Never let worker output reach stdout: for the MCP server that's the protocol channel.
    w.stdout.resume();
    w.stderr.resume();
    w.unref();
    w.on('message', (m: { id: number; ok: boolean; reply?: WorkerReply; error?: string }) => {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (!this.pending.size) w.unref();
      if (m.ok) p.resolve(m.reply!);
      else p.reject(new Error(m.error ?? 'Library worker failed.'));
    });
    const crash = (err: unknown) => {
      for (const p of this.pending.values()) p.reject(new WorkerCrash(String((err as Error)?.message ?? err)));
      this.pending.clear();
      this.worker = null;
    };
    w.on('error', crash);
    w.on('exit', (code) => {
      if (this.worker === w) crash(new Error(`worker exited (${code})`));
    });
    this.worker = w;
    return w;
  }

  private call(msg: { type: 'build'; haveStamp: FileStamp | null }): Promise<WorkerReply> {
    let w: Worker;
    try {
      w = this.ensureWorker();
    } catch (e) {
      return Promise.reject(new WorkerCrash(String(e)));
    }
    const id = this.nextId++;
    return new Promise<WorkerReply>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.ref(); // keep the process alive while we wait
      w.postMessage({ id, ...msg });
    });
  }
}

class WorkerCrash extends Error {}
