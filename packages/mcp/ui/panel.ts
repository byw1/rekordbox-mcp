/**
 * In-chat panel (MCP App) for Rekordbox Companion. One small vanilla-TS view
 * that renders whatever the last tool returned: library overview, track lists,
 * a single track (waveform, phrases, cues) or a planned set.
 */
import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const app = new App({ name: 'Rekordbox Companion', version: '0.2.0' }, {}, { autoResize: true });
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
    <td class="play">${playButton(t.id)}</td>
  </tr>`;
}

function playButton(id: string): string {
  return `<button class="pv" data-play="${esc(id)}" title="Preview" aria-label="Play a preview">▶</button>`;
}

// ------------------------------------------------------------------ previews

let audioCtx: AudioContext | null = null;
let playing: { id: string; src: AudioBufferSourceNode; btn: HTMLElement; raf: number } | null = null;

function stopPreview(): void {
  if (!playing) return;
  const p = playing;
  playing = null;
  cancelAnimationFrame(p.raf);
  try {
    p.src.stop();
  } catch {
    /* already stopped */
  }
  p.btn.textContent = p.btn.dataset.label ?? '▶';
  p.btn.classList.remove('on');
}

function miniWave(d: Any): string {
  const total = (d.durationSec as number) * 1000 || 1;
  const pct = (ms: number): string => `${Math.max(0, Math.min(100, (ms / total) * 100))}%`;
  const wf = (d.waveform as number[]) ?? [];
  return `<div class="miniwave" data-start="${d.startMs}" data-total="${total}">
    ${wf.map((h) => `<i style="height:${Math.max(6, h * 100)}%"></i>`).join('')}
    ${(d.phrases as Any[]).map((p) => (p.endMs !== null ? `<span class="phrase" style="left:${pct(p.startMs)};width:calc(${pct(p.endMs)} - ${pct(p.startMs)});background:${phraseColor(p.label)}" title="${esc(p.label)}"></span>` : '')).join('')}
    ${(d.cues as Any[]).map((c) => `<span class="cue ${c.kind}" style="left:${pct(c.timeMs)}"></span>`).join('')}
    <span class="head" style="left:${pct(d.startMs)}"></span>
  </div><p class="sub small">${d.audio ? `Playing ${d.audio.seconds}s from ${esc(d.from)}` : esc(d.note ?? 'No audio preview')}</p>`;
}

function previewSlot(btn: HTMLElement): HTMLElement {
  const own = btn.closest('.pvbar')?.nextElementSibling as HTMLElement | null;
  if (own?.classList.contains('pvslot')) return own;
  const row = btn.closest('tr, li') as HTMLElement;
  const next = row.nextElementSibling as HTMLElement | null;
  if (next?.classList.contains('pvslot')) return row.tagName === 'TR' ? (next.firstElementChild as HTMLElement) : next;
  if (row.tagName === 'TR') {
    const tr = document.createElement('tr');
    tr.className = 'pvslot';
    tr.innerHTML = `<td colspan="${row.children.length}"></td>`;
    row.after(tr);
    return tr.firstElementChild as HTMLElement;
  }
  const div = document.createElement('div');
  div.className = 'pvslot';
  row.appendChild(div);
  return div;
}

async function playPreview(id: string, btn: HTMLElement): Promise<void> {
  const key = `${id}@${btn.dataset.at ?? 'cue'}`;
  const same = playing?.id === key;
  stopPreview();
  if (same) return;
  btn.textContent = '…';
  try {
    const res = await app.callServerTool({ name: 'track_preview', arguments: { track: id, ...(btn.dataset.at ? { at: btn.dataset.at } : {}) } });
    const d = res.structuredContent as Any | undefined;
    if (!d) throw new Error('no preview');
    const slot = previewSlot(btn);
    slot.innerHTML = miniWave(d);
    if (!d.audio) {
      btn.textContent = '▶';
      return;
    }
    const bin = atob(d.audio.base64 as string);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    audioCtx ??= new AudioContext();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    const buffer = await audioCtx.decodeAudioData(bytes.buffer);
    const src = audioCtx.createBufferSource();
    const gain = audioCtx.createGain();
    const now = audioCtx.currentTime;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(0.9, now + 0.05);
    gain.gain.setValueAtTime(0.9, now + Math.max(0.1, buffer.duration - 0.6));
    gain.gain.linearRampToValueAtTime(0, now + buffer.duration);
    src.buffer = buffer;
    src.connect(gain).connect(audioCtx.destination);
    src.start();
    btn.dataset.label ??= btn.textContent ?? '▶';
    btn.textContent = '■';
    btn.classList.add('on');
    const head = slot.querySelector<HTMLElement>('.head');
    const wave = slot.querySelector<HTMLElement>('.miniwave');
    const startMs = Number(wave?.dataset.start ?? 0);
    const totalMs = Number(wave?.dataset.total ?? 1);
    const t0 = audioCtx.currentTime;
    const tick = (): void => {
      if (!playing || playing.src !== src || !audioCtx) return;
      const ms = startMs + (audioCtx.currentTime - t0) * 1000;
      if (head) head.style.left = `${Math.min(100, (ms / totalMs) * 100)}%`;
      playing.raf = requestAnimationFrame(tick);
    };
    playing = { id: key, src, btn, raf: requestAnimationFrame(tick) };
    src.onended = () => {
      if (playing?.src === src) stopPreview();
    };
  } catch {
    btn.textContent = '▶';
    const slot = previewSlot(btn);
    slot.innerHTML = '<p class="sub small">Preview could not be played here.</p>';
  }
}

function bindPreviews(): void {
  root.querySelectorAll<HTMLElement>('[data-play]').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      void playPreview(b.dataset.play!, b);
    });
    b.addEventListener('keydown', (e) => e.stopPropagation());
  });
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
    <header><h1>${esc(d.title)}</h1><p class="sub">${d.subtitle ? `${esc(d.subtitle)} · ` : ''}${d.total.toLocaleString()} track${d.total === 1 ? '' : 's'}${d.total > tracks.length ? ` · showing ${tracks.length}` : ''}</p></header>
    <table><thead><tr><th>#</th><th>Track</th><th>BPM</th><th>Key</th><th>Time</th><th></th><th></th></tr></thead>
    <tbody>${tracks.map((t, i) => trackRow(t, i, reasons[t.id])).join('')}</tbody></table>
    ${d.crateId ? `<div class="actions">${d.saved ? `<p class="ok">Exported: <code>${esc(d.saved)}</code> · import it in Rekordbox (File → Import → Import Playlist)</p>` : '<button id="savecrate">Export as Rekordbox playlist</button>'}</div>` : ''}`;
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
    <div class="pvbar">${[['cue', '▶ From cue'], ['drop', '▶ The drop'], ['outro', '▶ Outro']].map(([at, l]) => `<button class="pv wide" data-play="${esc(t.id)}" data-at="${at}">${l}</button>`).join('')}</div><div class="pvslot"></div>
    ${a?.phrases?.length ? `<div class="legend">${[...new Set((a.phrases as Any[]).map((p) => p.label.split(' ')[0]))].map((l) => `<span><i style="background:${phraseColor(l)}"></i>${esc(l)}</span>`).join('')}${a.mood ? `<span class="sub">mood: ${esc(a.mood)}</span>` : ''}</div>` : ''}
    <section><h2>Cues</h2>${cues.map((c) => `<div class="line"><span>${c.slot ? `<b class="slot">${c.slot}</b>` : '<b class="slot mem">M</b>'} ${dur(c.timeMs / 1000)}${c.loopEndMs ? ` → ${dur(c.loopEndMs / 1000)} loop` : ''}</span><span class="sub">${esc(c.comment)}</span></div>`).join('') || '<p class="sub">No cues set.</p>'}</section>
    ${(d.playlists as string[]).length ? `<section><h2>In playlists</h2><p>${(d.playlists as string[]).map(esc).join(' · ')}</p></section>` : ''}`;
}

function energyChart(d: Any): string {
  const steps = (d.steps as Any[]) ?? [];
  const tracks = d.tracks as Any[];
  if (steps.length < 2) return '';
  const W = 600;
  const H = 120;
  const pad = 14;
  const x = (i: number): number => pad + (i / (steps.length - 1)) * (W - pad * 2);
  const y = (e: number): number => H - pad - ((Math.max(1, Math.min(10, e)) - 1) / 9) * (H - pad * 2);
  const target = steps.map((s, i) => `${x(i)},${y(s.target)}`).join(' ');
  const actual = steps.map((s, i) => `${x(i)},${y(s.energy)}`).join(' ');
  const area = `${pad},${H - pad} ${actual} ${x(steps.length - 1)},${H - pad}`;
  const dots = steps
    .map((s, i) => {
      const h = keyHue(tracks[i]?.camelot ?? null);
      const fill = h === null ? 'var(--muted)' : `hsl(${h} 70% 50%)`;
      const bad = s.move === 'clash' ? ' stroke="#e5484d" stroke-width="2"' : '';
      return `<circle cx="${x(i)}" cy="${y(s.energy)}" r="4" fill="${fill}"${bad}><title>${esc(tracks[i]?.title)} · energy ${s.energy} (target ${s.target}) · ${bpm(tracks[i]?.bpm)} BPM</title></circle>`;
    })
    .join('');
  const grid = [3, 5, 7, 9].map((e) => `<line x1="${pad}" x2="${W - pad}" y1="${y(e)}" y2="${y(e)}" class="grid"/><text x="2" y="${y(e) + 3}" class="axis">${e}</text>`).join('');
  return `<figure class="energy">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Energy across the set">
      ${grid}
      <polygon points="${area}" class="area"/>
      <polyline points="${target}" class="target"/>
      <polyline points="${actual}" class="actual"/>
      ${dots}
    </svg>
    <figcaption><span><i class="sw actual"></i>energy</span>${d.readOnly ? '' : '<span><i class="sw target"></i>target curve</span>'}<span class="sub">${Math.round(tracks[0]?.bpm ?? 0)} → ${Math.round(tracks[tracks.length - 1]?.bpm ?? 0)} BPM</span></figcaption>
  </figure>`;
}

function fitBadge(fit: number | undefined): string {
  if (fit === undefined || fit === null) return '';
  const cls = fit >= 75 ? 'good' : fit >= 55 ? 'ok' : 'meh';
  return `<span class="badge ${cls}" title="How well the set follows the curve and how smooth the mixes are">${fit}% flow</span>`;
}

let dragIndex: number | null = null;

function viewSet(d: Any): string {
  const tracks = d.tracks as Any[];
  const steps = (d.steps as Any[]) ?? [];
  const editable = !d.readOnly && !d.saved;
  return `
    ${backButton()}
    <header><h1>${esc(d.name)} ${fitBadge(d.fit)}</h1><p class="sub">${esc(d.subtitle ?? `${tracks.length} tracks · ${d.playTime ?? d.summary?.duration ?? ''}${d.shape ? ` · ${esc(d.shape)}` : ''}${d.basedOn ? ` · shaped like ${esc(d.basedOn.session)}` : ''}`)}</p></header>
    ${energyChart(d)}
    ${(d.warnings as string[] | undefined)?.length ? `<div class="hint">${(d.warnings as string[]).map(esc).join('<br>')}</div>` : ''}
    ${d.recap ? `<section class="recap"><h2>Recap</h2><ul class="habits">${(d.recap.highlights as string[]).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${d.recap.card ? `<div class="card">${d.recap.card}</div>` : ''}${d.recap.cardFile ? `<p class="ok">Recap card saved: <code>${esc(d.recap.cardFile)}</code></p>` : ''}</section>` : ''}
    ${d.venue ? `<div class="hint venue"><b>${esc(d.venue.name)}</b><ul>${(d.venue.tips as string[]).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${editable ? '<p class="sub tip">Drag tracks to reorder. Flow and transitions update as you go.</p>' : ''}
    <ol class="set${editable ? ' editable' : ''}">${tracks
      .map((t, i) => {
        const st = steps[i];
        const tr = d.transitions?.[i];
        return `<li data-id="${esc(t.id)}" data-i="${i}"${editable ? ' draggable="true"' : ''}>
          ${editable ? '<span class="grip" aria-hidden="true">⋮⋮</span>' : ''}
          <span class="title"><b>${esc(t.title)}</b><span class="sub"> ${esc(t.artist)}</span></span>
          ${st ? `<span class="en" title="energy ${st.energy}">${energyBar(st.energy)}</span>` : ''}${keyChip(t)}<span class="num">${bpm(t.bpm)}</span>${playButton(t.id)}
          ${editable ? `<span class="moves"><button class="mv" data-dir="-1" data-i="${i}" title="Move up" aria-label="Move up">↑</button><button class="mv" data-dir="1" data-i="${i}" title="Move down" aria-label="Move down">↓</button></span>` : ''}
          ${i < tracks.length - 1 && tr ? `<div class="trans sub${steps[i + 1]?.move === 'clash' ? ' clash' : ''}">↓ ${esc(tr)}</div>` : ''}</li>`;
      })
      .join('')}</ol>
    <div class="actions">
      ${tracks.length > 1 ? '<button id="mixes">Plan the mixes</button>' : ''}
      ${d.readOnly ? '' : d.saved ? `<p class="ok">Saved · on your Stream Deck now · playlist file: <code>${esc(d.saved.playlistFile)}</code></p>` : '<button id="save">Save for Stream Deck + Rekordbox</button>'}
    </div>`;
}

function energyBar(e: number): string {
  const pct = Math.max(5, Math.min(100, e * 10));
  const hue = 200 - pct * 1.8;
  return `<i class="ebar"><i style="width:${pct}%;background:hsl(${hue} 75% 50%)"></i></i>`;
}

function viewTransitions(d: Any): string {
  const list = d.transitions as Any[];
  return `
    ${backButton()}
    <header><h1>${esc(d.title)}</h1><p class="sub">${list.length} transition${list.length === 1 ? '' : 's'} · ${list.filter((t) => t.difficulty === 'hard').length} tricky</p></header>
    ${list
      .map(
        (t, i) => `<div class="mix ${esc(t.difficulty)}">
        <div class="mixhead"><span class="n">${i + 1}</span><span><b>${esc(t.from)}</b> → <b>${esc(t.to)}</b></span><span class="badge ${t.difficulty === 'easy' ? 'good' : t.difficulty === 'medium' ? 'ok' : 'meh'}">${esc(t.difficulty)}</span></div>
        <div class="mixgrid">
          <span>Start mixing</span><b>${esc(t.startMixAt)}</b>
          <span>Cue next at</span><b>${esc(t.cueNextAt)}</b>
          <span>Blend</span><b>${t.blendBars} bars · pitch ${esc(t.pitch)}</b>
          <span>Keys</span><b>${esc(t.keys)}</b>
        </div>
        <p>${esc(t.technique)}</p>
        ${(t.tips as string[]).length ? `<ul>${(t.tips as string[]).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${(t.whyItWorks as string[] | undefined)?.length ? `<details class="teach"${list.length === 1 ? ' open' : ''}><summary>Why this mix works</summary><ul>${(t.whyItWorks as string[]).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
      </div>`,
      )
      .join('')}`;
}

function miniEnergy(e: number[]): string {
  if (e.length < 2) return '';
  const pts = e.map((v, i) => `${(i / (e.length - 1)) * 100},${22 - ((v - 1) / 9) * 20}`).join(' ');
  return `<svg class="mini" viewBox="0 0 100 24" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}

function viewGigs(d: Any): string {
  const sessions = d.sessions as Any[];
  const pair = (p: Any): string => `<div class="line"><span>${esc(p.from.title)} → ${esc(p.to.title)}</span><span class="sub">${p.times}×</span></div>`;
  return `
    ${backButton()}
    <header><h1>Your gigs</h1><p class="sub">${sessions.length} recent sessions</p></header>
    ${(d.habits as string[]).length ? `<ul class="habits">${(d.habits as string[]).map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
    <section><h2>Recent sessions</h2>${sessions
      .map((s) => `<div class="gig" data-session="${esc(s.id)}" tabindex="0"><span><b>${esc(s.date ?? s.name)}</b><span class="sub"> ${s.tracks} tracks · ${esc(s.arc)} · ${s.smoothness}% smooth</span></span>${miniEnergy(s.energy)}</div>`)
      .join('')}</section>
    ${(d.signature as Any[]).length ? `<section><h2>Signature transitions</h2>${(d.signature as Any[]).slice(0, 8).map(pair).join('')}</section>` : ''}
    ${(d.resting as Any[]).length ? `<section><h2>Favourites you haven't played lately</h2><table><tbody>${(d.resting as Any[]).slice(0, 8).map((x, i) => trackRow(x.track, i, `${x.sessions} gigs, last ${x.last}`)).join('')}</tbody></table></section>` : ''}
    ${(d.gems as Any[]).length ? `<section><h2>Highly rated, never played out</h2><table><tbody>${(d.gems as Any[]).slice(0, 8).map((t, i) => trackRow(t, i)).join('')}</tbody></table></section>` : ''}`;
}

function viewCrates(d: Any): string {
  return `
    ${backButton()}
    <header><h1>Smart crates</h1><p class="sub">Built from your library. Tap one to open it.</p></header>
    <div class="crates">${(d.crates as Any[])
      .map(
        (c) => `<button class="crate" data-crate="${esc(c.id)}"><b>${esc(c.name)}</b><span class="sub">${c.count} tracks · energy ${c.energy}</span>${energyBar(c.energy)}<span class="sub small">${esc(c.description)}</span></button>`,
      )
      .join('')}</div>`;
}

const LEVEL_MARK: Record<string, string> = { ok: '✓', warn: '!', fail: '✕' };

function viewPrep(d: Any): string {
  const rows = d.rows as Any[];
  return `
    ${backButton()}
    <header><h1>${esc(d.name)}</h1><p class="sub">${rows.length} tracks · ${esc(d.playTime)}${d.venue ? ` · ${esc(d.venue.name)}` : ''}</p></header>
    <p class="verdict ${rows.some((r) => r.level === 'fail') ? 'bad' : rows.some((r) => r.level === 'warn') ? 'meh' : 'good'}">${esc(d.verdict)}</p>
    ${d.usb ? `<p class="sub">USB “${esc(d.usb.drive)}”: ${d.usb.onUsb}/${rows.length} on it${d.usb.missing ? ` · <b>${d.usb.missing} missing</b>` : ''}${d.usb.outdated ? ` · ${d.usb.outdated} to re-export` : ''}</p>` : d.usbNote ? `<p class="hint">${esc(d.usbNote)}</p>` : ''}
    <ol class="prep">${rows
      .map(
        (r) => `<li class="${esc(r.level)}" data-id="${esc(r.track.id)}"><span class="mark" aria-label="${esc(r.level)}">${LEVEL_MARK[r.level]}</span>
          <span class="t sub">${esc(r.startsAt)}</span><span class="title"><b>${esc(r.track.title)}</b><span class="sub"> ${esc(r.track.artist)}</span></span>
          ${keyChip(r.track)}<span class="num">${bpm(r.track.bpm)}</span><span class="sub">${r.hotCues}H ${r.memoryCues}M</span>
          ${(r.issues as string[]).length ? `<ul class="issues">${(r.issues as string[]).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          ${r.mixNote ? `<div class="trans sub">↓ ${esc(r.mixNote)}</div>` : ''}</li>`,
      )
      .join('')}</ol>
    ${d.sheetFile ? `<p class="ok">Printable set sheet: <code>${esc(d.sheetFile)}</code></p>` : ''}`;
}

function viewUsb(d: Any): string {
  const pls = (d.playlists as Any[]) ?? [];
  return `
    ${backButton()}
    <header><h1>USB “${esc(d.drive)}”</h1><p class="sub">${d.tracks} tracks · ${d.hours} h${d.exportedAt ? ` · last export ${esc(String(d.exportedAt).slice(0, 10))}` : ''}</p></header>
    ${d.compared ? `<div class="tiles">
      <div class="tile"><b>${(d.missing as Any[]).length}</b><span>missing on stick</span></div>
      <div class="tile"><b>${d.changed}</b><span>grid changed</span></div>
      <div class="tile"><b>${d.onlyOnStick}</b><span>only on stick</span></div></div>
      ${(d.missing as Any[]).length ? `<section><h2>Not on the stick</h2><table><tbody>${(d.missing as Any[]).map((t, i) => trackRow(t, i)).join('')}</tbody></table></section>` : '<p class="ok">Everything compared is on the stick.</p>'}` : ''}
    <section><h2>Playlists on the stick</h2>${pls.map((p) => `<div class="line"><span>${esc(p.name)}</span><span class="sub">${p.tracks} tracks</span></div>`).join('') || '<p class="sub">No playlists.</p>'}</section>
    ${d.unanalysed ? `<p class="hint">${d.unanalysed} tracks on the stick have no analysis (no waveform or beat grid on CDJs).</p>` : ''}`;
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
    case 'transitions': html = viewTransitions(d); break;
    case 'gigs': html = viewGigs(d); break;
    case 'crates': html = viewCrates(d); break;
    case 'prep': html = viewPrep(d); break;
    case 'usb': html = viewUsb(d); break;
    case 'setup': html = viewSetup(d); break;
    default: html = '<p class="sub">Nothing to show.</p>';
  }
  stopPreview();
  root.innerHTML = html;
  bindRows();
  bindPreviews();
  bindBack();
  document.getElementById('apply')?.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    void runAction(btn, 'Writing…', 'apply_library_edit', { planId: btn.dataset.plan });
  });
  document.getElementById('undo')?.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    void runAction(btn, 'Undoing…', 'undo_library_edit', { editId: btn.dataset.edit });
  });
  bindSet(d);
  root.querySelectorAll<HTMLElement>('[data-session]').forEach((el) => {
    const go = (): void => void callAndRender('gig_insights', { session: el.dataset.session! });
    el.addEventListener('click', go);
    el.addEventListener('keydown', (e) => (e.key === 'Enter' ? go() : undefined));
  });
  root.querySelectorAll<HTMLElement>('[data-crate]').forEach((el) => el.addEventListener('click', () => void callAndRender('smart_crates', { crate: el.dataset.crate! })));
  document.getElementById('savecrate')?.addEventListener('click', (e) => {
    (e.currentTarget as HTMLButtonElement).disabled = true;
    void callAndRender('smart_crates', { crate: d.crateId, save: true }, false);
  });
}

async function callAndRender(name: string, args: Any, push = true): Promise<void> {
  root.classList.add('loading');
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res.structuredContent) render(res.structuredContent as Any, push);
  } finally {
    root.classList.remove('loading');
  }
}

function bindSet(d: Any): void {
  if (d.view !== 'set') return;
  const ids = (): string[] => (d.tracks as Any[]).map((t) => t.id);
  const reorder = (from: number, to: number): void => {
    const list = ids();
    if (to < 0 || to >= list.length || from === to) return;
    const [x] = list.splice(from, 1);
    list.splice(to, 0, x!);
    void callAndRender('build_set', { name: d.name, trackIds: list }, false).then(() => {
      if (current) Object.assign(current, { basedOn: d.basedOn, shape: 'edited' });
    });
  };
  root.querySelectorAll<HTMLElement>('ol.set li[data-id]').forEach((li) => {
    li.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      void openTrack(li.dataset.id!);
    });
    if (li.draggable) {
      li.addEventListener('dragstart', (e) => {
        dragIndex = Number(li.dataset.i);
        li.classList.add('dragging');
        e.dataTransfer?.setData('text/plain', li.dataset.id!);
      });
      li.addEventListener('dragend', () => li.classList.remove('dragging'));
      li.addEventListener('dragover', (e) => {
        e.preventDefault();
        li.classList.add('over');
      });
      li.addEventListener('dragleave', () => li.classList.remove('over'));
      li.addEventListener('drop', (e) => {
        e.preventDefault();
        li.classList.remove('over');
        if (dragIndex !== null) reorder(dragIndex, Number(li.dataset.i));
        dragIndex = null;
      });
    }
  });
  root.querySelectorAll<HTMLButtonElement>('button.mv').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const i = Number(b.dataset.i);
    reorder(i, i + Number(b.dataset.dir));
  }));
  document.getElementById('mixes')?.addEventListener('click', () => void callAndRender('plan_transitions', d.saved ? { setId: d.saved.id } : { trackIds: ids() }));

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
    await callAndRender('build_set', { name: d.name, trackIds: ids(), save: true }, false);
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
