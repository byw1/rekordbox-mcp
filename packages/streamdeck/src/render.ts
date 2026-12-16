/** Draws Stream Deck key faces as SVG (144×144, crisp on every model). */

export interface KeyFace {
  /** Small label at the top, e.g. "LAST PLAYED" */
  label: string;
  /** Big number, e.g. BPM */
  big?: string;
  /** Camelot key code, coloured like the Camelot wheel */
  camelot?: string | null;
  /** Track title (wrapped to two lines) */
  title?: string;
  /** Artist or extra line */
  sub?: string;
  /** Progress 0–1 shown as a bar at the bottom */
  progress?: number;
  /** Dim the face (e.g. nothing to show) */
  muted?: boolean;
  /** Small tag in the top-right corner, e.g. a mix mode */
  badge?: string;
  /** Overrides the accent colour (progress bar, badge, big text tint) */
  accent?: string;
  /** Coloured frame around the key, e.g. amber when a mix is coming up */
  frame?: string;
  /** Fill the whole key with the frame colour (used to flash "mix now") */
  flash?: boolean;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]!);

export function camelotHue(code: string | null | undefined): number | null {
  const m = code ? /^(\d{1,2})([AB])$/.exec(code) : null;
  return m ? ((Number(m[1]) - 1) * 30 + 90) % 360 : null;
}

// Full-width characters (Japanese, Chinese, Korean) take about two Latin widths.
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

/** Display width in Latin-character units. */
export function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += WIDE.test(ch) ? 2 : 1;
  return w;
}

function cut(s: string, width: number): string {
  let out = '';
  for (const ch of s) {
    if (textWidth(out + ch) > width - 1) break;
    out += ch;
  }
  return out.trimEnd() + '…';
}

/**
 * Splits text into at most `lines` lines of about `width` Latin characters.
 * Breaks at spaces, and between any two full-width characters (CJK has no spaces).
 */
export function wrap(text: string, width: number, lines: number): string[] {
  // Tokens are Latin runs or single wide characters; `space` marks the start of a word.
  const tokens: Array<{ s: string; space: boolean }> = [];
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    let run = '';
    let space = true;
    const push = (x: string): void => {
      tokens.push({ s: x, space });
      space = false;
    };
    for (const ch of word) {
      if (WIDE.test(ch)) {
        if (run) push(run);
        run = '';
        push(ch);
      } else run += ch;
    }
    if (run) push(run);
  }
  const out: string[] = [];
  let cur = '';
  let used = 0;
  for (const tok of tokens) {
    const next = cur + (cur && tok.space ? ' ' : '') + tok.s;
    if (!cur || textWidth(next) <= width) {
      cur = next;
    } else {
      out.push(cur);
      if (out.length === lines) {
        cur = '';
        break;
      }
      cur = tok.s;
    }
    used++;
  }
  if (cur && out.length < lines) out.push(cur);
  const fitted = out.map((l) => (textWidth(l) > width ? cut(l, width) : l));
  if (used < tokens.length && fitted.length) {
    const last = fitted[fitted.length - 1]!;
    if (!last.endsWith('…')) fitted[fitted.length - 1] = textWidth(last) > width - 1 ? cut(last, width) : last + '…';
  }
  return fitted;
}

export function renderKey(face: KeyFace): string {
  const hue = camelotHue(face.camelot);
  const accent = face.accent ?? (hue === null ? '#ff5a36' : `hsl(${hue} 75% 55%)`);
  const parts: string[] = [];
  parts.push(`<rect width="144" height="144" fill="#121216"/>`);
  if (hue !== null) parts.push(`<rect width="144" height="144" fill="hsl(${hue} 70% 45%)" opacity="0.18"/>`);
  if (face.frame && face.flash) parts.push(`<rect width="144" height="144" fill="${face.frame}" opacity="0.45"/>`);
  if (face.frame) parts.push(`<rect x="3" y="3" width="138" height="138" rx="10" fill="none" stroke="${face.frame}" stroke-width="6"/>`);
  parts.push(`<text x="10" y="22" font-size="13" font-weight="700" letter-spacing="1" fill="#8a8f98">${esc(face.label.toUpperCase())}</text>`);
  if (face.badge) parts.push(`<text x="134" y="22" font-size="12" font-weight="700" text-anchor="end" fill="${accent}">${esc(face.badge)}</text>`);
  if (face.big) {
    const size = face.big.length > 4 ? 30 : 38; // keep clear of the key chip
    parts.push(`<text x="10" y="62" font-size="${size}" font-weight="800" fill="${face.muted ? '#80858f' : '#ffffff'}">${esc(face.big)}</text>`);
  }
  // Key chip sits beside the big number, or on its own line when there is none.
  const chipX = face.big ? 94 : 10;
  if (face.camelot) {
    parts.push(`<rect x="${chipX}" y="34" width="42" height="28" rx="14" fill="${chipFill(hue)}"/>`);
    parts.push(`<text x="${chipX + 21}" y="54" font-size="16" font-weight="800" text-anchor="middle" fill="#0b0b0e">${esc(face.camelot)}</text>`);
  }
  const titleLines = face.title ? wrap(face.title, 15, face.sub ? 2 : 3) : [];
  let y = face.big || face.camelot ? 88 : 52;
  for (const line of titleLines) {
    parts.push(`<text x="10" y="${y}" font-size="17" font-weight="700" fill="${face.muted ? '#80858f' : '#ffffff'}">${esc(line)}</text>`);
    y += 20;
  }
  if (face.sub) {
    parts.push(`<text x="10" y="${Math.min(y, 128)}" font-size="14" fill="#a6abb4">${esc(wrap(face.sub, 17, 1)[0] ?? '')}</text>`);
  }
  if (face.progress !== undefined) {
    const w = Math.round(124 * Math.min(1, Math.max(0, face.progress)));
    parts.push(`<rect x="10" y="134" width="124" height="4" rx="2" fill="#2a2a31"/><rect x="10" y="134" width="${w}" height="4" rx="2" fill="${accent}"/>`);
  }
  return svgUrl(144, 144, parts);
}

/** Key-chip fill: light enough that the dark key text reaches 4.5:1 contrast on every Camelot colour. */
export function chipFill(hue: number | null): string {
  return hue === null ? '#ff7a5c' : `hsl(${hue} 75% 70%)`;
}

const FONT = `-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif`;

function svgUrl(w: number, h: number, parts: string[], base64 = false): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="${FONT}">${parts.join('')}</svg>`;
  // Touch strip pixmaps want base64; keys take the smaller URL-encoded form.
  return base64 ? `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` : `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;
}

function arc(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const p = (r: number, a: number) => `${(cx + r * Math.sin(a)).toFixed(2)} ${(cy - r * Math.cos(a)).toFixed(2)}`;
  return `M${p(r1, a0)} A${r1} ${r1} 0 0 1 ${p(r1, a1)} L${p(r0, a1)} A${r0} ${r0} 0 0 0 ${p(r0, a0)} Z`;
}

/**
 * A Camelot wheel key: the current key lit up, keys that mix well glowing,
 * everything else dark. Outer ring = major (B), inner = minor (A).
 */
export function renderWheel(camelot: string | null, label = 'Key'): string {
  const m = camelot ? /^(\d{1,2})([AB])$/.exec(camelot) : null;
  const n = m ? Number(m[1]) : 0;
  const letter = m?.[2] ?? '';
  const wrap12 = (x: number) => ((((x - 1) % 12) + 12) % 12) + 1;
  const good = (num: number, l: string): 'cur' | 'ok' | 'boost' | null => {
    if (!m) return null;
    if (num === n && l === letter) return 'cur';
    if (l === letter && (num === wrap12(n + 1) || num === wrap12(n - 1))) return 'ok';
    if (num === n) return 'ok';
    if (l === letter && (num === wrap12(n + 2) || num === wrap12(n + 7))) return 'boost';
    return null;
  };
  const parts: string[] = [`<rect width="144" height="144" fill="#121216"/>`];
  const cx = 72, cy = 84;
  for (let i = 1; i <= 12; i++) {
    const a0 = ((i - 1) / 12) * Math.PI * 2 - Math.PI / 12 + 0.02;
    const a1 = a0 + (Math.PI * 2) / 12 - 0.04;
    const hue = ((i - 1) * 30 + 90) % 360;
    for (const [l, r0, r1] of [['B', 40, 57], ['A', 23, 39]] as const) {
      const g = good(i, l);
      const fill = g === 'cur' ? `hsl(${hue} 85% 60%)` : g === 'ok' ? `hsl(${hue} 70% 45%)` : g === 'boost' ? `hsl(${hue} 45% 28%)` : `hsl(${hue} 25% 18%)`;
      parts.push(`<path d="${arc(cx, cy, r0, r1, a0, a1)}" fill="${fill}"${g === 'cur' ? ' stroke="#fff" stroke-width="2"' : ''}/>`);
    }
  }
  parts.push(`<circle cx="${cx}" cy="${cy}" r="22" fill="#121216"/>`);
  parts.push(`<text x="${cx}" y="${cy + 7}" font-size="${camelot && camelot.length > 2 ? 18 : 21}" font-weight="800" text-anchor="middle" fill="${m ? '#fff' : '#80858f'}">${esc(camelot ?? '–')}</text>`);
  parts.push(`<text x="8" y="16" font-size="12" font-weight="700" letter-spacing="1" fill="#8a8f98">${esc(label.toUpperCase())}</text>`);
  return svgUrl(144, 144, parts);
}

export interface StripFace {
  /** Small label top-left, e.g. "MIX · ENERGY UP" */
  label: string;
  /** Position text top-right, e.g. "2/8" */
  index?: string;
  title?: string;
  sub?: string;
  bpm?: string;
  camelot?: string | null;
  /** 0–1 bar along the bottom */
  progress?: number;
  muted?: boolean;
}

/** Stream Deck + touch strip segment, 200×100. */
export function renderStrip(f: StripFace): string {
  const hue = camelotHue(f.camelot);
  const accent = hue === null ? '#ff5a36' : `hsl(${hue} 75% 55%)`;
  const parts: string[] = [`<rect width="200" height="100" fill="#121216"/>`];
  if (hue !== null) parts.push(`<rect width="200" height="100" fill="hsl(${hue} 70% 45%)" opacity="0.18"/>`);
  parts.push(`<text x="8" y="16" font-size="11" font-weight="700" letter-spacing="1" fill="#8a8f98">${esc(f.label.toUpperCase())}</text>`);
  if (f.index) parts.push(`<text x="192" y="16" font-size="11" font-weight="700" text-anchor="end" fill="#8a8f98">${esc(f.index)}</text>`);
  const fg = f.muted ? '#80858f' : '#ffffff';
  if (f.bpm) parts.push(`<text x="8" y="47" font-size="26" font-weight="800" fill="${fg}">${esc(f.bpm)}</text>`);
  if (f.camelot) {
    parts.push(`<rect x="${f.bpm ? 70 : 8}" y="26" width="40" height="24" rx="12" fill="${chipFill(hue)}"/>`);
    parts.push(`<text x="${f.bpm ? 90 : 28}" y="43" font-size="14" font-weight="800" text-anchor="middle" fill="#0b0b0e">${esc(f.camelot)}</text>`);
  }
  const top = f.bpm || f.camelot ? 70 : 44;
  if (f.title) parts.push(`<text x="8" y="${top}" font-size="15" font-weight="700" fill="${fg}">${esc(wrap(f.title, 22, 1)[0] ?? '')}</text>`);
  if (f.sub) parts.push(`<text x="8" y="${top + 17}" font-size="12" fill="#a6abb4">${esc(wrap(f.sub, 27, 1)[0] ?? '')}</text>`);
  if (f.progress !== undefined) {
    const w = Math.round(184 * Math.min(1, Math.max(0, f.progress)));
    parts.push(`<rect x="8" y="94" width="184" height="3" rx="1.5" fill="#2a2a31"/><rect x="8" y="94" width="${w}" height="3" rx="1.5" fill="${accent}"/>`);
  }
  return svgUrl(200, 100, parts, true);
}

export interface TimelineFace {
  label: string;
  index?: string;
  /** One bar per track: height 0–1 and Camelot code for its colour */
  bars: Array<{ height: number; camelot: string | null }>;
  /** Index of the track playing now */
  current: number;
  /** Index under the cursor (where the dial points) */
  cursor: number;
  /** 0–1 through the current track, drawn inside its bar */
  trackProgress?: number;
  title?: string;
  sub?: string;
  /** Colour of the "now" marker, e.g. amber when a mix is due */
  nowColour?: string;
}

/**
 * Stream Deck + touch strip: the whole set as a bar chart of energy, played
 * tracks dimmed, the current track marked and a cursor you move with the dial.
 */
export function renderTimeline(f: TimelineFace): string {
  const parts: string[] = [`<rect width="200" height="100" fill="#121216"/>`];
  parts.push(`<text x="8" y="14" font-size="11" font-weight="700" letter-spacing="1" fill="#8a8f98">${esc(f.label.toUpperCase())}</text>`);
  if (f.index) parts.push(`<text x="192" y="14" font-size="11" font-weight="700" text-anchor="end" fill="#8a8f98">${esc(f.index)}</text>`);
  const n = f.bars.length;
  const x0 = 8, w = 184, top = 20, base = 60;
  if (n) {
    const slot = w / n;
    const bw = Math.max(1, slot - (slot > 4 ? 1.5 : 0.5));
    f.bars.forEach((b, i) => {
      const hue = camelotHue(b.camelot);
      const h = Math.max(3, Math.round((base - top) * Math.min(1, Math.max(0, b.height))));
      const x = (x0 + i * slot).toFixed(1);
      const col = hue === null ? '#8a8f98' : `hsl(${hue} 70% 55%)`;
      const op = i < f.current ? 0.35 : 1;
      parts.push(`<rect x="${x}" y="${base - h}" width="${bw.toFixed(1)}" height="${h}" fill="${col}" opacity="${op}"/>`);
      if (i === f.current && f.trackProgress !== undefined) {
        parts.push(`<rect x="${x}" y="${base - h}" width="${(bw * Math.min(1, Math.max(0, f.trackProgress))).toFixed(1)}" height="${h}" fill="#ffffff" opacity="0.35"/>`);
      }
    });
    const cx = (x0 + (f.current + 0.5) * slot).toFixed(1);
    parts.push(`<path d="M${cx} ${base + 1}l-4 6h8z" fill="${f.nowColour ?? '#ffffff'}"/>`);
    if (f.cursor !== f.current) {
      const kx = (x0 + (f.cursor + 0.5) * slot).toFixed(1);
      parts.push(`<line x1="${kx}" y1="${top - 2}" x2="${kx}" y2="${base}" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="3 2"/>`);
    }
  }
  if (f.title) parts.push(`<text x="8" y="80" font-size="13" font-weight="700" fill="#ffffff">${esc(wrap(f.title, 25, 1)[0] ?? '')}</text>`);
  if (f.sub) parts.push(`<text x="8" y="95" font-size="11" fill="#a6abb4">${esc(wrap(f.sub, 30, 1)[0] ?? '')}</text>`);
  return svgUrl(200, 100, parts, true);
}
