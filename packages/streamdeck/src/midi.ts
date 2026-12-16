/**
 * MIDI bridge groundwork.
 *
 * The plugin already knows things a lighting rig or controller might want:
 * a new track started, a mix is due, where you are in your set. This module
 * turns those into plain MIDI bytes through a small, documented mapping, so a
 * later change only has to supply an output port.
 *
 * Nothing here opens a MIDI port. Node has no built-in MIDI, and native MIDI
 * modules need per-platform builds, so the plugin ships with `NullMidiOutput`.
 * See docs/streamdeck.md ("MIDI bridge") for how to plug in a real output.
 */
import type { ClockPhase } from './live.js';

/** Events the plugin publishes. Stable: other integrations can rely on these. */
export type CompanionEvent =
  | { type: 'track-started'; trackId: string; bpm: number; camelot: string | null }
  | { type: 'phase'; phase: ClockPhase }
  | { type: 'set-position'; position: number; total: number };

export interface MidiOutput {
  send(bytes: number[]): void;
  close(): void;
}

/** Drops everything. The default until a real output is configured. */
export class NullMidiOutput implements MidiOutput {
  send(): void {}
  close(): void {}
}

/** Keeps every message, for tests and debugging. */
export class RecordingMidiOutput implements MidiOutput {
  messages: number[][] = [];
  send(bytes: number[]): void {
    this.messages.push([...bytes]);
  }
  close(): void {}
}

export interface MidiMap {
  /** MIDI channel 1–16 */
  channel: number;
  /** Note sent (on then off) when a new track starts */
  trackNote: number;
  /** CC carrying the transition phase: 0 playing, 64 soon, 127 due */
  phaseCc: number;
  /** CC carrying set progress, 0–127 */
  setCc: number;
  /** CC carrying BPM − 60 (so 60–187 BPM fit in 0–127) */
  bpmCc: number;
  /** CC carrying the Camelot key: 1A–12A = 1–12, 1B–12B = 13–24, 0 unknown */
  keyCc: number;
}

/** Channel 16 and CCs 20–23 are unassigned on most DJ gear and lighting desks. */
export const DEFAULT_MIDI_MAP: MidiMap = { channel: 16, trackNote: 60, phaseCc: 20, setCc: 21, bpmCc: 22, keyCc: 23 };

const PHASE_VALUE: Record<ClockPhase, number> = { unknown: 0, over: 0, playing: 0, soon: 64, due: 127 };

const clamp7 = (n: number): number => Math.min(127, Math.max(0, Math.round(n)));

export function camelotNumber(camelot: string | null): number {
  const m = camelot ? /^(\d{1,2})([AB])$/.exec(camelot) : null;
  if (!m) return 0;
  return Number(m[1]) + (m[2] === 'B' ? 12 : 0);
}

/** MIDI messages for one event. */
export function eventToMidi(ev: CompanionEvent, map: MidiMap = DEFAULT_MIDI_MAP): number[][] {
  const ch = (Math.min(16, Math.max(1, map.channel)) - 1) & 0x0f;
  const cc = (n: number, v: number) => [0xb0 | ch, n & 0x7f, clamp7(v)];
  switch (ev.type) {
    case 'track-started':
      return [cc(map.bpmCc, ev.bpm - 60), cc(map.keyCc, camelotNumber(ev.camelot)), [0x90 | ch, map.trackNote & 0x7f, 127], [0x80 | ch, map.trackNote & 0x7f, 0]];
    case 'phase':
      return [cc(map.phaseCc, PHASE_VALUE[ev.phase])];
    case 'set-position':
      return [cc(map.setCc, ev.total > 0 ? (ev.position / ev.total) * 127 : 0)];
  }
}

/** Sends events to a MIDI output, skipping repeats of the same value. */
export class MidiBridge {
  private last = new Map<string, string>();

  constructor(private out: MidiOutput = new NullMidiOutput(), private map: MidiMap = DEFAULT_MIDI_MAP) {}

  handle(ev: CompanionEvent): void {
    const key = ev.type;
    const val = JSON.stringify(ev);
    if (this.last.get(key) === val) return;
    this.last.set(key, val);
    for (const m of eventToMidi(ev, this.map)) this.out.send(m);
  }

  close(): void {
    this.out.close();
  }
}
