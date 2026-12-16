import { cpSync, mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRekordboxTime } from '@rekordbox-companion/core';
import { describe, expect, it } from 'vitest';
import { askUrl, ASK_PRESETS, fillPrompt } from '../src/ask.js';
import { Companion } from '../src/companion.js';
import { countdown, cueSettings, DEFAULT_CUES, NowPlaying, trackClock } from '../src/live.js';
import { camelotNumber, DEFAULT_MIDI_MAP, eventToMidi, MidiBridge, RecordingMidiOutput } from '../src/midi.js';
import { renderKey, renderTimeline } from '../src/render.js';

const FIXTURE = join(import.meta.dirname, '..', '..', 'core', 'test', 'fixtures', 'small');
const quiet = { info() {}, warn() {}, error() {} };

describe('track clock', () => {
  const t0 = 1_000_000;
  it('moves through phases as the track runs out', () => {
    expect(trackClock(null, 300, t0).phase).toBe('unknown');
    expect(trackClock(t0, 300, t0 + 10_000)).toMatchObject({ phase: 'playing', remainingSec: 290 });
    expect(trackClock(t0, 300, t0 + 250_000).phase).toBe('soon');
    expect(trackClock(t0, 300, t0 + 285_000).phase).toBe('due');
    expect(trackClock(t0, 300, t0 + 330_000).phase).toBe('due'); // outro riding
    expect(trackClock(t0, 300, t0 + 400_000).phase).toBe('over');
  });

  it('formats countdowns', () => {
    expect(countdown(84)).toBe('-1:24');
    expect(countdown(0)).toBe('-0:00');
    expect(countdown(-12)).toBe('+0:12');
  });

  it('clamps cue settings', () => {
    expect(cueSettings({})).toEqual(DEFAULT_CUES);
    expect(cueSettings({ warnSec: 30, dueSec: 90 })).toMatchObject({ warnSec: 30, dueSec: 30 });
    expect(cueSettings({ historyLagSec: '45', flash: false })).toMatchObject({ historyLagSec: 45, flash: false });
    expect(cueSettings({ warnSec: 'abc' }).warnSec).toBe(60);
  });

  it('anchors to the history time, minus Rekordbox’s logging delay', () => {
    const np = new NowPlaying();
    expect(np.update('a', 100_000, 105_000)).toBe(true);
    expect(np.startedAt(30)).toBe(70_000);
    np.syncNow(200_000);
    expect(np.startedAt(30)).toBe(200_000);
    expect(np.update('a', 100_000, 210_000)).toBe(false);
    expect(np.startedAt(30)).toBe(200_000); // manual sync sticks for this track
    np.update('b', null, 300_000);
    expect(np.startedAt(30)).toBe(270_000); // falls back to when we saw it
    np.update('c', null, 400_000, true);
    expect(np.startedAt(30)).toBeNull(); // at start-up we did not see it arrive
  });

  it('parses Rekordbox timestamps as UTC', () => {
    expect(parseRekordboxTime('2026-12-16 21:04:05.123 +00:00')).toBe(Date.UTC(2026, 11, 16, 21, 4, 5, 123));
    expect(parseRekordboxTime('2026-12-16 21:04:05')).toBe(Date.UTC(2026, 11, 16, 21, 4, 5));
    expect(parseRekordboxTime('2026-12-16T21:04:05+0100')).toBe(Date.UTC(2026, 11, 16, 20, 4, 5));
    expect(parseRekordboxTime('nope')).toBeNull();
    expect(parseRekordboxTime(null)).toBeNull();
  });
});

describe('ask claude', () => {
  const last = { title: 'Strobe', artist: 'deadmau5', bpm: 128, key: 'Fm', camelot: '4A' };
  it('fills prompts', () => {
    expect(fillPrompt('After {track} at {bpm} in {key}, then {next}?', { last, next: { title: 'X', artist: 'Y' } })).toBe('After "Strobe" by deadmau5 at 128 in 4A, then "X" by Y?');
    expect(fillPrompt('{track} / {set} / {unknown}', {})).toBe('my last track / my set / {unknown}');
    for (const p of ASK_PRESETS) expect(fillPrompt(p.prompt, { last })).not.toMatch(/\{(track|bpm|key)\}/);
  });
  it('builds the Claude link', () => {
    expect(askUrl('hi & bye')).toBe('claude://claude.ai/new?q=hi%20%26%20bye');
    expect(askUrl('x', 'web')).toBe('https://claude.ai/new?q=x');
    expect(askUrl('a'.repeat(9000)).length).toBeLessThan(4100);
  });
});

describe('midi groundwork', () => {
  it('maps events to MIDI bytes on channel 16', () => {
    expect(eventToMidi({ type: 'phase', phase: 'due' })).toEqual([[0xbf, 20, 127]]);
    expect(eventToMidi({ type: 'set-position', position: 5, total: 10 })).toEqual([[0xbf, 21, 64]]);
    const m = eventToMidi({ type: 'track-started', trackId: '1', bpm: 124, camelot: '8B' });
    expect(m).toEqual([[0xbf, 22, 64], [0xbf, 23, 20], [0x9f, 60, 127], [0x8f, 60, 0]]);
    expect(eventToMidi({ type: 'phase', phase: 'soon' }, { ...DEFAULT_MIDI_MAP, channel: 1 })).toEqual([[0xb0, 20, 64]]);
    expect(camelotNumber('12A')).toBe(12);
    expect(camelotNumber(null)).toBe(0);
  });
  it('skips repeated values', () => {
    const out = new RecordingMidiOutput();
    const b = new MidiBridge(out);
    b.handle({ type: 'phase', phase: 'soon' });
    b.handle({ type: 'phase', phase: 'soon' });
    b.handle({ type: 'phase', phase: 'due' });
    expect(out.messages).toEqual([[0xbf, 20, 64], [0xbf, 20, 127]]);
  });
});

describe('render', () => {
  it('draws cue frames and the timeline', () => {
    const k = decodeURIComponent(renderKey({ label: 'Mix now', big: '-0:12', frame: '#e5484d', flash: true }));
    expect(k).toContain('stroke="#e5484d"');
    const t = Buffer.from(renderTimeline({ label: 'Friday', index: '2/3', bars: [{ height: 0.3, camelot: '8A' }, { height: 0.6, camelot: '9A' }, { height: 0.9, camelot: null }], current: 1, cursor: 2, trackProgress: 0.5, title: 'Track 3' }).split(',')[1]!, 'base64').toString();
    expect(t).toContain('FRIDAY');
    expect(t).toContain('stroke-dasharray'); // cursor ahead of now
    expect(t.match(/<rect /g)!.length).toBeGreaterThanOrEqual(5);
  });
});

describe('live library updates', () => {
  it('re-reads as soon as Rekordbox writes, without waiting for the poll', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rbc-live-'));
    cpSync(join(FIXTURE, 'master.db'), join(dir, 'master.db'));
    const c = new Companion(quiet, undefined, 60_000);
    await c.applySettings({ libraryPath: dir });
    expect(c.lib).not.toBeNull();
    const events: string[] = [];
    c.onEvent((e) => events.push(e.type));
    const v = c.version;
    const later = new Date(Date.now() + 5000);
    utimesSync(join(dir, 'master.db'), later, later);
    const until = Date.now() + 3000;
    while (Date.now() < until && c.version === v) await new Promise((r) => setTimeout(r, 50));
    c.stop();
    expect(c.version).toBeGreaterThan(v);
  });
});
