/**
 * Venue profiles: sensible defaults for the shape, tempo and track choice of
 * a set, depending on where the DJ is playing.
 */
import type { SetShape } from './dj.js';

export type VenueId = 'club' | 'bar' | 'wedding' | 'festival' | 'warmup' | 'afterhours' | 'corporate' | 'rooftop' | 'radio';

export interface VenueProfile {
  id: VenueId;
  name: string;
  description: string;
  shape: SetShape;
  energyStart: number;
  energyEnd: number;
  /** Typical BPM range for the room (half/double time is allowed) */
  bpm: [number, number];
  /** 0–1: how much to favour tracks the DJ plays often and rates highly (crowd-pleasers) */
  familiarity: number;
  /** Lower bound on star rating to keep quality high when the crowd isn't there for the music */
  minRating?: number;
  tips: string[];
}

export const VENUES: Record<VenueId, VenueProfile> = {
  club: {
    id: 'club', name: 'Club night', description: 'Dancefloor that came for the music. Build steadily and peak late.',
    shape: 'journey', energyStart: 5, energyEnd: 7, bpm: [120, 132], familiarity: 0.2,
    tips: ['Read the floor for the first 20 minutes before committing to a direction.', 'Save your biggest weapons for the last third.'],
  },
  bar: {
    id: 'bar', name: 'Bar / lounge', description: 'Background that can lift later. Groove over bangers.',
    shape: 'warmup', energyStart: 3, energyEnd: 5.5, bpm: [100, 122], familiarity: 0.4,
    tips: ['Keep volume and energy below conversation level early on.', 'Recognisable edits and disco work better than peak-time techno.'],
  },
  wedding: {
    id: 'wedding', name: 'Wedding / private party', description: 'Mixed ages; everyone should know something. Familiar, upbeat, clean.',
    shape: 'rollercoaster', energyStart: 4.5, energyEnd: 7.5, bpm: [95, 128], familiarity: 0.8, minRating: 3,
    tips: ['Have the first dance, cake and last song cued as separate tracks.', 'Check lyrics: keep clean edits ready.', 'Mix shorter (16 bars) and play the hooks; the crowd wants songs, not blends.'],
  },
  festival: {
    id: 'festival', name: 'Festival stage', description: 'Short, high-impact slot. Start strong, stay high.',
    shape: 'peak', energyStart: 6.5, energyEnd: 9, bpm: [124, 140], familiarity: 0.5,
    tips: ['Open with something recognisable so the crowd commits early.', 'Plan your last track and the one before it; you may be cut off on time.'],
  },
  warmup: {
    id: 'warmup', name: 'Warm-up slot', description: 'Set the mood for the headliner without stealing their thunder.',
    shape: 'warmup', energyStart: 3, energyEnd: 6, bpm: [115, 124], familiarity: 0.1,
    tips: ['Finish below the headliner\'s opening energy and BPM.', 'Avoid the headliner\'s own tracks and big anthems.'],
  },
  afterhours: {
    id: 'afterhours', name: 'Afterhours', description: 'Hypnotic and long-form. Deep, steady and a bit weird.',
    shape: 'steady', energyStart: 6, energyEnd: 6, bpm: [118, 128], familiarity: 0,
    tips: ['Long blends (32–64 bars) suit the room.', 'Deep cuts over hits.'],
  },
  corporate: {
    id: 'corporate', name: 'Corporate event', description: 'Pleasant, inclusive and never too loud. Lifts a little for the party part.',
    shape: 'warmup', energyStart: 3, energyEnd: 6, bpm: [100, 124], familiarity: 0.7, minRating: 3,
    tips: ['Clean edits only.', 'Have a speech-friendly low-energy playlist ready for announcements.'],
  },
  rooftop: {
    id: 'rooftop', name: 'Rooftop / day party', description: 'Sunny and melodic, building into the evening.',
    shape: 'warmup', energyStart: 3.5, energyEnd: 6.5, bpm: [110, 124], familiarity: 0.3,
    tips: ['Afro, organic and melodic house fit daylight.', 'Push energy up as the sun goes down.'],
  },
  radio: {
    id: 'radio', name: 'Radio show / stream', description: 'Showcase new music with a clear arc.',
    shape: 'journey', energyStart: 4.5, energyEnd: 6.5, bpm: [118, 130], familiarity: 0,
    tips: ['Lean on fresh tracks; listeners came to discover music.', 'Check the platform\'s copyright rules before streaming.'],
  },
};

export function findVenue(text: string): VenueProfile | null {
  const t = text.toLowerCase().trim();
  if (t in VENUES) return VENUES[t as VenueId];
  const alias: Array<[RegExp, VenueId]> = [
    [/wedding|private|birthday|party/, 'wedding'],
    [/bar|lounge|restaurant|cafe|dinner/, 'bar'],
    [/festival|stage|open air/, 'festival'],
    [/warm|opening|opener/, 'warmup'],
    [/after/, 'afterhours'],
    [/corporate|company|office|brand/, 'corporate'],
    [/roof|day|pool|beach/, 'rooftop'],
    [/radio|stream|podcast|mix/, 'radio'],
    [/club|night|peak/, 'club'],
  ];
  const hit = alias.find(([re]) => re.test(t));
  return hit ? VENUES[hit[1]] : null;
}
