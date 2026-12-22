/**
 * A page for one set: energy curve, tracklist with times, and a link to the
 * recording. One HTML file with nothing to load, so it can go on any web host,
 * and a matching image for places that only take pictures.
 */
import { CARD_W, cardFrame, energyCurve, escapeXml, rect, SAVE_PNG_JS, text, type CardPalette, type ShareCard } from './cards.js';
import { clockTime, entryName, type Tracklist } from './tracklist.js';

export interface SetPageTrack {
  bpm: number;
  camelot: string | null;
  energy: number;
}

export interface SetPageData {
  title: string;
  djName?: string;
  venue?: string;
  /** YYYY-MM-DD */
  date?: string;
  description?: string;
  /** Link to the recording */
  link?: string;
  list: Tracklist;
  /** Same order and length as list.entries */
  tracks: SetPageTrack[];
  /** Total length, for the header */
  lengthSec: number;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function niceDate(d: string | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? '');
  return m && MONTHS[Number(m[2]) - 1] ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : (d ?? '');
}

function hue(camelot: string | null): number | null {
  const n = Number.parseInt(camelot ?? '', 10);
  return Number.isNaN(n) ? null : ((n - 1) * 30 + 90) % 360;
}

/** Only web links; anything else (javascript:, file:) is dropped. */
export function webLink(link: string | undefined): URL | null {
  try {
    const u = new URL(link ?? '');
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

/** A link that starts the recording at a given second, where the site supports it (YouTube). */
export function linkAt(link: string | undefined, sec: number): string | null {
  const u = webLink(link);
  if (!u) return null;
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  if (host !== 'youtube.com' && host !== 'youtu.be') return null;
  u.searchParams.set('t', `${Math.round(sec)}s`);
  return u.href;
}

function siteName(u: URL): string {
  const host = u.hostname.replace(/^(www|m|on)\./, '');
  const known: Record<string, string> = { 'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'mixcloud.com': 'Mixcloud', 'soundcloud.com': 'SoundCloud' };
  return known[host] ?? host;
}

function bpmRange(d: SetPageData): string {
  const b = d.tracks.map((t) => t.bpm).filter((x) => x > 0).map(Math.round);
  if (!b.length) return '';
  const lo = Math.min(...b);
  const hi = Math.max(...b);
  return lo === hi ? `${lo} BPM` : `${lo}–${hi} BPM`;
}

const lengthText = (sec: number): string => {
  const m = Math.max(1, Math.round(sec / 60));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m} min`;
};

function facts(d: SetPageData): string[] {
  return [`${d.list.entries.length} tracks`, lengthText(d.lengthSec), bpmRange(d)].filter(Boolean);
}

const PALETTE: CardPalette = { from: '#2a1030', to: '#0b0710', ink: '#ffffff', soft: '#c0aac8', accent: '#ff7a4d' };

/** Image of the set: curve plus as many tracks as fit. */
export function setCard(d: SetPageData, opts: { story?: boolean } = {}): ShareCard {
  const p = PALETTE;
  const all = d.list.entries;
  const cols = all.length > 12 ? 2 : 1;
  const perCol = cols === 1 ? 12 : 10;
  const shown = all.slice(0, cols * perCol);
  const left = all.length - shown.length;
  if (left) shown.pop();
  const colW = cols === 1 ? 920 : 445;
  const body = [
    text(80, 128, [d.djName, d.venue, niceDate(d.date)].filter(Boolean).join(' · ') || 'My set', { size: 34, weight: 700, fill: p.soft, width: 920 }),
    text(80, 222, d.title, { size: 88, weight: 900, width: 920 }),
    text(80, 284, facts(d).join(' · '), { size: 36, weight: 600, fill: p.accent }),
    energyCurve(d.tracks.map((t) => t.energy), { x: 80, y: 330, w: CARD_W - 160, h: 210 }, p.accent, 'set-e'),
    ...[...shown.map((e) => ({ time: clockTime(e.startSec), top: e.hidden ? 'ID' : e.title, sub: e.hidden ? 'ID' : e.artist })), ...(left ? [{ time: '', top: `and ${left + 1} more`, sub: '' }] : [])].map((e, i) => {
      const x = 80 + Math.floor(i / perCol) * 475;
      const y = 600 + (i % perCol) * (cols === 1 ? 52 : 62);
      return cols === 1
        ? text(x, y + 30, e.time, { size: 28, weight: 600, fill: p.accent }) + text(x + 130, y + 30, e.sub ? `${e.sub} – ${e.top}` : e.top, { size: 32, weight: 700, width: colW - 130 })
        : text(x, y + 26, e.top, { size: 30, weight: 700, width: colW }) + text(x, y + 51, e.sub, { size: 23, weight: 500, fill: p.soft, width: colW });
    }),
    rect(80, 1240, 920, 2, '#ffffff', 0, 0.15),
  ].join('\n');
  return { id: 'set', title: d.title, svg: cardFrame('set', d.title, p, body, { story: opts.story, footer: d.djName }) };
}

/** The web page. Opened from disk it also offers "Save image"; once hosted, visitors just see the set. */
export function renderSetPage(d: SetPageData, card: ShareCard = setCard(d)): string {
  const e = escapeXml;
  const url = webLink(d.link);
  const who = [d.djName, d.venue, niceDate(d.date)].filter(Boolean).join(' · ');
  const summary = d.description || `${facts(d).join(', ')}. ${d.list.entries.slice(0, 3).map(entryName).join(', ')} and more.`;
  const n = d.list.entries.length;
  const W = 1000;
  const H = 220;
  const curve = energyCurve(d.tracks.map((t) => t.energy), { x: 8, y: 12, w: W - 16, h: H - 24 }, '#ff7a4d', 'page-e');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(d.title)}${d.djName ? ` by ${e(d.djName)}` : ''}</title>
<meta name="description" content="${e(summary)}"><meta property="og:type" content="website"><meta property="og:title" content="${e(d.title)}${d.djName ? ` by ${e(d.djName)}` : ''}"><meta property="og:description" content="${e(summary)}"><meta name="twitter:card" content="summary">
<style>
:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;background:#120a16;color:#f7f1f8;font:17px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main,#tools{max-width:820px;margin:auto;padding:48px 22px 24px}
#tools{padding:16px 22px 0;display:none;gap:10px;align-items:center;flex-wrap:wrap;color:#c0aac8;font-size:15px}.local #tools{display:flex}
h1{font-size:clamp(34px,8vw,64px);line-height:1.04;margin:6px 0 10px;letter-spacing:-.02em;overflow-wrap:anywhere;text-wrap:balance}
.who,.facts{margin:0;color:#c0aac8}.facts{color:#ff9470;font-weight:650}.about{max-width:60ch;margin:18px 0 0}
.go{display:inline-block;margin-top:22px;background:#ff7a4d;color:#1d0a03;font-weight:700;text-decoration:none;padding:13px 22px;border-radius:12px}
.curve{width:100%;height:auto;display:block;margin:34px 0 4px}.cap{margin:0 0 30px;font-size:14px;color:#c0aac8}
ol{list-style:none;margin:0;padding:0}li{display:grid;grid-template-columns:72px 1fr auto;gap:14px;align-items:baseline;padding:12px 0;border-top:1px solid #38273f}
time,li a.t{color:#ff9470;font-variant-numeric:tabular-nums;font-weight:600}li a.t{text-decoration:none}li a.t:hover{text-decoration:underline}
li b{display:block;font-weight:650;overflow-wrap:anywhere}li span{color:#c0aac8;font-size:15px}
.k{font-size:14px;white-space:nowrap;font-variant-numeric:tabular-nums}.k i{font-style:normal;font-weight:700;padding:2px 8px;border-radius:99px;background:hsl(var(--h) 60% 28%);color:#fff;margin-left:8px}
button{font:inherit;font-weight:600;border:0;border-radius:10px;padding:10px 15px;background:#38273f;color:#fff;cursor:pointer;min-height:44px}
:focus-visible{outline:3px solid #fff;outline-offset:2px}footer{max-width:820px;margin:auto;padding:20px 22px 50px;font-size:14px;color:#a893b0}footer a{color:inherit}
@media(max-width:520px){li{grid-template-columns:58px 1fr}.k{grid-column:2}.k i:first-child{margin-left:0}}
</style></head><body>
<div id="tools"><button id="img">Save image</button><button id="copy">Copy tracklist</button><span id="msg" role="status">Only you see these buttons. They disappear once the page is online.</span></div>
<main>
${who ? `<p class="who">${e(who)}</p>` : ''}
<h1>${e(d.title)}</h1>
<p class="facts">${e(facts(d).join(' · '))}</p>
${d.description ? `<p class="about">${e(d.description)}</p>` : ''}
${url ? `<a class="go" href="${e(url.href)}" rel="noopener">Listen on ${e(siteName(url))}</a>` : ''}
<svg class="curve" viewBox="0 0 ${W} ${H}" role="img" aria-label="Energy through the set, from ${Math.min(...d.tracks.map((t) => t.energy))} to ${Math.max(...d.tracks.map((t) => t.energy))} out of 10">${curve}</svg>
<p class="cap">Energy from first track to last</p>
<ol>${d.list.entries
    .map((x, i) => {
      const t = d.tracks[i]!;
      const at = linkAt(d.link, x.startSec);
      const clock = clockTime(x.startSec);
      const h = hue(t.camelot);
      return `<li>${at ? `<a class="t" href="${e(at)}" rel="noopener">${clock}</a>` : `<time>${clock}</time>`}<div><b>${e(x.hidden ? 'ID' : x.title)}</b><span>${e(x.hidden ? 'ID' : x.artist)}</span></div>${x.hidden ? '' : `<div class="k">${t.bpm ? `${Math.round(t.bpm)}` : ''}${t.camelot ? `<i style="--h:${h}">${e(t.camelot)}</i>` : ''}</div>`}</li>`;
    })
    .join('\n')}</ol>
</main>
<footer>${n} tracks${d.list.timing === 'history' ? '' : ', times are approximate'}. Made with <a href="https://github.com/byw1/rekordbox-mcp" rel="noopener">Rekordbox Companion</a>.</footer>
<template id="card">${card.svg}</template>
<script>
if(location.protocol==='file:'){document.body.classList.add('local');${SAVE_PNG_JS}
const msg=document.getElementById('msg');
document.getElementById('img').onclick=()=>savePng(document.getElementById('card').content.querySelector('svg'),'set').catch(()=>{msg.textContent='This browser could not make the image. Try another one.'});
document.getElementById('copy').onclick=async()=>{const s=[...document.querySelectorAll('li')].map(l=>l.children[0].textContent+' '+[l.querySelector('span').textContent,l.querySelector('b').textContent].filter(Boolean).join(' - ')).join('\\n');
try{await navigator.clipboard.writeText(s);msg.textContent='Copied.'}catch{const a=document.createElement('textarea');a.value=s;document.body.append(a);a.select();msg.textContent=document.execCommand('copy')?'Copied.':'Could not copy. Select the list and copy it by hand.';a.remove()}}}
</script></body></html>
`;
}
