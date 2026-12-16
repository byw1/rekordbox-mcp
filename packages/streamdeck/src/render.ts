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
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]!);

function camelotHue(code: string | null | undefined): number | null {
  const m = code ? /^(\d{1,2})([AB])$/.exec(code) : null;
  return m ? ((Number(m[1]) - 1) * 30 + 90) % 360 : null;
}

/** Splits text into at most `lines` lines of about `width` characters. */
export function wrap(text: string, width: number, lines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= width) cur = next;
    else {
      if (cur) out.push(cur);
      cur = w;
      if (out.length === lines) break;
    }
  }
  if (cur && out.length < lines) out.push(cur);
  const joined = out.join(' ');
  if (out.length && joined.length < text.trim().length) {
    const last = out[out.length - 1]!;
    out[out.length - 1] = (last.length > width - 1 ? last.slice(0, width - 1) : last) + '…';
  }
  return out.map((l) => (l.length > width ? l.slice(0, width - 1) + '…' : l));
}

export function renderKey(face: KeyFace): string {
  const hue = camelotHue(face.camelot);
  const accent = hue === null ? '#ff5a36' : `hsl(${hue} 75% 55%)`;
  const parts: string[] = [];
  parts.push(`<rect width="144" height="144" fill="#121216"/>`);
  if (hue !== null) parts.push(`<rect width="144" height="144" fill="hsl(${hue} 70% 45%)" opacity="0.18"/>`);
  parts.push(`<text x="10" y="22" font-size="13" font-weight="700" letter-spacing="1" fill="#8a8f98">${esc(face.label.toUpperCase())}</text>`);
  if (face.big) {
    const size = face.big.length > 4 ? 30 : 38; // keep clear of the key chip
    parts.push(`<text x="10" y="62" font-size="${size}" font-weight="800" fill="${face.muted ? '#5a5e66' : '#ffffff'}">${esc(face.big)}</text>`);
  }
  if (face.camelot) {
    parts.push(`<rect x="94" y="34" width="42" height="28" rx="14" fill="${accent}"/>`);
    parts.push(`<text x="115" y="54" font-size="16" font-weight="800" text-anchor="middle" fill="#0b0b0e">${esc(face.camelot)}</text>`);
  }
  const titleLines = face.title ? wrap(face.title, 15, face.sub ? 2 : 3) : [];
  let y = face.big ? 88 : 52;
  for (const line of titleLines) {
    parts.push(`<text x="10" y="${y}" font-size="17" font-weight="700" fill="${face.muted ? '#5a5e66' : '#ffffff'}">${esc(line)}</text>`);
    y += 20;
  }
  if (face.sub) {
    parts.push(`<text x="10" y="${Math.min(y, 128)}" font-size="14" fill="#a6abb4">${esc(wrap(face.sub, 17, 1)[0] ?? '')}</text>`);
  }
  if (face.progress !== undefined) {
    const w = Math.round(124 * Math.min(1, Math.max(0, face.progress)));
    parts.push(`<rect x="10" y="134" width="124" height="4" rx="2" fill="#2a2a31"/><rect x="10" y="134" width="${w}" height="4" rx="2" fill="${accent}"/>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144" font-family="-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif">${parts.join('')}</svg>`;
  return `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;
}
