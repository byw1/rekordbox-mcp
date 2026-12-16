/**
 * Ask-Claude keys: one press opens Claude with a prompt you wrote, filled in
 * with what is happening on the decks right now.
 *
 * Uses Claude Desktop's documented deep link (claude://claude.ai/new?q=...),
 * which opens a new chat with the prompt ready to send. Nothing is sent
 * anywhere by the plugin itself.
 */

export interface AskContext {
  last?: { title: string; artist: string; bpm: number; key: string; camelot: string | null } | null;
  next?: { title: string; artist: string } | null;
  set?: { name: string; position: number; total: number; minutesLeft: number | null } | null;
  playlist?: string | null;
}

export interface AskPreset {
  id: string;
  label: string;
  prompt: string;
}

/** Starting points shown in the key's settings. Users can edit any of them. */
export const ASK_PRESETS: AskPreset[] = [
  { id: 'next3', label: 'Next 3', prompt: 'I just played {track} ({bpm} BPM, {key}). Suggest 3 tracks from my Rekordbox library to mix next and explain each transition in one line.' },
  { id: 'lift', label: 'Lift it', prompt: 'The floor needs a lift. I just played {track} ({bpm} BPM, {key}). Find me a track in my library that raises the energy without a key clash.' },
  { id: 'cool', label: 'Cool down', prompt: 'Time to bring the energy down gently. I just played {track} ({bpm} BPM, {key}). What should I play next from my library?' },
  { id: 'howmix', label: 'How to mix', prompt: 'Plan the transition from {track} to {next}: where to start the mix, tempo change and EQ moves, using my Rekordbox cues.' },
  { id: 'rest', label: 'Rest of set', prompt: 'I am {setpos} through my set "{set}" with {left} minutes left. Rebuild the rest of the set from my library starting after {track}.' },
  { id: 'recap', label: 'Recap', prompt: 'Give me a short recap of tonight’s set from my Rekordbox history: highlights, energy curve and anything I should do differently next time.' },
];

/** Fills {placeholders} with the current context. Unknown values become sensible words. */
export function fillPrompt(template: string, c: AskContext): string {
  const t = c.last;
  const vars: Record<string, string> = {
    track: t ? `"${t.title}" by ${t.artist}` : 'my last track',
    title: t?.title ?? 'my last track',
    artist: t?.artist ?? 'unknown artist',
    bpm: t && t.bpm ? String(Math.round(t.bpm * 10) / 10) : 'unknown',
    key: t ? (t.camelot ?? (t.key || 'unknown key')) : 'unknown key',
    next: c.next ? `"${c.next.title}" by ${c.next.artist}` : 'my next track',
    set: c.set?.name ?? 'my set',
    setpos: c.set ? `track ${c.set.position} of ${c.set.total}` : 'partway',
    left: c.set?.minutesLeft != null ? String(c.set.minutesLeft) : 'some',
    playlist: c.playlist ?? 'my library',
  };
  return template.replace(/\{(\w+)\}/g, (m, k: string) => vars[k.toLowerCase()] ?? m).trim();
}

export type AskTarget = 'app' | 'web';

/** The link that opens Claude with the prompt. Prompts are capped well below Claude's limit. */
export function askUrl(prompt: string, target: AskTarget = 'app'): string {
  const q = encodeURIComponent(prompt.slice(0, 4000));
  return target === 'web' ? `https://claude.ai/new?q=${q}` : `claude://claude.ai/new?q=${q}`;
}
