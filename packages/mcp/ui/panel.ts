/**
 * In-chat panel (MCP App) for Rekordbox Companion. One small vanilla-TS view
 * that renders whatever the last tool returned: library overview, track lists,
 * a single track (waveform, phrases, cues) or a planned set.
 */
import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { currentLang, fmtNum, pickLang, setLang, t, tn } from './i18n.js';
import { bindShare, viewShare } from './share.js';
import { applyTheme, bindEase, demoButton, demoNote, easeView, initTheme, type EaseHost } from './ease.js';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const app = new App({ name: 'Rekordbox Companion', version: '0.2.0' }, {}, { autoResize: true });
const root = document.getElementById('root')!;
const announcer = document.getElementById('announce');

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
  return n ? `<span role="img" aria-label="${esc(t('stars', { n }))}">${'★'.repeat(n)}</span>` : '';
}

function count(n: number): string {
  return fmtNum(n);
}

function trackRow(t: Any, i: number, reason?: string): string {
  return `<tr data-id="${esc(t.id)}" tabindex="0" aria-label="${esc(`${t.artist} – ${t.title}`)}">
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

/** Enter or Space activates a custom control, like a button. */
function activateOnKey(e: KeyboardEvent, fn: () => void): void {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fn();
  }
}

function bindRows(): void {
  root.querySelectorAll<HTMLTableRowElement>('tr[data-id]').forEach((row) => {
    const open = (): void => void openTrack(row.dataset.id!);
    row.addEventListener('click', open);
    row.addEventListener('keydown', (e) => activateOnKey(e, open));
  });
}

function busy(on: boolean): void {
  root.classList.toggle('loading', on);
  root.setAttribute('aria-busy', String(on));
}

async function openTrack(id: string): Promise<void> {
  busy(true);
  try {
    const res = await app.callServerTool({ name: 'get_track', arguments: { track: id } });
    if (res.structuredContent) render(res.structuredContent as Any, true);
  } finally {
    busy(false);
  }
}

let history: Any[] = [];

function backButton(): string {
  return history.length ? `<button class="back" id="back"><span aria-hidden="true">← </span>${esc(t('back'))}</button>` : '';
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
    <header><h1>${esc(t('overview.title'))}</h1><p class="sub">${esc(t('overview.sub', { ms: s.loadMs }))}</p></header>
    ${updateNotice(d.update)}
    ${demoNote(d.demo, esc)}
    <dl class="tiles">
      <div class="tile"><dd>${count(s.tracks)}</dd><dt>${esc(t('overview.tracks'))}</dt></div>
      <div class="tile"><dd>${count(s.totalHours)}</dd><dt>${esc(t('overview.hours'))}</dt></div>
      <div class="tile"><dd>${count(s.playlists)}</dd><dt>${esc(t('overview.playlists'))}</dt></div>
      <div class="tile"><dd>${s.bpmRange ? `${Math.round(s.bpmRange.min)}–${Math.round(s.bpmRange.max)}` : '–'}</dd><dt>${esc(t('overview.bpm'))}</dt></div>
    </dl>
    <section><h2>${esc(t('overview.genres'))}</h2>${genres
      .map((g) => `<div class="bar"><span class="label">${esc(g.name)}</span><span class="fill" style="width:${(g.count / max) * 100}%" aria-hidden="true"></span><span class="val">${count(g.count)}</span></div>`)
      .join('') || `<p class="sub">${esc(t('overview.noGenres'))}</p>`}</section>
    <section><h2>${esc(t('overview.sessions'))}</h2>${(d.recent as Any[]).map((h) => `<div class="line"><span>${esc(h.name)}</span><span class="sub">${esc(tn('tracks', h.trackCount))}</span></div>`).join('') || `<p class="sub">${esc(t('overview.noHistory'))}</p>`}</section>
    ${s.unanalysed || s.withoutKey ? `<p class="hint">${esc(t('overview.hint', { unanalysed: s.unanalysed, noKey: s.withoutKey }))}</p>` : ''}`;
}

const MARK: Record<string, string> = { ok: '✓', warn: '!', fail: '✕' };

function updateNotice(u: Any | null | undefined): string {
  if (!u?.available) return '';
  return `<p class="hint update">${esc(t('update', { latest: u.latest, current: u.current }))} <a href="${esc(u.url)}" data-link="${esc(u.url)}">${esc(t('download'))}</a></p>`;
}

function viewSetup(d: Any): string {
  const checks = (d.checks as Any[]) ?? [];
  return `
    <header class="setup-head ${d.ok ? 'good' : 'bad'}"><span class="big" aria-hidden="true">${d.ok ? '✓' : '!'}</span><div><h1>${esc(d.headline)}</h1>
      <p class="sub">${esc(d.ok ? t('setup.okSub') : t('setup.badSub'))}</p></div></header>
    ${d.problem?.fix ? `<p class="hint" role="alert"><b>${esc(t('setup.whatToDo'))}</b> ${esc(d.problem.fix)}</p>` : ''}
    ${updateNotice(d.update)}
    <ul class="checks">${checks
      .map((c) => `<li class="${esc(c.status)}"><span class="mark" aria-hidden="true">${MARK[c.status] ?? ''}</span><span class="sr">${esc(t(`status.${c.status}` as 'status.ok'))}: </span><span><b>${esc(c.label)}</b><span class="sub"> ${esc(c.detail)}</span></span></li>`)
      .join('')}</ul>
    ${d.ok ? '' : `<div class="actions">${d.problem?.action ? `<button class="primary big-btn" data-fix-tool="${esc(d.problem.action.tool)}" data-fix-args="${esc(JSON.stringify(d.problem.action.args ?? {}))}">${esc(d.problem.action.label)}</button>` : ''}<button id="recheck">${esc(t('setup.recheck'))}</button>${demoButton(d.problem, esc)}</div>`}
    <p class="sub foot">${esc(t('setup.foot'))}</p>`;
}

function viewLibraryCheck(d: Any): string {
  return `
    <header class="setup-head ${d.failed ? 'bad' : 'good'}"><span class="big" aria-hidden="true">${d.failed ? '!' : '✓'}</span><div><h1>${esc(d.failed ? t('check.failed', { n: d.failed }) : t('check.ok'))}</h1>
      <p class="sub">${esc(t('check.sub'))}</p></div></header>
    <ul class="checks">${(d.checks as Any[])
      .map((c) => `<li class="${c.status === 'skipped' ? 'warn' : esc(c.status)}"><span class="mark" aria-hidden="true">${c.status === 'skipped' ? '–' : (MARK[c.status] ?? '')}</span><span><b>${esc(c.label)}</b>${c.status === 'skipped' ? `<span class="sub"> ${esc(t('check.skipped'))}</span>` : ''}</span></li>`)
      .join('')}</ul>
    <details><summary>${esc(t('check.see'))}</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(JSON.stringify(d.report, null, 1))}</pre></details>
    ${d.report.rekordbox ? `<div class="actions"><button class="primary big-btn" id="sharecheck" data-url="${esc(d.url)}">${esc(t('check.share'))}</button></div>` : `<p class="hint">${esc(t('check.version'))}</p>`}
    <p class="sub foot">${esc(t('check.foot'))}</p>`;
}

function trackTable(rows: string, head = true): string {
  const th = head
    ? `<thead><tr><th scope="col">#</th><th scope="col">${esc(t('col.track'))}</th><th scope="col">${esc(t('col.bpm'))}</th><th scope="col">${esc(t('col.key'))}</th><th scope="col">${esc(t('col.time'))}</th><th scope="col"><span class="sr">${esc(t('col.rating'))}</span></th><th scope="col"><span class="sr">Preview</span></th></tr></thead>`
    : '';
  return `<table>${th}<tbody>${rows}</tbody></table>`;
}

function viewTracks(d: Any): string {
  const tracks = d.tracks as Any[];
  const reasons = (d.reasons as Record<string, string>) ?? {};
  return `
    ${backButton()}
    <header><h1>${esc(d.title)}</h1><p class="sub">${d.subtitle ? `${esc(d.subtitle)} · ` : ''}${esc(tn('tracks', d.total))}${d.total > tracks.length ? ` · ${esc(t('showing', { n: tracks.length }))}` : ''}</p></header>
    ${d.reorderable ? `<p class="sub tip">${esc(t('playlist.dragTip'))}</p>` : ''}
    ${trackTable(tracks.map((x, i) => trackRow(x, i, reasons[x.id])).join(''))}
    ${d.reorderable && d.orderChanged ? `<div class="actions"><button id="saveorder">${esc(t('playlist.saveOrder'))}</button></div>` : ''}
    ${d.crateId ? `<div class="actions">${d.saved ? `<p class="ok">${esc(t('exported'))} <code>${esc(d.saved)}</code> · ${esc(t('importHow'))}</p>` : `<button id="savecrate">${esc(t('exportCrate'))}</button>`}</div>` : ''}`;
}

const PHRASE_COLORS: Record<string, string> = { Intro: '#5b8def', Verse: '#38b48b', Chorus: '#e9a23b', Bridge: '#a66ee8', Up: '#38b48b', Down: '#5b8def', Outro: '#7a8599' };

function phraseColor(label: string): string {
  return PHRASE_COLORS[label] ?? PHRASE_COLORS[label.split(' ')[0]!] ?? '#888';
}

function viewTrack(d: Any): string {
  const trk = d.track;
  const a = d.analysis;
  const cues = (d.cues as Any[]) ?? [];
  const totalMs = trk.durationSec * 1000 || 1;
  const pct = (ms: number): string => `${Math.max(0, Math.min(100, (ms / totalMs) * 100))}%`;
  const wf = (a?.waveform as number[]) ?? [];
  const bars = wf.length
    ? `<div class="wave" role="img" aria-label="${esc(t('track.wave', { phrases: (a.phrases as Any[]).length, cues: cues.length }))}">${wf.map((h) => `<i style="height:${Math.max(4, h * 100)}%"></i>`).join('')}
        ${(a.phrases as Any[]).map((p) => (p.startMs !== null && p.endMs !== null ? `<span class="phrase" style="left:${pct(p.startMs)};width:calc(${pct(p.endMs)} - ${pct(p.startMs)});background:${phraseColor(p.label)}" title="${esc(p.label)}"></span>` : '')).join('')}
        ${cues.map((c) => `<span class="cue ${c.kind}" style="left:${pct(c.timeMs)}" title="${esc(c.slot ? t('track.hotCue', { n: c.slot }) : t('track.memoryCue'))} ${dur(c.timeMs / 1000)}">${c.slot ?? ''}</span>`).join('')}
      </div>`
    : `<p class="sub">${esc(t('track.noWave'))}</p>`;
  return `
    ${backButton()}
    <header><h1>${esc(trk.title)}</h1><p class="sub">${esc(trk.artist)}${trk.album ? ` · ${esc(trk.album)}` : ''}</p></header>
    <div class="chips">
      <span class="chip">${bpm(trk.bpm)} BPM</span>${keyChip(trk)}<span class="chip">${dur(trk.durationSec)}</span>
      ${trk.genre ? `<span class="chip">${esc(trk.genre)}</span>` : ''}${trk.rating ? `<span class="chip">${stars(trk.rating)}</span>` : ''}
      <span class="chip">${esc(tn('track.plays', trk.playCount))}</span>${(trk.myTags as string[]).map((x) => `<span class="chip tag">${esc(x)}</span>`).join('')}
    </div>
    ${bars}
    <div class="pvbar">${[['cue', '▶ From cue'], ['drop', '▶ The drop'], ['outro', '▶ Outro']].map(([at, l]) => `<button class="pv wide" data-play="${esc(trk.id)}" data-at="${at}">${l}</button>`).join('')}</div><div class="pvslot"></div>
    ${a?.phrases?.length ? `<div class="legend">${[...new Set((a.phrases as Any[]).map((p) => p.label.split(' ')[0]))].map((l) => `<span><i style="background:${phraseColor(l)}"></i>${esc(l)}</span>`).join('')}${a.mood ? `<span class="sub">${esc(t('track.mood', { mood: a.mood }))}</span>` : ''}</div>` : ''}
    <section><h2>${esc(t('track.cues'))}</h2>${cues.map((c) => `<div class="line"><span>${c.slot ? `<b class="slot" aria-label="${esc(t('track.hotCue', { n: c.slot }))}">${c.slot}</b>` : `<b class="slot mem" aria-label="${esc(t('track.memoryCue'))}">M</b>`} ${dur(c.timeMs / 1000)}${c.loopEndMs ? ` → ${dur(c.loopEndMs / 1000)} ${esc(t('track.loop'))}` : ''}</span><span class="sub">${esc(c.comment)}</span></div>`).join('') || `<p class="sub">${esc(t('track.noCues'))}</p>`}</section>
    ${(d.playlists as string[]).length ? `<section><h2>${esc(t('track.inPlaylists'))}</h2><p>${(d.playlists as string[]).map(esc).join(' · ')}</p></section>` : ''}`;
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
      return `<circle cx="${x(i)}" cy="${y(s.energy)}" r="4" fill="${fill}"${bad}><title>${esc(tracks[i]?.title)} · ${esc(t('energy.point', { e: s.energy, t: s.target }))} · ${bpm(tracks[i]?.bpm)} BPM</title></circle>`;
    })
    .join('');
  const grid = [3, 5, 7, 9].map((e) => `<line x1="${pad}" x2="${W - pad}" y1="${y(e)}" y2="${y(e)}" class="grid"/><text x="2" y="${y(e) + 3}" class="axis">${e}</text>`).join('');
  return `<figure class="energy">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('energy.chart', { first: steps[0]!.energy, last: steps[steps.length - 1]!.energy }))}">
      ${grid}
      <polygon points="${area}" class="area"/>
      <polyline points="${target}" class="target"/>
      <polyline points="${actual}" class="actual"/>
      ${dots}
    </svg>
    <figcaption><span><i class="sw actual"></i>${esc(t('energy.energy'))}</span>${d.readOnly ? '' : `<span><i class="sw target"></i>${esc(t('energy.target'))}</span>`}<span class="sub">${Math.round(tracks[0]?.bpm ?? 0)} → ${Math.round(tracks[tracks.length - 1]?.bpm ?? 0)} BPM</span></figcaption>
  </figure>`;
}

function fitBadge(fit: number | undefined): string {
  if (fit === undefined || fit === null) return '';
  const cls = fit >= 75 ? 'good' : fit >= 55 ? 'ok' : 'meh';
  return `<span class="badge ${cls}" title="${esc(t('set.flowTitle'))}">${esc(t('set.flow', { n: fit }))}</span>`;
}

let dragIndex: number | null = null;

function viewSet(d: Any): string {
  const tracks = d.tracks as Any[];
  const steps = (d.steps as Any[]) ?? [];
  const editable = !d.readOnly && !d.saved;
  return `
    ${backButton()}
    <header><h1>${esc(d.name)} ${fitBadge(d.fit)}</h1><p class="sub">${esc(d.subtitle ?? `${tn('tracks', tracks.length)} · ${d.playTime ?? d.summary?.duration ?? ''}${d.shape ? ` · ${d.shape}` : ''}${d.basedOn ? ` · ${t('set.shapedLike', { name: d.basedOn.session })}` : ''}`)}</p></header>
    ${energyChart(d)}
    ${(d.warnings as string[] | undefined)?.length ? `<div class="hint">${(d.warnings as string[]).map(esc).join('<br>')}</div>` : ''}
    ${d.recap ? `<section class="recap"><h2>Recap</h2><ul class="habits">${(d.recap.highlights as string[]).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${d.recap.card ? `<div class="card">${d.recap.card}</div>` : ''}${d.recap.cardFile ? `<p class="ok">Recap card saved: <code>${esc(d.recap.cardFile)}</code></p>` : ''}</section>` : ''}
    ${d.venue ? `<div class="hint venue"><b>${esc(d.venue.name)}</b><ul>${(d.venue.tips as string[]).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${editable ? `<p class="sub tip">${esc(t('set.dragTip'))}</p>` : ''}
    <ol class="set${editable ? ' editable' : ''}">${tracks
      .map((trk, i) => {
        const st = steps[i];
        const tr = d.transitions?.[i];
        return `<li data-id="${esc(trk.id)}" data-i="${i}" tabindex="0" aria-label="${esc(`${i + 1}. ${trk.artist} – ${trk.title}, ${bpm(trk.bpm)} BPM${trk.camelot ? `, ${trk.camelot}` : ''}`)}"${editable ? ' draggable="true"' : ''}>
          ${editable ? '<span class="grip" aria-hidden="true">⋮⋮</span>' : ''}
          <span class="title"><b>${esc(trk.title)}</b><span class="sub"> ${esc(trk.artist)}</span></span>
          ${st ? `<span class="en" title="${esc(t('energy.energy'))} ${st.energy}">${energyBar(st.energy)}</span>` : ''}${keyChip(trk)}<span class="num">${bpm(trk.bpm)}</span>${playButton(trk.id)}
          ${editable ? `<span class="moves"><button class="mv" data-dir="-1" data-i="${i}" title="${esc(t('set.up'))}" aria-label="${esc(`${t('set.up')}: ${trk.title}`)}"${i === 0 ? ' disabled' : ''}>↑</button><button class="mv" data-dir="1" data-i="${i}" title="${esc(t('set.down'))}" aria-label="${esc(`${t('set.down')}: ${trk.title}`)}"${i === tracks.length - 1 ? ' disabled' : ''}>↓</button></span>` : ''}
          ${i < tracks.length - 1 && tr ? `<div class="trans sub${steps[i + 1]?.move === 'clash' ? ' clash' : ''}"><span aria-hidden="true">↓ </span>${esc(tr)}</div>` : ''}</li>`;
      })
      .join('')}</ol>
    <div class="actions">
      ${tracks.length > 1 ? `<button id="mixes">${esc(t('set.planMixes'))}</button>` : ''}
      ${d.readOnly ? '' : d.saved ? `<p class="ok">${esc(t('set.saved'))} <code>${esc(d.saved.playlistFile)}</code></p>` : `<button id="save" class="primary">${esc(t('set.save'))}</button>`}
    </div>`;
}

function energyBar(e: number): string {
  const pct = Math.max(5, Math.min(100, e * 10));
  const hue = 200 - pct * 1.8;
  return `<i class="ebar" aria-hidden="true"><i style="width:${pct}%;background:hsl(${hue} 75% 50%)"></i></i>`;
}

const DIFF: Record<string, 'mix.easy' | 'mix.medium' | 'mix.hard'> = { easy: 'mix.easy', medium: 'mix.medium', hard: 'mix.hard' };

function viewTransitions(d: Any): string {
  const list = d.transitions as Any[];
  return `
    ${backButton()}
    <header><h1>${esc(d.title)}</h1><p class="sub">${esc(tn('mix.count', list.length))} · ${esc(t('mix.tricky', { n: list.filter((x) => x.difficulty === 'hard').length }))}</p></header>
    ${list
      .map(
        (m, i) => `<article class="mix ${esc(m.difficulty)}">
        <div class="mixhead"><span class="n">${i + 1}</span><h3><b>${esc(m.from)}</b> → <b>${esc(m.to)}</b></h3><span class="badge ${m.difficulty === 'easy' ? 'good' : m.difficulty === 'medium' ? 'ok' : 'meh'}">${esc(DIFF[m.difficulty as string] ? t(DIFF[m.difficulty as string]!) : m.difficulty)}</span></div>
        <dl class="mixgrid">
          <dt>${esc(t('mix.start'))}</dt><dd>${esc(m.startMixAt)}</dd>
          <dt>${esc(t('mix.cue'))}</dt><dd>${esc(m.cueNextAt)}</dd>
          <dt>${esc(t('mix.blend'))}</dt><dd>${esc(t('mix.bars', { n: m.blendBars, pitch: m.pitch }))}</dd>
          <dt>${esc(t('mix.keys'))}</dt><dd>${esc(m.keys)}</dd>
        </dl>
        <p>${esc(m.technique)}</p>
        ${(m.tips as string[]).length ? `<ul>${(m.tips as string[]).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${(m.whyItWorks as string[] | undefined)?.length ? `<details class="teach"${list.length === 1 ? ' open' : ''}><summary>Why this mix works</summary><ul>${(m.whyItWorks as string[]).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>` : ''}
      </article>`,
      )
      .join('')}`;
}

function miniEnergy(e: number[]): string {
  if (e.length < 2) return '';
  const pts = e.map((v, i) => `${(i / (e.length - 1)) * 100},${22 - ((v - 1) / 9) * 20}`).join(' ');
  return `<svg class="mini" aria-hidden="true" viewBox="0 0 100 24" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}

function viewGigs(d: Any): string {
  const sessions = d.sessions as Any[];
  const pair = (p: Any): string => `<div class="line"><span>${esc(p.from.title)} → ${esc(p.to.title)}</span><span class="sub">${count(p.times)}×</span></div>`;
  return `
    ${backButton()}
    <header><h1>${esc(t('gigs.title'))}</h1><p class="sub">${esc(t('gigs.sub', { n: sessions.length }))}</p></header>
    ${(d.habits as string[]).length ? `<ul class="habits">${(d.habits as string[]).map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
    <section><h2>${esc(t('overview.sessions'))}</h2>${sessions
      .map((s) => `<div class="gig" data-session="${esc(s.id)}" tabindex="0" role="button"><span><b>${esc(s.date ?? s.name)}</b><span class="sub"> ${esc(t('gigs.line', { n: s.tracks, arc: s.arc, smooth: s.smoothness }))}</span></span>${miniEnergy(s.energy)}</div>`)
      .join('')}</section>
    ${(d.signature as Any[]).length ? `<section><h2>${esc(t('gigs.signature'))}</h2>${(d.signature as Any[]).slice(0, 8).map(pair).join('')}</section>` : ''}
    ${(d.resting as Any[]).length ? `<section><h2>${esc(t('gigs.resting'))}</h2>${trackTable((d.resting as Any[]).slice(0, 8).map((x, i) => trackRow(x.track, i, t('gigs.restingWhy', { n: x.sessions, last: x.last }))).join(''), false)}</section>` : ''}
    ${(d.gems as Any[]).length ? `<section><h2>${esc(t('gigs.gems'))}</h2>${trackTable((d.gems as Any[]).slice(0, 8).map((x, i) => trackRow(x, i)).join(''), false)}</section>` : ''}`;
}

function viewCrates(d: Any): string {
  return `
    ${backButton()}
    <header><h1>${esc(t('crates.title'))}</h1><p class="sub">${esc(t('crates.sub'))}</p></header>
    <div class="crates">${(d.crates as Any[])
      .map(
        (c) => `<button class="crate" data-crate="${esc(c.id)}"><b>${esc(c.name)}</b><span class="sub">${esc(t('crates.line', { n: c.count, e: c.energy }))}</span>${energyBar(c.energy)}<span class="sub small">${esc(c.description)}</span></button>`,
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
  return `<li class="chg ${esc(c.area)}"><span class="ico" aria-hidden="true">${AREA_ICON[c.area] ?? '•'}</span><span class="what"><b>${esc(c.action)}</b> · ${esc(c.target)}<span class="diff">${from}${from && to ? ' → ' : ''}${to}</span></span></li>`;
}

function changeList(changes: Any[]): string {
  const shown = changes.slice(0, 150);
  return `<ul class="changes">${shown.map(changeLine).join('')}</ul>${changes.length > shown.length ? `<p class="sub">${esc(t('changes.more', { n: changes.length - shown.length }))}</p>` : ''}`;
}

function viewChanges(d: Any): string {
  const p = d.plan;
  const n = (p.changes as Any[]).length;
  return `
    <header><h1>${esc(d.title ?? t('changes.title'))}</h1><p class="sub">${esc(tn('changes.sub', n))}</p></header>
    ${(p.warnings as string[]).map((w) => `<p class="hint">${esc(w)}</p>`).join('')}
    ${d.unmatched ? `<p class="hint">${esc(tn('changes.unmatched', d.unmatched))}</p>` : ''}
    ${changeList(p.changes)}
    <div class="actions">${
      n
        ? `${p.rekordboxRunning ? `<p class="hint" role="alert">${esc(t('changes.rbOpen'))}</p>` : ''}<button id="apply" class="primary" data-plan="${esc(p.id)}">${esc(t('changes.apply'))}</button> <span class="sub">${esc(t('changes.backup'))}</span>`
        : `<p class="sub">${esc(t('changes.none'))}</p>`
    }</div>`;
}

function viewApplied(d: Any): string {
  const r = d.record;
  return `
    <header><h1>${esc(t('applied.title'))}</h1><p class="sub">${esc(t('applied.sub', { summary: r.summary }))}</p></header>
    ${changeList(r.changes)}
    <div class="actions"><p class="ok">${esc(t('applied.done'))}</p><button id="undo" data-edit="${esc(r.id)}">${esc(t('applied.undo'))}</button></div>`;
}

function viewUndone(d: Any): string {
  return `
    <header><h1>${esc(t('undone.title'))}</h1><p class="sub">${esc(t('undone.sub'))}</p></header>
    <ul class="changes">${(d.undone as Any[]).map((u) => `<li class="chg"><span class="ico" aria-hidden="true">↶</span><span class="what">${esc(u.summary)}</span></li>`).join('')}</ul>`;
}

async function runAction(btn: HTMLButtonElement, label: string, name: string, args: Record<string, unknown>): Promise<void> {
  btn.disabled = true;
  btn.textContent = label;
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res.structuredContent) render(res.structuredContent as Any, false);
    else {
      const text = (res.content as Any[] | undefined)?.find((c) => c.type === 'text')?.text ?? t('wentWrong');
      btn.insertAdjacentHTML('afterend', `<p class="hint" role="alert">${esc(text)}</p>`);
      btn.disabled = false;
      btn.textContent = t('tryAgain');
    }
  } catch (e) {
    btn.insertAdjacentHTML('afterend', `<p class="hint" role="alert">${esc((e as Error).message)}</p>`);
    btn.disabled = false;
    btn.textContent = t('tryAgain');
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
    case 'share': html = `${backButton()}${viewShare(d, esc)}`; break;
    case 'librarycheck': html = viewLibraryCheck(d); break;
    default: html = easeView(d, easeHost) ?? `<p class="sub">${esc(t('nothing'))}</p>`;
  }
  stopPreview();
  root.innerHTML = html;
  bindRows();
  bindPreviews();
  bindBack();
  announce();
  const h1 = root.querySelector<HTMLElement>('h1');
  if (h1) h1.tabIndex = -1;
  // Moving between views inside the panel: put focus on the new heading.
  if (push || history.length) h1?.focus({ preventScroll: true });
  root.querySelector<HTMLButtonElement>('#sharecheck')?.addEventListener('click', (e) => {
    void app.openLink({ url: (e.currentTarget as HTMLButtonElement).dataset.url! }).catch(() => undefined);
  });
  root.querySelectorAll<HTMLAnchorElement>('a[data-link]').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      void app.openLink({ url: a.dataset.link! }).catch(() => undefined);
    }),
  );
  document.getElementById('recheck')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = t('setup.checking');
    const res = await app.callServerTool({ name: 'check_setup', arguments: {} });
    if (res.structuredContent) render(res.structuredContent as Any, false);
  });
  document.getElementById('apply')?.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    void runAction(btn, t('changes.writing'), 'apply_library_edit', { planId: btn.dataset.plan });
  });
  document.getElementById('undo')?.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    void runAction(btn, t('applied.undoing'), 'undo_library_edit', { editId: btn.dataset.edit });
  });
  bindSet(d);
  bindPlaylistOrder(d);
  bindEase(d, root, easeHost);
  bindShare(d, root, app);
  root.querySelectorAll<HTMLElement>('[data-session]').forEach((el) => {
    const go = (): void => void callAndRender('gig_insights', { session: el.dataset.session! });
    el.addEventListener('click', go);
    el.addEventListener('keydown', (e) => activateOnKey(e, go));
  });
  root.querySelectorAll<HTMLElement>('[data-crate]').forEach((el) => el.addEventListener('click', () => void callAndRender('smart_crates', { crate: el.dataset.crate! })));
  document.getElementById('savecrate')?.addEventListener('click', (e) => {
    (e.currentTarget as HTMLButtonElement).disabled = true;
    void callAndRender('smart_crates', { crate: d.crateId, save: true }, false);
  });
}

async function callAndRender(name: string, args: Any, push = true): Promise<void> {
  busy(true);
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res.structuredContent) render(res.structuredContent as Any, push);
  } finally {
    busy(false);
  }
}

/** Tells screen readers which view just appeared. */
function announce(msg?: string): void {
  if (!announcer) return;
  announcer.textContent = msg ?? root.querySelector('h1')?.textContent ?? '';
}

/** Drag-and-drop (and Alt+arrow) reordering of a playlist; saving goes through the edit preview. */
function bindPlaylistOrder(d: Any): void {
  if (d.view !== 'tracks' || !d.reorderable) return;
  const move = (from: number, to: number): void => {
    const list = [...(d.tracks as Any[])];
    if (to < 0 || to >= list.length || from === to) return;
    const [x] = list.splice(from, 1);
    list.splice(to, 0, x!);
    render({ ...d, tracks: list, orderChanged: true }, false);
    announce(t('set.moved', { title: x?.title ?? '', n: to + 1 }));
    root.querySelectorAll<HTMLElement>('tr[data-id]')[to]?.focus();
  };
  root.querySelectorAll<HTMLTableRowElement>('tr[data-id]').forEach((row, i) => {
    row.draggable = true;
    row.addEventListener('keydown', (e) => {
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
      }
    });
    row.addEventListener('dragstart', (e) => {
      dragIndex = i;
      row.classList.add('dragging');
      e.dataTransfer?.setData('text/plain', row.dataset.id!);
    });
    row.addEventListener('dragend', () => row.classList.remove('dragging'));
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      row.classList.add('over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('over');
      if (dragIndex !== null) move(dragIndex, i);
      dragIndex = null;
    });
  });
  document.getElementById('saveorder')?.addEventListener('click', (e) => {
    void runAction(e.currentTarget as HTMLButtonElement, t('set.saving'), 'edit_library', {
      changes: [{ op: 'reorderPlaylist', playlist: d.playlistId, trackIds: (d.tracks as Any[]).map((x) => x.id) }],
    });
  });
}

function bindSet(d: Any): void {
  if (d.view !== 'set') return;
  const ids = (): string[] => (d.tracks as Any[]).map((t) => t.id);
  const reorder = (from: number, to: number): void => {
    const list = ids();
    if (to < 0 || to >= list.length || from === to) return;
    const [x] = list.splice(from, 1);
    list.splice(to, 0, x!);
    const moved = (d.tracks as Any[])[from];
    void callAndRender('build_set', { name: d.name, trackIds: list }, false).then(() => {
      if (current) Object.assign(current, { basedOn: d.basedOn, shape: 'edited' });
      announce(t('set.moved', { title: moved?.title ?? '', n: to + 1 }));
      // keep keyboard focus on the moved track's arrow so it can be moved again
      root.querySelector<HTMLButtonElement>(`button.mv[data-i="${to}"][data-dir="${to > from ? 1 : -1}"]:not([disabled])`)?.focus()
        ?? root.querySelector<HTMLElement>(`li[data-i="${to}"]`)?.focus();
    });
  };
  root.querySelectorAll<HTMLElement>('ol.set li[data-id]').forEach((li) => {
    li.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      void openTrack(li.dataset.id!);
    });
    li.addEventListener('keydown', (e) => {
      if (e.target !== li) return;
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && li.draggable) {
        e.preventDefault();
        const i = Number(li.dataset.i);
        reorder(i, i + (e.key === 'ArrowUp' ? -1 : 1));
      } else activateOnKey(e, () => void openTrack(li.dataset.id!));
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

  document.getElementById('save')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    btn.textContent = t('set.saving');
    await callAndRender('build_set', { name: d.name, trackIds: ids(), save: true }, false);
  });
}

let current: Any | null = null;
const easeHost: EaseHost = { app, render: (d, push) => render(d, push), busy, esc };

app.ontoolresult = (result) => {
  const sc = (result as Any).structuredContent;
  history = [];
  current = null;
  if (sc) render(sc, false);
};

function applyLocale(locale: string | undefined): void {
  if (!locale) return;
  const next = pickLang(locale);
  if (next === currentLang()) return;
  setLang(next);
  document.documentElement.lang = next;
  applyTheme(document.documentElement.classList.contains('booth') ? 'booth' : 'auto');
  if (current) render(current, false);
}

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  applyLocale(ctx.locale);
};

applyLocale(navigator.language);
applyTheme('auto');
root.innerHTML = `<p class="sub">${esc(t('loading'))}</p>`;
await app.connect();
const ctx = app.getHostContext();
applyLocale(ctx?.locale);
if (ctx?.theme) applyDocumentTheme(ctx.theme);
if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
void initTheme(easeHost);
