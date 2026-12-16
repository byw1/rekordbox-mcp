import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { audioSnippet, findMp3Sync, mp3FrameLength, shrinkWaveform, SnippetUnavailableError } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'rbc-audio-'));

/** 320 kbps, 44.1 kHz MPEG-1 Layer III frames (silent payload), after an ID3 tag. */
function mp3(seconds: number): Buffer {
  const frameLen = Math.floor((144 * 320000) / 44100); // 1044
  const frames = Math.ceil((seconds * 44100) / 1152);
  const frame = Buffer.alloc(frameLen);
  frame.set([0xff, 0xfb, 0xe0, 0x64]);
  const id3 = Buffer.alloc(10 + 300);
  id3.write('ID3', 0, 'latin1');
  id3[3] = 4;
  id3[9] = 300 & 0x7f;
  id3[8] = 300 >> 7;
  return Buffer.concat([id3, ...Array.from({ length: frames }, () => frame)]);
}

function wav(seconds: number, rate = 44100, channels = 2): Buffer {
  const n = Math.round(seconds * rate);
  const data = Buffer.alloc(n * channels * 2);
  for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) data.writeInt16LE(Math.round(Math.sin((i / rate) * 440 * 2 * Math.PI) * 16000), (i * channels + c) * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * channels * 2, 28);
  h.writeUInt16LE(channels * 2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

function aiff24(seconds: number): Buffer {
  const rate = 48000;
  const n = Math.round(seconds * rate);
  const data = Buffer.alloc(n * 2 * 3);
  for (let i = 0; i < n * 2; i++) data.writeIntBE(i % 2 ? 1000000 : -1000000, i * 3, 3);
  const comm = Buffer.alloc(26);
  comm.write('COMM', 0, 'latin1');
  comm.writeUInt32BE(18, 4);
  comm.writeUInt16BE(2, 8);
  comm.writeUInt32BE(n, 10);
  comm.writeUInt16BE(24, 14);
  // 48000 as 80-bit extended: exponent 16383+15, mantissa 48000/2^15
  comm.writeUInt16BE(16383 + 15, 16);
  comm.writeUInt32BE(Math.round((48000 / 2 ** 15) * 2 ** 31), 18);
  const ssnd = Buffer.alloc(16);
  ssnd.write('SSND', 0, 'latin1');
  ssnd.writeUInt32BE(8 + data.length, 4);
  const form = Buffer.alloc(12);
  form.write('FORM', 0, 'latin1');
  form.writeUInt32BE(4 + comm.length + ssnd.length + data.length, 4);
  form.write('AIFF', 8, 'latin1');
  return Buffer.concat([form, comm, ssnd, data]);
}

describe('audio previews', () => {
  it('cuts an MP3 on frame boundaries', async () => {
    const f = join(dir, 'a.mp3');
    writeFileSync(f, mp3(60));
    expect(mp3FrameLength(Buffer.from([0xff, 0xfb, 0xe0, 0x64]), 0)).toBe(1044);
    const s = await audioSnippet(f, { startSec: 20, seconds: 10, durationSec: 60, bitrateKbps: 320 });
    expect(s.mime).toBe('audio/mpeg');
    expect(s.data[0]).toBe(0xff);
    expect(s.data.length % 1044).toBe(0);
    expect(s.data.length).toBeGreaterThan(390_000);
    expect(s.data.length).toBeLessThan(420_000);
    expect(findMp3Sync(Buffer.concat([Buffer.alloc(7, 0xff), mp3(1).subarray(310)]))).toBe(7);
  });

  it('re-packs WAV and 24-bit AIFF as small mono WAV', async () => {
    const w = join(dir, 'a.wav');
    writeFileSync(w, wav(12));
    const s = await audioSnippet(w, { startSec: 2, seconds: 5 });
    expect(s.mime).toBe('audio/wav');
    expect(s.data.toString('latin1', 0, 4)).toBe('RIFF');
    expect(s.data.readUInt16LE(22)).toBe(1);
    expect(s.data.readUInt32LE(24)).toBe(22050);
    expect(s.data.length).toBe(44 + 5 * 22050 * 2);
    const a = join(dir, 'a.aiff');
    writeFileSync(a, aiff24(6));
    const t = await audioSnippet(a, { startSec: 1, seconds: 3 });
    expect(t.data.readUInt32LE(24)).toBe(24000);
    expect(t.seconds).toBeCloseTo(3, 1);
  });

  it('explains what it cannot preview', async () => {
    await expect(audioSnippet(join(dir, 'x.flac'), { startSec: 0 })).rejects.toThrow(SnippetUnavailableError);
    await expect(audioSnippet(join(dir, 'missing.mp3'), { startSec: 0 })).rejects.toThrow(/missing/);
  });

  it('shrinks waveforms keeping peaks', () => {
    expect(shrinkWaveform([0, 0.5, 0.1, 1, 0.2, 0.3], 3)).toEqual([0.5, 1, 0.3]);
    expect(shrinkWaveform([0.123], 10)).toEqual([0.12]);
  });
});
