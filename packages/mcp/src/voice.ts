/**
 * Short, voice-friendly replies. When the DJ turns on "short replies" (for
 * use while mixing, or with voice input), every tool answer starts with one
 * line Claude can say back almost word for word, and long lists are cut to
 * the top few. The line is built from the same data the panel shows.
 */
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** How many list items to keep in short-reply mode. */
export const SHORT_LIST = 5;

export const SHORT_REPLY_RULES =
  'Short replies are ON (the DJ is mixing or using voice). Answer in one short sentence of at most 15 words, ' +
  'lead with the answer, say track names as "Title by Artist", say keys and BPM plainly ("8A, 126"), no lists, tables or markdown. ' +
  'Offer more only if asked.';

function trackName(t: Any | undefined): string {
  if (!t) return '';
  const title = String(t.title ?? '').trim();
  const artist = String(t.artist ?? '').trim();
  return artist ? `${title} by ${artist}` : title;
}

function bpmKey(t: Any): string {
  const parts: string[] = [];
  const key = t.camelot ?? t.key;
  if (key) parts.push(String(key));
  if (t.bpm) parts.push(String(Math.round(Number(t.bpm))));
  return parts.join(', ');
}

/** One line a DJ can hear and act on, or null when there is nothing short to say. */
export function sayLine(ui: Any | undefined): string | null {
  if (!ui || typeof ui !== 'object') return null;
  switch (ui.view) {
    case 'tracks': {
      const list = (ui.tracks as Any[]) ?? [];
      if (!list.length) return 'Nothing matches.';
      const first = list[0]!;
      const rest = list.slice(1, 3).map(trackName).filter(Boolean);
      return `${trackName(first)} (${bpmKey(first)})${rest.length ? `, or ${rest.join(', or ')}` : ''}.`;
    }
    case 'track': {
      const t = ui.track as Any;
      return t ? `${trackName(t)}: ${bpmKey(t)}${t.durationSec ? `, ${Math.round(t.durationSec / 60)} minutes` : ''}.` : null;
    }
    case 'set': {
      const list = (ui.tracks as Any[]) ?? [];
      return `${list.length} tracks, ${ui.playTime ?? ui.summary?.duration ?? ''}${list[0] ? `, opening with ${trackName(list[0])}` : ''}.`;
    }
    case 'transitions': {
      const tr = ((ui.transitions as Any[]) ?? [])[0];
      if (!tr) return null;
      const how = tr.technique ?? tr.how ?? tr.summary;
      return how ? `First mix: ${String(how)}.` : `${(ui.transitions as Any[]).length} mixes planned.`;
    }
    case 'overview': {
      const s = ui.stats as Any | undefined;
      return s ? `${s.tracks} tracks, ${s.playlists} playlists.` : null;
    }
    case 'changes':
      return ui.plan?.summary ? `Ready to change: ${ui.plan.summary}. Say yes to apply.` : null;
    case 'applied':
      return ui.record?.summary ? `Done: ${ui.record.summary}.` : 'Done.';
    case 'undone':
      return 'Undone.';
    case 'setup':
      return ui.ok ? 'All set, your library is connected.' : (ui.problem?.title ?? ui.headline ?? null);
    case 'librarycheck':
      return ui.failed ? `${ui.failed} checks failed.` : 'Everything works with your library.';
    case 'problem':
      return ui.problem ? `${ui.problem.title}${ui.problem.action ? ` Tap "${ui.problem.action.label}".` : ''}` : null;
    case 'libraries': {
      const active = ((ui.libraries as Any[]) ?? []).find((l) => l.active);
      return active ? `Using ${active.name}.` : null;
    }
    case 'history': {
      const last = ((ui.edits as Any[]) ?? []).find((e) => !e.undone);
      return last ? `Last change: ${last.summary}.` : 'No changes to undo.';
    }
    default:
      return typeof ui.say === 'string' ? ui.say : null;
  }
}

/** Trims long arrays in a JSON model so short replies stay short. */
export function trimModel(model: unknown, max = SHORT_LIST): unknown {
  if (Array.isArray(model)) return model.slice(0, max).map((x) => trimModel(x, max));
  if (model && typeof model === 'object') {
    const out: Any = {};
    for (const [k, v] of Object.entries(model as Any)) {
      if (Array.isArray(v) && v.length > max) {
        out[k] = v.slice(0, max).map((x) => trimModel(x, max));
        out[`${k}More`] = v.length - max;
      } else out[k] = trimModel(v, max);
    }
    return out;
  }
  return model;
}
