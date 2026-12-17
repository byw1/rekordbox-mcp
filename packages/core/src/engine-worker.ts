/**
 * Worker-thread entry for the library engine (see engine-client.ts).
 * Keeps the decrypted database and the last snapshot between refreshes, and
 * replies with only the tracks that changed when the main thread already has
 * the previous ones.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { LibraryEngine, sameStamp, type EngineOptions, type FileStamp, type LibrarySnapshot } from './engine.js';
import type { WorkerReply } from './engine-client.js';

const engine = new LibraryEngine(workerData as EngineOptions);
const primed = engine.prime();
let last: LibrarySnapshot | null = null;

parentPort!.on('message', async (msg: { id: number; type: 'build'; haveStamp: FileStamp | null }) => {
  try {
    await primed;
    const base = last ?? engine.previous;
    const { snapshot, stats } = await engine.build();
    last = snapshot;
    const { tracks, sigs, ...rest } = snapshot;
    void sigs;
    let reply: WorkerReply;
    if (base && msg.haveStamp && sameStamp(base.stamp, msg.haveStamp)) {
      const old = new Set(base.tracks);
      reply = { snapshot: rest, order: tracks.map((t) => t.id), changed: tracks.filter((t) => !old.has(t)), stats };
    } else {
      reply = { snapshot: { ...rest, tracks }, stats };
    }
    parentPort!.postMessage({ id: msg.id, ok: true, reply });
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});
