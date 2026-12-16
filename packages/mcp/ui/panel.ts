/**
 * In-chat panel (MCP App) for Rekordbox Companion. One small vanilla-TS view
 * that renders whatever the last tool returned: library overview, track lists,
 * a single track (waveform, phrases, cues) or a planned set.
 */
import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const app = new App({ name: 'Rekordbox Companion', version: '0.1.0' }, {}, { autoResize: true });
const root = document.getElementById('root')!;

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function dur(sec: number): string {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function keyHue(camelot: string | null): number | null {
  const m = camelot ? /^(\d+)([AB])$/.exec(camelot) : null;
  return m ? ((Number(m[1]) - 1) * 30 + 90) % 360 : null;
}

function keyChip(t: Any): string {
  const code = t.camelot ?? t.key;
  if (!code) return '<span class="chip muted">–</span>';
  const h = keyHue(t.camelot);
  const style = h === null ? '' : ` style="--h:${h}"`;
  return `<span class="chip key"${style} title="${esc(t.key)}">${esc(code)}</span>`;
}

function bpm(b: number): string {
  return b ? (Number.isInteger(b) ? String(b) : b.toFixed(1)) : '–';
}

function stars(n: number): string {
  return n ? '★'.repeat(n) : '';
}

function trackRow(t: Any, i: number, reason?: string): string {
  return `<tr data-id="${esc(t.id)}" tabindex="0">
    <td class="num">${i + 1}</td>
    <td class="title"><div>${esc(t.title)}</div><div class="sub">${esc(t.artist)}${reason ? ` · <span class="why">${esc(reason)}</span>` : ''}</div></td>
    <td class="num">${bpm(t.bpm)}</td>
    <td>${keyChip(t)}</td>
    <td class="num">${dur(t.durationSec)}</td>
    <td class="stars">${stars(t.rating)}</td>
  </tr>`;
}

function bindRows(): void {
  root.querySelectorAll<HTMLTableRowElement>('tr[data-id]').forEach((row) => {
    const open = (): void => void openTrack(row.dataset.id!);
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => (e.key === 'Enter' ? open() : undefined));
  });
}

async function openTrack(id: string): Promise<void> {
  root.classList.add('loading');
  try {
    const res = await app.callServerTool({ name: 'get_track', arguments: { track: id } });
    if (res.structuredContent) render(res.structuredContent as Any, true);
  } finally {
    root.classList.remove('loading');
  }
}

let history: Any[] = [];

function backButton(): string {
  return history.length ? '<button class="back" id="back">← Back</button>' : '';
}

function bindBack(): void {
  document.getElementById('back')?.addEventListener('click', () => {
    const prev = history.pop();
    if (prev) render(prev, false);
  });
}

// ------------------------------------------------------------------ views

function viewOverview(d: Any): string {
  const s = d.stats;
  const genres = (s.topGenres as Any[]) ?? [];
  const max = Math.max(1, ...genres.map((g) => g.count));
  return `
    <header><h1>Your Rekordbox library</h1><p class="sub">Read-only · loaded in ${s.loadMs} ms</p></header>
    <div class="tiles">
      <div class="tile"><b>${s.tracks.toLocaleString()}</b><span>tracks</span></div>
      <div class="tile"><b>${s.totalHours.toLocaleString()}</b><span>hours</span></div>
      <div class="tile"><b>${s.playlists}</b><span>playlists</span></div>
      <div class="tile"><b>${s.bpmRange ? `${Math.round(s.bpmRange.min)}–${Math.round(s.bpmRange.max)}` : '–'}</b><span>BPM range</span></div>
    </div>
    <section><h2>Top genres</h2>${genres
      .map((g) => `<div class="bar"><span class="label">${esc(g.name)}</span><span class="fill" style="width:${(g.count / max) * 100}%"></span><span class="val">${g.count}</span></div>`)
      .join('') || '<p class="sub">No genres tagged yet.</p>'}</section>
    <section><h2>Recent sessions</h2>${(d.recent as Any[]).map((h) => `<div class="line"><span>${esc(h.name)}</span><span class="sub">${h.trackCount} tracks</span></div>`).join('') || '<p class="sub">No play history yet.</p>'}</section>
    ${s.unanalysed || s.withoutKey ? `<p class="hint">${s.unanalysed} tracks still need analysing and ${s.withoutKey} have no key. Ask me for a library health check.</p>` : ''}`;
}

const MARK: Record<string, string> = { ok: '✓', warn: '!', fail: '✕' };

function viewSetup(d: Any): string {
  const checks = (d.checks as Any[]) ?? [];
  return `
    <header class="setup-head ${d.ok ? 'good' : 'bad'}"><span class="big">${d.ok ? '✓' : '!'}</span><div><h1>${esc(d.headline)}</h1>
      <p class="sub">${d.ok ? 'You are all set. Try “What did I play at my last gig?”' : 'Rekordbox Companion can’t read your library yet.'}</p></div></header>
    ${d.problem?.fix ? `<p class="hint"><b>What to do:</b> ${esc(d.problem.fix)}</p>` : ''}
    <ul class="checks">${checks
      .map((c) => `<li class="${esc(c.status)}"><span class="mark">${MARK[c.status] ?? ''}</span><span><b>${esc(c.label)}</b><span class="sub"> ${esc(c.detail)}</span></span></li>`)
      .join('')}</ul>
    ${d.ok ? '' : '<div class="actions"><button id="recheck">Check again</button></div>'}
    <p class="sub foot">Read-only: nothing here changes your Rekordbox library.</p>`;
}

function viewTracks(d: Any): string {
  const tracks = d.tracks as Any[];
  const reasons = (d.reasons as Record<string, string>) ?? {};
  return `
    ${backButton()}
    <header><h1>${esc(d.title)}</h1><p class="sub">${d.total.toLocaleString()} track${d.total === 1 ? '' : 's'}${d.total > tracks.length ? ` · showing ${tracks.length}` : ''}</p></header>
    <table><thead><tr><th>#</th><th>Track</th><th>BPM</th><th>Key</th><th>Time</th><th></th></tr></thead>
    <tbody>${tracks.map((t, i) => trackRow(t, i, reasons[t.id])).join('')}</tbody></table>`;
}

const PHRASE_COLORS: Record<string, string> = { Intro: '#5b8def', Verse: '#38b48b', Chorus: '#e9a23b', Bridge: '#a66ee8', Up: '#38b48b', Down: '#5b8def', Outro: '#7a8599' };

function phraseColor(label: string): string {
  return PHRASE_COLORS[label] ?? PHRASE_COLORS[label.split(' ')[0]!] ?? '#888';
}

function viewTrack(d: Any): string {
  const t = d.track;
  const a = d.analysis;
  const cues = (d.cues as Any[]) ?? [];
  const totalMs = t.durationSec * 1000 || 1;
  const pct = (ms: number): string => `${Math.max(0, Math.min(100, (ms / totalMs) * 100))}%`;
  const wf = (a?.waveform as number[]) ?? [];
  const bars = wf.length
    ? `<div class="wave">${wf.map((h) => `<i style="height:${Math.max(4, h * 100)}%"></i>`).join('')}
        ${(a.phrases as Any[]).map((p) => (p.startMs !== null && p.endMs !== null ? `<span class="phrase" style="left:${pct(p.startMs)};width:calc(${pct(p.endMs)} - ${pct(p.startMs)});background:${phraseColor(p.label)}" title="${esc(p.label)}"></span>` : '')).join('')}
        ${cues.map((c) => `<span class="cue ${c.kind}" style="left:${pct(c.timeMs)}" title="${c.slot ? `Hot cue ${c.slot}` : 'Memory cue'} ${dur(c.timeMs / 1000)}">${c.slot ?? ''}</span>`).join('')}
      </div>`
    : '<p class="sub">No waveform found for this track (analyse it in Rekordbox).</p>';
  return `
    ${backButton()}
    <header><h1>${esc(t.title)}</h1><p class="sub">${esc(t.artist)}${t.album ? ` · ${esc(t.album)}` : ''}</p></header>
    <div class="chips">
      <span class="chip">${bpm(t.bpm)} BPM</span>${keyChip(t)}<span class="chip">${dur(t.durationSec)}</span>
      ${t.genre ? `<span class="chip">${esc(t.genre)}</span>` : ''}${t.rating ? `<span class="chip">${stars(t.rating)}</span>` : ''}
      <span class="chip">${t.playCount} plays</span>${(t.myTags as string[]).map((x) => `<span class="chip tag">${esc(x)}</span>`).join('')}
    </div>
    ${bars}
    ${a?.phrases?.length ? `<div class="legend">${[...new Set((a.phrases as Any[]).map((p) => p.label.split(' ')[0]))].map((l) => `<span><i style="background:${phraseColor(l)}"></i>${esc(l)}</span>`).join('')}${a.mood ? `<span class="sub">mood: ${esc(a.mood)}</span>` : ''}</div>` : ''}
    <section><h2>Cues</h2>${cues.map((c) => `<div class="line"><span>${c.slot ? `<b class="slot">${c.slot}</b>` : '<b class="slot mem">M</b>'} ${dur(c.timeMs / 1000)}${c.loopEndMs ? ` → ${dur(c.loopEndMs / 1000)} loop` : ''}</span><span class="sub">${esc(c.comment)}</span></div>`).join('') || '<p class="sub">No cues set.</p>'}</section>
    ${(d.playlists as string[]).length ? `<section><h2>In playlists</h2><p>${(d.playlists as string[]).map(esc).join(' · ')}</p></section>` : ''}`;
}

function bpmSpark(tracks: Any[]): string {
  const bpms = tracks.map((t) => t.bpm || 0);
  const lo = Math.min(...bpms) - 1;
  const hi = Math.max(...bpms) + 1;
  const w = 100;
  const pts = bpms.map((b, i) => `${(i / Math.max(1, bpms.length - 1)) * w},${30 - ((b - lo) / (hi - lo || 1)) * 28}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} 32" preserveAspectRatio="none" aria-label="BPM over the set"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>
    <div class="sparklabels"><span>${Math.round(bpms[0] ?? 0)} BPM</span><span>${Math.round(bpms[bpms.length - 1] ?? 0)} BPM</span></div>`;
}

function viewSet(d: Any): string {
  const tracks = d.tracks as Any[];
  return `
    ${backButton()}
    <header><h1>${esc(d.name)}</h1><p class="sub">${tracks.length} tracks · ${esc(d.summary.duration)}</p></header>
    ${tracks.length > 1 ? bpmSpark(tracks) : ''}
    <ol class="set">${tracks
      .map((t, i) => `<li data-id="${esc(t.id)}"><span class="title"><b>${esc(t.title)}</b><span class="sub"> ${esc(t.artist)}</span></span>${keyChip(t)}<span class="num">${bpm(t.bpm)}</span>
        ${i < tracks.length - 1 ? `<div class="trans sub">↓ ${esc(d.transitions[i])}</div>` : ''}</li>`)
      .join('')}</ol>
    <div class="actions">${d.saved ? `<p class="ok">Saved · on your Stream Deck now · playlist file: <code>${esc(d.saved.playlistFile)}</code></p>` : '<button id="save">Save set for Stream Deck + Rekordbox import</button>'}</div>`;
}

const AREA_ICON: Record<string, string> = { playlist: '♫', track: '●', tag: '#' };

function changeLine(c: Any): string {
  const from = c.before !== undefined ? `<span class="was">${esc(c.before)}</span>` : '';
  const to = c.after !== undefined ? `<span class="now">${esc(c.after)}</span>` : '';
  return `<li class="chg ${esc(c.area)}"><span class="ico">${AREA_ICON[c.area] ?? '•'}</span><span class="what"><b>${esc(c.action)}</b> · ${esc(c.target)}<span class="diff">${from}${from && to ? ' → ' : ''}${to}</span></span></li>`;
}

function changeList(changes: Any[]): string {
  const shown = changes.slice(0, 150);
  return `<ul class="changes">${shown.map(changeLine).join('')}</ul>${changes.length > shown.length ? `<p class="sub">…and ${changes.length - shown.length} more</p>` : ''}`;
}

function viewChanges(d: Any): string {
  const p = d.plan;
  const n = (p.changes as Any[]).length;
  return `
    <header><h1>${esc(d.title ?? 'Preview changes')}</h1><p class="sub">${n} change${n === 1 ? '' : 's'} · nothing written yet</p></header>
    ${(p.warnings as string[]).map((w) => `<p class="hint">${esc(w)}</p>`).join('')}
    ${d.unmatched ? `<p class="hint">${d.unmatched} track${d.unmatched === 1 ? ' is' : 's are'} not in your library and will be skipped.</p>` : ''}
    ${changeList(p.changes)}
    <div class="actions">${
      n
        ? `${p.rekordboxRunning ? '<p class="hint">Rekordbox is open. Close it, then apply.</p>' : ''}<button id="apply" data-plan="${esc(p.id)}">Apply to Rekordbox</button> <span class="sub">A backup is made first; you can undo.</span>`
        : '<p class="sub">Everything is already that way.</p>'
    }</div>`;
}

function viewApplied(d: Any): string {
  const r = d.record;
  return `
    <header><h1>Library updated</h1><p class="sub">${esc(r.summary)} · backed up first</p></header>
    ${changeList(r.changes)}
    <div class="actions"><p class="ok">Done. Open Rekordbox to see it.</p><button id="undo" data-edit="${esc(r.id)}">Undo</button></div>`;
}

function viewUndone(d: Any): string {
  return `
    <header><h1>Reverted</h1><p class="sub">Your library is back to how it was before:</p></header>
    <ul class="changes">${(d.undone as Any[]).map((u) => `<li class="chg"><span class="ico">↶</span><span class="what">${esc(u.summary)}</span></li>`).join('')}</ul>`;
}

async function runAction(btn: HTMLButtonElement, label: string, name: string, args: Record<string, unknown>): Promise<void> {
  btn.disabled = true;
  btn.textContent = label;
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res.structuredContent) render(res.structuredContent as Any, false);
    else {
      const text = (res.content as Any[] | undefined)?.find((c) => c.type === 'text')?.text ?? 'Something went wrong.';
      btn.insertAdjacentHTML('afterend', `<p class="hint">${esc(text)}</p>`);
      btn.disabled = false;
      btn.textContent = 'Try again';
    }
  } catch (e) {
    btn.insertAdjacentHTML('afterend', `<p class="hint">${esc((e as Error).message)}</p>`);
    btn.disabled = false;
    btn.textContent = 'Try again';
  }
}

function render(d: Any, push: boolean): void {
  if (push && current) history.push(current);
  current = d;
  let html = '';
  switch (d.view) {
    case 'overview': html = viewOverview(d); break;
    case 'tracks': html = viewTracks(d); break;
    case 'track': html = viewTrack(d); break;
    case 'set': html = viewSet(d); break;
    case 'changes': html = viewChanges(d); break;
    case 'applied': html = viewApplied(d); break;
    case 'undone': html = viewUndone(d); break;
    case 'setup': html = viewSetup(d); break;
    default: html = '<p class="sub">Nothing to show.</p>';
  }
  root.innerHTML = html;
  bindRows();
  bindBack();
  root.querySelectorAll<HTMLElement>('ol.set li[data-id]').forEach((li) => li.addEventListener('click', () => void openTrack(li.dataset.id!)));
  document.getElementById('apply')?.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    void runAction(btn, 'Writing…', 'apply_library_edit', { planId: btn.dataset.plan });
  });
  document.getElementById('undo')?.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    void runAction(btn, 'Undoing…', 'undo_library_edit', { editId: btn.dataset.edit });
  });
  document.getElementById('recheck')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = 'Checking…';
    const res = await app.callServerTool({ name: 'check_setup', arguments: {} });
    if (res.structuredContent) render(res.structuredContent as Any, false);
  });
  document.getElementById('save')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const res = await app.callServerTool({ name: 'build_set', arguments: { name: d.name, trackIds: (d.tracks as Any[]).map((t) => t.id), save: true } });
    if (res.structuredContent) render(res.structuredContent as Any, false);
  });
}

let current: Any | null = null;

app.ontoolresult = (result) => {
  const sc = (result as Any).structuredContent;
  history = [];
  current = null;
  if (sc) render(sc, false);
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

await app.connect();
const ctx = app.getHostContext();
if (ctx?.theme) applyDocumentTheme(ctx.theme);
if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
