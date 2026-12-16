/**
 * Short audio previews for the in-chat panel: cuts a few seconds out of a
 * track without decoding it (MP3) or re-packs a small mono WAV (WAV/AIFF PCM),
 * reading only the bytes it needs.
 */
import { open } from 'node:fs/promises';

export interface AudioSnippet {
  mime: 'audio/mpeg' | 'audio/wav';
  data: Buffer;
  startSec: number;
  seconds: number;
}

export class SnippetUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnippetUnavailableError';
  }
}

const MAX_SECONDS = 30;

async function readRange(path: string, start: number, length: number): Promise<Buffer> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(Math.max(0, length));
    const { bytesRead } = await fh.read(buf, 0, buf.length, Math.max(0, start));
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

async function fileSize(path: string): Promise<number> {
  const fh = await open(path, 'r');
  try {
    return (await fh.stat()).size;
  } finally {
    await fh.close();
  }
}

// ------------------------------------------------------------------ MP3

const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
const MP3_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** Length of the MPEG audio frame starting at `i`, or 0 if there is no valid Layer III header there. */
export function mp3FrameLength(buf: Buffer, i: number): number {
  if (i + 4 > buf.length || buf[i] !== 0xff || (buf[i + 1]! & 0xe0) !== 0xe0) return 0;
  const version = (buf[i + 1]! >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = (buf[i + 1]! >> 1) & 3; // 1 = Layer III
  if (version === 1 || layer !== 1) return 0;
  const bIdx = buf[i + 2]! >> 4;
  const sIdx = (buf[i + 2]! >> 2) & 3;
  if (bIdx === 0 || bIdx === 15 || sIdx === 3) return 0;
  const kbps = (version === 3 ? MP3_BITRATES_V1_L3 : MP3_BITRATES_V2_L3)[bIdx]!;
  const rate = MP3_RATES[version]![sIdx]!;
  const pad = (buf[i + 2]! >> 1) & 1;
  return Math.floor(((version === 3 ? 144 : 72) * kbps * 1000) / rate) + pad;
}

/** Finds the first offset at or after `from` where at least 3 valid frames follow each other. */
export function findMp3Sync(buf: Buffer, from = 0): number {
  for (let i = Math.max(0, from); i + 4 < buf.length; i++) {
    let at = i;
    let ok = 0;
    while (ok < 3) {
      const len = mp3FrameLength(buf, at);
      if (!len) break;
      at += len;
      ok++;
      if (at + 4 > buf.length) break;
    }
    if (ok >= 3 || (ok >= 1 && at + 4 > buf.length)) return i;
  }
  return -1;
}

async function mp3Snippet(path: string, startSec: number, seconds: number, durationSec: number, kbpsHint: number): Promise<AudioSnippet> {
  const size = await fileSize(path);
  const head = await readRange(path, 0, 10);
  let audioStart = 0;
  if (head.length >= 10 && head.toString('latin1', 0, 3) === 'ID3') {
    audioStart = 10 + ((head[6]! & 0x7f) << 21) + ((head[7]! & 0x7f) << 14) + ((head[8]! & 0x7f) << 7) + (head[9]! & 0x7f);
  }
  const bytesPerSec = kbpsHint > 0 ? (kbpsHint * 1000) / 8 : durationSec > 0 ? (size - audioStart) / durationSec : 40_000;
  const from = audioStart + Math.floor(startSec * bytesPerSec);
  const want = Math.ceil(seconds * bytesPerSec) + 8192;
  const buf = await readRange(path, from, want);
  const sync = findMp3Sync(buf);
  if (sync < 0) throw new SnippetUnavailableError('Could not find MP3 audio frames at that point in the file.');
  // End on a frame boundary.
  let end = sync;
  for (;;) {
    const len = mp3FrameLength(buf, end);
    if (!len || end + len > buf.length || end - sync >= seconds * bytesPerSec) break;
    end += len;
  }
  return { mime: 'audio/mpeg', data: buf.subarray(sync, end), startSec, seconds };
}

// ------------------------------------------------------------------ PCM (WAV / AIFF)

interface PcmInfo {
  channels: number;
  rate: number;
  bits: number;
  dataStart: number;
  dataLength: number;
  bigEndian: boolean;
  float: boolean;
}

function readExtended(buf: Buffer, at: number): number {
  // 80-bit IEEE 754 extended (AIFF sample rate)
  const exp = ((buf[at]! & 0x7f) << 8) | buf[at + 1]!;
  const hi = buf.readUInt32BE(at + 2);
  const lo = buf.readUInt32BE(at + 6);
  if (!exp && !hi && !lo) return 0;
  return (hi * 2 ** -31 + lo * 2 ** -63) * 2 ** (exp - 16383);
}

async function pcmInfo(path: string): Promise<PcmInfo> {
  const head = await readRange(path, 0, 65536);
  const id = head.toString('latin1', 0, 4);
  if (id === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE') {
    let i = 12;
    let fmt: Omit<PcmInfo, 'dataStart' | 'dataLength'> | null = null;
    while (i + 8 <= head.length) {
      const cid = head.toString('latin1', i, i + 4);
      const len = head.readUInt32LE(i + 4);
      if (cid === 'fmt ') {
        const tag = head.readUInt16LE(i + 8);
        const sub = tag === 0xfffe && len >= 40 ? head.readUInt16LE(i + 32) : tag;
        fmt = { channels: head.readUInt16LE(i + 10), rate: head.readUInt32LE(i + 12), bits: head.readUInt16LE(i + 22), bigEndian: false, float: sub === 3 };
        if (sub !== 1 && sub !== 3) throw new SnippetUnavailableError('This WAV file uses a compressed format I cannot preview.');
      } else if (cid === 'data') {
        if (!fmt) break;
        return { ...fmt, dataStart: i + 8, dataLength: len };
      }
      i += 8 + len + (len & 1);
    }
    throw new SnippetUnavailableError('Could not read this WAV file.');
  }
  if (id === 'FORM' && /AIF[FC]/.test(head.toString('latin1', 8, 12))) {
    let i = 12;
    let comm: Omit<PcmInfo, 'dataStart' | 'dataLength'> | null = null;
    while (i + 8 <= head.length) {
      const cid = head.toString('latin1', i, i + 4);
      const len = head.readUInt32BE(i + 4);
      if (cid === 'COMM') {
        const aifc = head.toString('latin1', 8, 12) === 'AIFC';
        const comp = aifc && len >= 22 ? head.toString('latin1', i + 26, i + 30) : 'NONE';
        if (comp !== 'NONE' && comp !== 'sowt' && comp !== 'twos') throw new SnippetUnavailableError('This AIFF file is compressed; I cannot preview it.');
        comm = { channels: head.readUInt16BE(i + 8), bits: head.readUInt16BE(i + 14), rate: readExtended(head, i + 16), bigEndian: comp !== 'sowt', float: false };
      } else if (cid === 'SSND') {
        if (!comm) break;
        const offset = head.readUInt32BE(i + 8);
        return { ...comm, dataStart: i + 16 + offset, dataLength: len - 8 - offset };
      }
      i += 8 + len + (len & 1);
    }
    throw new SnippetUnavailableError('Could not read this AIFF file.');
  }
  throw new SnippetUnavailableError('Not a WAV or AIFF file.');
}

function wavHeader(rate: number, channels: number, dataLen: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + dataLen, 4);
  h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(dataLen, 40);
  return h;
}

/** Cuts PCM audio and re-packs it as small 16-bit mono WAV at about 22 kHz. */
async function pcmSnippet(path: string, startSec: number, seconds: number): Promise<AudioSnippet> {
  const info = await pcmInfo(path);
  const bps = info.bits / 8;
  if (![1, 2, 3, 4].includes(bps) || !info.channels || !info.rate) throw new SnippetUnavailableError(`Unsupported audio format (${info.bits}-bit).`);
  const frame = bps * info.channels;
  const startFrame = Math.floor(startSec * info.rate);
  const frames = Math.min(Math.floor(seconds * info.rate), Math.floor(info.dataLength / frame) - startFrame);
  if (frames <= 0) throw new SnippetUnavailableError('That point is past the end of the track.');
  const raw = await readRange(path, info.dataStart + startFrame * frame, frames * frame);
  const step = Math.max(1, Math.round(info.rate / 22050));
  const outRate = Math.round(info.rate / step);
  const outFrames = Math.floor(raw.length / frame / step);
  const out = Buffer.alloc(outFrames * 2);
  const sample = (at: number): number => {
    if (info.float) return bps === 4 ? (info.bigEndian ? raw.readFloatBE(at) : raw.readFloatLE(at)) : 0;
    switch (bps) {
      case 1: return (raw[at]! - 128) / 128;
      case 2: return (info.bigEndian ? raw.readInt16BE(at) : raw.readInt16LE(at)) / 32768;
      case 3: return (info.bigEndian ? raw.readIntBE(at, 3) : raw.readIntLE(at, 3)) / 8388608;
      default: return (info.bigEndian ? raw.readInt32BE(at) : raw.readInt32LE(at)) / 2147483648;
    }
  };
  for (let f = 0; f < outFrames; f++) {
    let acc = 0;
    for (let s = 0; s < step; s++) {
      const base = (f * step + s) * frame;
      for (let c = 0; c < info.channels; c++) acc += sample(base + c * bps);
    }
    const v = Math.max(-1, Math.min(1, acc / (step * info.channels)));
    out.writeInt16LE(Math.round(v * 32767), f * 2);
  }
  return { mime: 'audio/wav', data: Buffer.concat([wavHeader(outRate, 1, out.length), out]), startSec, seconds: outFrames / outRate };
}

/**
 * A short preview of a track starting at `startSec`. MP3, WAV and AIFF are
 * supported; other formats throw SnippetUnavailableError with a friendly message.
 */
export async function audioSnippet(path: string, opts: { startSec: number; seconds?: number; durationSec?: number; bitrateKbps?: number }): Promise<AudioSnippet> {
  const seconds = Math.min(MAX_SECONDS, Math.max(2, opts.seconds ?? 15));
  const start = Math.max(0, opts.durationSec ? Math.min(opts.startSec, Math.max(0, opts.durationSec - seconds)) : opts.startSec);
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';
  try {
    if (ext === 'mp3') return await mp3Snippet(path, start, seconds, opts.durationSec ?? 0, opts.bitrateKbps ?? 0);
    if (ext === 'wav' || ext === 'aif' || ext === 'aiff') return await pcmSnippet(path, start, seconds);
  } catch (e) {
    if (e instanceof SnippetUnavailableError) throw e;
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new SnippetUnavailableError('The audio file is missing (moved or on an unplugged drive).');
    throw e;
  }
  throw new SnippetUnavailableError(`Previews work for MP3, WAV and AIFF files; this one is ${ext ? ext.toUpperCase() : 'an unknown format'}.`);
}

/** Downsamples a waveform to `n` columns, keeping peaks. */
export function shrinkWaveform(wave: number[], n: number): number[] {
  if (wave.length <= n) return wave.map((v) => Math.round(v * 100) / 100);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * wave.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * wave.length) / n));
    let m = 0;
    for (let j = a; j < b; j++) m = Math.max(m, wave[j]!);
    out.push(Math.round(m * 100) / 100);
  }
  return out;
}
