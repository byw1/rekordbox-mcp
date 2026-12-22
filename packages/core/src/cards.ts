/**
 * Building blocks for shareable images. Cards are plain SVG strings, so they
 * need no image library, look sharp at any size, and can be turned into PNGs
 * by any browser (see renderCardPage). Styling is inline on purpose: several
 * cards can sit on one page without their styles or gradients mixing.
 */

export const CARD_W = 1080;
export const CARD_H = 1350;
/** Instagram / TikTok story size */
export const STORY_H = 1920;

const FONT = "-apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, 'Hiragino Sans', 'Noto Sans CJK JP', 'Noto Sans', sans-serif";

export interface CardPalette {
  from: string;
  to: string;
  ink: string;
  soft: string;
  accent: string;
}

export interface ShareCard {
  /** Short file-friendly name, e.g. "top-tracks" */
  id: string;
  title: string;
  svg: string;
}

/** Escapes text for SVG/HTML and drops control characters, which would make the whole image unreadable. */
export function escapeXml(s: unknown): string {
  return String(s ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Rough width of a bold sans-serif string in ems. Wide scripts and emoji count as one em. */
export function textEms(s: string): number {
  let w = 0;
  for (const c of s) {
    const p = c.codePointAt(0)!;
    if (p >= 0x1100 && !(p >= 0x1e00 && p < 0x2e80)) w += 1;
    else if (/[iljtfrI.,:;'|!()[\] ]/.test(c)) w += 0.34;
    else if (/[mwMW@%&]/.test(c)) w += 0.92;
    else if (/[A-Z0-9]/.test(c)) w += 0.68;
    else w += 0.58;
  }
  return w;
}

/** Shrinks text to fit a width, then shortens it with "…" when it still doesn't. */
export function fitText(s: string, size: number, width: number, min = size * 0.7): { text: string; size: number } {
  const ems = textEms(s);
  if (ems * size <= width) return { text: s, size };
  const shrunk = Math.max(min, width / ems);
  if (ems * shrunk <= width + 1) return { text: s, size: Math.floor(shrunk) };
  const chars = Array.from(s);
  while (chars.length > 1 && textEms(`${chars.join('')}…`) * shrunk > width) chars.pop();
  return { text: `${chars.join('').trimEnd()}…`, size: Math.floor(shrunk) };
}

/** Breaks text into lines that fit a width. */
export function wrapText(s: string, size: number, width: number, maxLines = 4): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of s.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && textEms(next) * size > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) return [...lines.slice(0, maxLines - 1), fitText(lines.slice(maxLines - 1).join(' '), size, width, size).text];
  return lines;
}

export interface TextOptions {
  size: number;
  fill?: string;
  weight?: number;
  /** Letter spacing in px */
  spacing?: number;
  anchor?: 'start' | 'middle' | 'end';
  opacity?: number;
  /** Shrink or shorten to this width */
  width?: number;
}

export function text(x: number, y: number, s: string, o: TextOptions): string {
  // Heavy weights run wider than the estimate, which is for a normal bold.
  const f = o.width ? fitText(s, o.size, (o.width - (o.spacing ?? 0) * Array.from(s).length) / ((o.weight ?? 700) >= 800 ? 1.08 : 1)) : { text: s, size: o.size };
  return `<text x="${r(x)}" y="${r(y)}" font-family="${FONT}" font-size="${f.size}" font-weight="${o.weight ?? 700}" fill="${o.fill ?? '#fff'}"${o.spacing ? ` letter-spacing="${o.spacing}"` : ''}${o.anchor && o.anchor !== 'start' ? ` text-anchor="${o.anchor}"` : ''}${o.opacity !== undefined ? ` opacity="${o.opacity}"` : ''}>${escapeXml(f.text)}</text>`;
}

const r = (v: number): number => Math.round(v * 10) / 10;

export function rect(x: number, y: number, w: number, h: number, fill: string, radius = 0, opacity = 1): string {
  return `<rect x="${r(x)}" y="${r(y)}" width="${r(Math.max(0, w))}" height="${r(h)}" rx="${radius}" fill="${fill}"${opacity < 1 ? ` opacity="${opacity}"` : ''}/>`;
}

/** An energy (1–10) curve inside a box, with a soft fill below it. */
export function energyCurve(energy: readonly number[], box: { x: number; y: number; w: number; h: number }, stroke: string, id: string): string {
  const e = energy.length > 1 ? energy : [energy[0] ?? 5, energy[0] ?? 5];
  const pt = (v: number, i: number): [number, number] => [box.x + (i / (e.length - 1)) * box.w, box.y + box.h - ((Math.min(10, Math.max(1, v)) - 1) / 9) * box.h];
  const p = e.map(pt);
  let d = `M${r(p[0]![0])},${r(p[0]![1])}`;
  for (let i = 1; i < p.length; i++) {
    const [x0, y0] = p[i - 1]!;
    const [x1, y1] = p[i]!;
    const mx = r((x0 + x1) / 2);
    d += ` C${mx},${r(y0)} ${mx},${r(y1)} ${r(x1)},${r(y1)}`;
  }
  const floor = r(box.y + box.h);
  return `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${stroke}" stop-opacity="0.45"/><stop offset="1" stop-color="${stroke}" stop-opacity="0"/></linearGradient></defs>
<path d="${d} L${r(box.x + box.w)},${floor} L${r(box.x)},${floor} Z" fill="url(#${id})"/><path d="${d}" fill="none" stroke="${stroke}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`;
}

/** Wraps a card body in a gradient background with the project credit at the bottom. */
export function cardFrame(id: string, title: string, p: CardPalette, body: string, opts: { story?: boolean; footer?: string } = {}): string {
  const H = opts.story ? STORY_H : CARD_H;
  const dy = (H - CARD_H) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${H}" viewBox="0 0 ${CARD_W} ${H}" role="img" aria-label="${escapeXml(title)}">
<defs><linearGradient id="${id}-bg" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="${p.from}"/><stop offset="1" stop-color="${p.to}"/></linearGradient></defs>
<rect width="${CARD_W}" height="${H}" fill="url(#${id}-bg)"/>
<g transform="translate(0,${dy})">
${body}
${opts.footer ? text(80, 1282, opts.footer, { size: 26, weight: 600, fill: p.soft, width: 460 }) : ''}
${text(1000, 1282, 'Rekordbox Companion', { size: 26, weight: 600, fill: p.soft, anchor: 'end' })}
</g>
</svg>
`;
}

/**
 * A page that shows cards with a "Save as PNG" button under each. Social apps
 * don't take SVG, and the browser is the one image converter everybody has.
 * Works offline, straight from the file.
 */
export function renderCardPage(title: string, cards: readonly ShareCard[]): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeXml(title)}</title>
<style>
body{margin:0;background:#111113;color:#f4f2ee;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
header{padding:28px 24px 4px;max-width:1240px;margin:auto}h1{margin:0;font-size:26px}p{margin:6px 0 0;color:#aaa6a0}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:24px;padding:24px;max-width:1240px;margin:auto}
figure{margin:0}figure svg{width:100%;height:auto;display:block;border-radius:14px}
button{font:inherit;font-weight:600;border:0;border-radius:10px;padding:11px 16px;background:#ff5a36;color:#1a0a05;cursor:pointer;min-height:44px}
figure button{width:100%;margin-top:10px;background:#2a2a2e;color:#f4f2ee}button:focus-visible{outline:3px solid #fff;outline-offset:2px}header button{margin-top:14px}
</style></head><body>
<header><h1>${escapeXml(title)}</h1><p>Save the images, then post them. Nothing here is uploaded anywhere.</p>${cards.length > 1 ? '<button id="all">Save all as PNG</button>' : ''}<p id="msg" role="status"></p></header>
<main>${cards.map((c) => `<figure data-name="${escapeXml(c.id)}">${c.svg}<button>Save “${escapeXml(c.title)}”</button></figure>`).join('\n')}</main>
<script>${SAVE_PNG_JS}
const figs=[...document.querySelectorAll('figure')];const msg=document.getElementById('msg');
const save=async f=>{try{await savePng(f.querySelector('svg'),f.dataset.name)}catch(e){msg.textContent='This browser could not make the image. Try Chrome, Edge, Firefox or Safari, or take a screenshot.'}};
figs.forEach(f=>f.querySelector('button').onclick=()=>save(f));
const all=document.getElementById('all');if(all)all.onclick=async()=>{for(const f of figs){await save(f);await new Promise(r=>setTimeout(r,400))}};
</script></body></html>
`;
}

/** Browser code: draws an <svg> element to a canvas and downloads it as a PNG. */
export const SAVE_PNG_JS = `
function savePng(svg,name){return new Promise((ok,no)=>{
const img=new Image();img.onload=()=>{const c=document.createElement('canvas');c.width=svg.viewBox.baseVal.width;c.height=svg.viewBox.baseVal.height;
c.getContext('2d').drawImage(img,0,0,c.width,c.height);c.toBlob(b=>{if(!b)return no();const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=name+'.png';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);ok()},'image/png')};
img.onerror=no;img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg))})}`;
