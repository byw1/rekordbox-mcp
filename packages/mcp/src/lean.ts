/**
 * Keeps tool replies small, so long chats stay fast and cheap: every reply is
 * re-read by Claude on every later turn.
 *
 * - Decimals are rounded (BPM to 0.1, everything else to 0.01).
 * - Replies over the budget have their longest lists shortened, with a note
 *   saying how much was left out and how to get the rest (limit/offset or a
 *   follow-up call by id).
 *
 * The panel (structuredContent) is not affected: it isn't part of Claude's context.
 */

/** Characters of JSON per reply before lists get shortened (~3,000 tokens). */
export const REPLY_BUDGET = 12_000;

function round(key: string, v: number): number {
  if (Number.isInteger(v) || !Number.isFinite(v)) return v;
  return key === 'bpm' || key.endsWith('Bpm') || key.startsWith('bpm') ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100;
}

function replacer(this: unknown, key: string, value: unknown): unknown {
  return typeof value === 'number' ? round(key, value) : value;
}

type Lists = Array<{ path: string; owner: Record<string, unknown> | unknown[]; key: string | number; list: unknown[] }>;

/** Arrays up to two levels deep, with where they live, so they can be shortened in place. */
function findLists(model: unknown): Lists {
  const out: Lists = [];
  const visit = (v: unknown, path: string, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 2) return;
    const entries: Array<[string | number, unknown]> = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v as Record<string, unknown>);
    for (const [k, child] of entries) {
      const p = path ? `${path}.${k}` : String(k);
      if (Array.isArray(child)) out.push({ path: p, owner: v as Record<string, unknown>, key: k, list: child });
      if (!Array.isArray(v)) visit(child, p, depth + 1);
    }
  };
  visit(model, '', 0);
  return out;
}

/** Deep-enough copy so shortening lists never touches the caller's objects. */
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export function leanJson(model: unknown, budget = REPLY_BUDGET): string {
  let text = JSON.stringify(model, replacer);
  if (text === undefined || text.length <= budget || !model || typeof model !== 'object') return text;
  const copy = clone(model) as Record<string, unknown>;
  const trimmed: Record<string, string> = {};
  const totals = new Map<string, number>();
  for (let guard = 0; guard < 40 && text.length > budget; guard++) {
    const lists = findLists(copy).filter((l) => l.list.length > 1);
    if (!lists.length) break;
    // Shorten the list that costs the most.
    let worst = lists[0]!;
    let worstLen = -1;
    for (const l of lists) {
      const len = JSON.stringify(l.list).length;
      if (len > worstLen) {
        worst = l;
        worstLen = len;
      }
    }
    if (!totals.has(worst.path)) totals.set(worst.path, worst.list.length);
    const keep = Math.max(1, Math.floor(worst.list.length * 0.6));
    const short = worst.list.slice(0, keep);
    (worst.owner as Record<string | number, unknown>)[worst.key] = short;
    trimmed[worst.path] = `showing ${keep} of ${totals.get(worst.path)}`;
    if (!Array.isArray(copy)) copy._trimmed = { ...trimmed, how: 'Reply shortened to save context. Ask for fewer items, use limit/offset, or look items up by id.' };
    text = JSON.stringify(copy, replacer);
  }
  return text;
}
