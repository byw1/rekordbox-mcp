/**
 * Panel views for the ease-of-use features: first-run welcome tour, library
 * picker, settings, undo timeline and one-click fixes, plus the booth theme.
 * panel.ts hands over any view it does not know and calls bindEase after
 * every render.
 */
import type { App } from '@modelcontextprotocol/ext-apps';
import { te, ten } from './ease-i18n.js';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface EaseHost {
  app: App;
  render: (d: Any, push: boolean) => void;
  busy: (on: boolean) => void;
  esc: (s: unknown) => string;
}

let theme: 'auto' | 'booth' = 'auto';

/** Applies the panel look. Booth: dark, high contrast, big touch targets. */
export function applyTheme(next: 'auto' | 'booth'): void {
  theme = next;
  document.documentElement.classList.toggle('booth', next === 'booth');
  const btn = document.getElementById('booth-toggle');
  if (btn) {
    btn.setAttribute('aria-pressed', String(next === 'booth'));
    btn.textContent = next === 'booth' ? `◑ ${te('booth.off')}` : `◐ ${te('booth.on')}`;
    btn.title = te('booth.toggle');
  }
}

/** Problems where there is no library here at all, so the demo is worth offering. */
const NO_LIBRARY = new Set(['not-installed', 'never-opened', 'not-found', 'unsupported-os']);

/** "Try the demo library" button, when the problem is that there is no library. */
export function demoButton(problem: Any | null | undefined, esc: EaseHost['esc']): string {
  if (!NO_LIBRARY.has(problem?.code)) return '';
  return `<button class="big-btn" data-fix-tool="switch_library" data-fix-args="${esc(JSON.stringify({ use: 'demo' }))}">${esc(te('demo.try'))}</button>`;
}

/** Reminder that what is on screen is made up. */
export function demoNote(on: unknown, esc: EaseHost['esc']): string {
  return on ? `<p class="hint">${esc(te('demo.note'))}</p>` : '';
}

/** Reads the saved look once the panel connects, and wires the corner toggle. */
export async function initTheme(host: EaseHost): Promise<void> {
  const btn = document.getElementById('booth-toggle') as HTMLButtonElement | null;
  btn?.addEventListener('click', () => void setTheme(host, theme === 'booth' ? 'auto' : 'booth'));
  applyTheme(theme);
  try {
    const res = await host.app.callServerTool({ name: 'companion_settings', arguments: {} });
    const prefs = (res.structuredContent as Any | undefined)?.prefs;
    if (prefs?.theme) applyTheme(prefs.theme);
  } catch {
    // older server or no settings: keep the default look
  }
}

async function setTheme(host: EaseHost, next: 'auto' | 'booth'): Promise<void> {
  applyTheme(next); // instant, then remember it
  try {
    await host.app.callServerTool({ name: 'companion_settings', arguments: { theme: next } });
  } catch {
    /* the look still changed for this panel */
  }
}

function fixButton(p: Any, esc: EaseHost['esc'], cls = 'primary'): string {
  const a = p?.action;
  if (!a?.tool) return '';
  return `<button class="${cls} big-btn" data-fix-tool="${esc(a.tool)}" data-fix-args="${esc(JSON.stringify(a.args ?? {}))}">${esc(a.label)}</button>`;
}

function viewProblem(d: Any, esc: EaseHost['esc']): string {
  const p = d.problem ?? {};
  const secondary = p.action?.tool !== 'check_setup' ? `<button class="big-btn" data-fix-tool="check_setup" data-fix-args="{}">${esc(te('problem.check'))}</button>` : '';
  return `
    <header class="setup-head bad"><span class="big" aria-hidden="true">!</span><div><h1>${esc(p.title)}</h1></div></header>
    ${p.fix ? `<p class="hint" role="alert">${esc(p.fix)}</p>` : ''}
    <div class="actions">${fixButton(p, esc)}${secondary}${demoButton(p, esc)}</div>`;
}

function steps(n: number): string {
  return `<p class="sub step" aria-label="${te('welcome.step', { n })}">${[1, 2, 3].map((i) => `<span class="dot${i <= n ? ' on' : ''}" aria-hidden="true"></span>`).join('')} ${te('welcome.step', { n })}</p>`;
}

function viewWelcome(d: Any, esc: EaseHost['esc']): string {
  if (d.step === 'done') {
    return `
      <header class="setup-head good"><span class="big" aria-hidden="true">✓</span><div><h1>${esc(te('welcome.doneTitle'))}</h1></div></header>
      <ul class="tips"><li>${esc(te('welcome.doneTip1'))}</li><li>${esc(te('welcome.doneTip2'))}</li><li>${esc(te('welcome.doneTip3'))}</li></ul>`;
  }
  if (d.step === 'setup' || !d.ok) {
    const p = d.problem ?? { title: d.headline };
    const others = ((d.libraries as Any[]) ?? []).filter((l) => !l.active && !l.browseOnly).length;
    return `
      <header><h1>${esc(te('welcome.title'))}</h1>${steps(1)}</header>
      <h2>${esc(te('welcome.find'))}</h2>
      <div class="card bad"><p><b>${esc(p.title)}</b></p>${p.fix ? `<p class="sub">${esc(p.fix)}</p>` : ''}</div>
      <div class="actions">${fixButton(p, esc)}${others && p.action?.tool !== 'switch_library' ? `<button class="big-btn" data-fix-tool="switch_library" data-fix-args="{}">${esc(te('welcome.otherLibraries'))}</button>` : ''}${demoButton(p, esc)}</div>`;
  }
  const s = d.stats ?? {};
  const tour = (d.tour as Any[]) ?? [];
  const isBooth = d.prefs?.theme === 'booth';
  return `
    <header><h1>${esc(te('welcome.title'))}</h1>${steps(3)}</header>
    <div class="card good"><span class="big-check" aria-hidden="true">✓</span><div><b>${esc(te('welcome.found'))}</b>
      <p class="sub">${esc(te('welcome.stats', { tracks: s.tracks ?? 0, playlists: s.playlists ?? 0, hours: s.totalHours ?? 0 }))}</p></div></div>
    ${demoNote(d.demo, esc)}
    <h2>${esc(te('welcome.look'))}</h2>
    <div class="looks" role="radiogroup" aria-label="${esc(te('welcome.look'))}">
      <button class="look" role="radio" aria-checked="${!isBooth}" data-look="auto"><b>${esc(te('welcome.lookStandard'))}</b><span class="sub">${esc(te('welcome.lookStandardSub'))}</span></button>
      <button class="look booth-preview" role="radio" aria-checked="${isBooth}" data-look="booth"><b>${esc(te('welcome.lookBooth'))}</b><span class="sub">${esc(te('welcome.lookBoothSub'))}</span></button>
    </div>
    <h2>${esc(te('welcome.try'))}</h2>
    <p class="sub">${esc(te('welcome.tryHint'))}</p>
    <div class="tour">${tour.map((t) => `<button class="tourcard" data-ask="${esc(t.ask)}"><span class="ico" aria-hidden="true">${esc(t.icon)}</span><span><b>${esc(t.title)}</b><span class="sub">“${esc(t.ask)}”</span></span></button>`).join('')}</div>
    <div class="actions"><button class="primary big-btn" id="tour-done">${esc(te('welcome.finish'))}</button></div>`;
}

const KIND_ICON: Record<string, string> = { computer: '💻', drive: '💽', usb: '🔌', demo: '🧪' };

function viewLibraries(d: Any, esc: EaseHost['esc']): string {
  const libs = (d.libraries as Any[]) ?? [];
  const date = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString() : '');
  return `
    <header><h1>${esc(te('libs.title'))}</h1><p class="sub">${esc(te('libs.sub'))}</p></header>
    ${d.note ? `<p class="hint" role="status">${esc(d.note)}</p>` : ''}
    ${libs.length ? '' : `<p class="hint">${esc(te('libs.none'))}</p>`}
    <ul class="libs">${libs
      .map(
        (l) => `<li class="lib${l.active ? ' active' : ''}">
          <span class="ico" aria-hidden="true">${KIND_ICON[l.kind] ?? '💿'}</span>
          <span class="what"><b>${esc(l.name)}</b>${l.active ? `<span class="badge good">${esc(te('libs.inUse'))}</span>` : ''}
            <span class="sub">${esc(te(`libs.${l.kind}` as 'libs.computer'))}${l.modified ? ` · ${esc(te('libs.updated', { date: date(l.modified) }))}` : ''}</span></span>
          ${l.active ? '' : l.browseOnly
            ? `<button class="big-btn" data-fix-tool="usb_library" data-fix-args="${esc(JSON.stringify({ drive: l.path }))}">${esc(te('libs.browse'))}</button>`
            : `<button class="primary big-btn" data-fix-tool="switch_library" data-fix-args="${esc(JSON.stringify({ use: l.id }))}">${esc(te('libs.use'))}</button>`}
        </li>`,
      )
      .join('')}</ul>
    <div class="actions"><button class="big-btn" data-fix-tool="switch_library" data-fix-args="${esc(JSON.stringify({ use: 'auto' }))}">${esc(te('libs.auto'))}</button></div>`;
}

function viewSettings(d: Any, esc: EaseHost['esc']): string {
  const p = d.prefs ?? {};
  return `
    <header><h1>${esc(te('settings.title'))}</h1></header>
    <ul class="libs">
      <li class="lib"><span class="what"><b>${esc(te('booth.on'))}</b><span class="sub">${esc(te('welcome.lookBoothSub'))}</span></span>
        <button class="big-btn" role="switch" aria-checked="${p.theme === 'booth'}" data-setting="theme" data-value="${p.theme === 'booth' ? 'auto' : 'booth'}">${esc(p.theme === 'booth' ? te('on') : te('off'))}</button></li>
      <li class="lib"><span class="what"><b>${esc(te('settings.short'))}</b><span class="sub">${esc(te('settings.shortSub'))}</span></span>
        <button class="big-btn" role="switch" aria-checked="${!!p.shortReplies}" data-setting="shortReplies" data-value="${!p.shortReplies}">${esc(p.shortReplies ? te('on') : te('off'))}</button></li>
    </ul>`;
}

function ago(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const rtf = new Intl.RelativeTimeFormat(document.documentElement.lang || undefined, { numeric: 'auto' });
  const min = Math.round(ms / 60_000);
  if (Math.abs(min) < 60) return rtf.format(-min, 'minute');
  const h = Math.round(min / 60);
  if (Math.abs(h) < 24) return rtf.format(-h, 'hour');
  return rtf.format(-Math.round(h / 24), 'day');
}

function viewHistory(d: Any, esc: EaseHost['esc']): string {
  const edits = (d.edits as Any[]) ?? [];
  const live = edits.filter((e) => !e.undone);
  return `
    <header><h1>${esc(te('history.title'))}</h1><p class="sub">${esc(te('history.sub'))}</p></header>
    ${d.rekordboxOpen ? `<p class="hint" role="alert">${esc(te('history.open'))}</p>` : ''}
    ${edits.length ? '' : `<p class="hint">${esc(te('history.none'))}</p>`}
    <ol class="timeline">${edits
      .map((e) => {
        const later = e.undone ? 0 : live.indexOf(e);
        return `<li class="${e.undone ? 'undone' : ''}">
          <span class="when">${esc(ago(e.appliedAt))}</span>
          <span class="what"><b>${esc(e.summary)}</b><span class="sub">${esc(ten('history.changes', e.changes ?? 0))}${e.undone ? ` · ${esc(te('history.undone'))}` : ''}</span></span>
          ${e.undone ? '' : `<button class="big-btn" data-undo="${esc(e.editId)}" ${d.rekordboxOpen ? 'disabled' : ''}>${esc(te('history.undoTo'))}${later > 0 ? `<span class="sub small">${esc(ten('history.later', later))}</span>` : ''}</button>`}
        </li>`;
      })
      .join('')}</ol>`;
}

/** Renders an ease-of-use view, or null when the view belongs to someone else. */
export function easeView(d: Any, host: EaseHost): string | null {
  switch (d.view) {
    case 'problem':
      return viewProblem(d, host.esc);
    case 'welcome':
      if (d.prefs?.theme) applyTheme(d.prefs.theme);
      return viewWelcome(d, host.esc);
    case 'libraries':
      return viewLibraries(d, host.esc);
    case 'settings':
      if (d.prefs?.theme) applyTheme(d.prefs.theme);
      return viewSettings(d, host.esc);
    case 'history':
      return viewHistory(d, host.esc);
    default:
      return null;
  }
}

async function call(host: EaseHost, btn: HTMLButtonElement | null, name: string, args: Any, push: boolean): Promise<Any | null> {
  if (btn) {
    btn.disabled = true;
    btn.dataset.label = btn.innerHTML;
    btn.textContent = te('problem.working');
  }
  host.busy(true);
  try {
    const res = await host.app.callServerTool({ name, arguments: args });
    const sc = res.structuredContent as Any | undefined;
    if (sc) {
      host.render(sc, push);
      return sc;
    }
    const text = (res.content as Any[] | undefined)?.find((c) => c.type === 'text')?.text;
    if (btn && text) btn.insertAdjacentHTML('afterend', `<p class="hint" role="alert">${host.esc(text)}</p>`);
    return null;
  } catch (e) {
    btn?.insertAdjacentHTML('afterend', `<p class="hint" role="alert">${host.esc((e as Error).message)}</p>`);
    return null;
  } finally {
    host.busy(false);
    if (btn?.isConnected) {
      btn.disabled = false;
      btn.innerHTML = btn.dataset.label ?? btn.innerHTML;
    }
  }
}

/** Wires the buttons of whatever view is showing (fix buttons can appear in any view). */
export function bindEase(d: Any, root: HTMLElement, host: EaseHost): void {
  root.querySelectorAll<HTMLButtonElement>('button[data-fix-tool]').forEach((b) =>
    b.addEventListener('click', () => {
      let args: Any = {};
      try {
        args = JSON.parse(b.dataset.fixArgs ?? '{}');
      } catch {
        /* keep {} */
      }
      void call(host, b, b.dataset.fixTool!, args, b.dataset.fixTool === 'usb_library');
    }),
  );
  if (d.view === 'welcome') {
    root.querySelectorAll<HTMLButtonElement>('button[data-look]').forEach((b) =>
      b.addEventListener('click', () => {
        const look = b.dataset.look as 'auto' | 'booth';
        void setTheme(host, look);
        root.querySelectorAll('button[data-look]').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
        d.prefs = { ...(d.prefs ?? {}), theme: look };
      }),
    );
    root.querySelectorAll<HTMLButtonElement>('button[data-ask]').forEach((b) =>
      b.addEventListener('click', async () => {
        b.classList.add('sent');
        try {
          await host.app.sendMessage({ role: 'user', content: [{ type: 'text', text: b.dataset.ask! }] });
        } catch {
          /* host may not allow messages from the panel */
        }
      }),
    );
    document.getElementById('tour-done')?.addEventListener('click', (e) => void call(host, e.currentTarget as HTMLButtonElement, 'welcome', { done: true }, false));
  }
  if (d.view === 'settings') {
    root.querySelectorAll<HTMLButtonElement>('button[data-setting]').forEach((b) =>
      b.addEventListener('click', () => {
        const key = b.dataset.setting!;
        const value = key === 'shortReplies' ? b.dataset.value === 'true' : b.dataset.value;
        void call(host, b, 'companion_settings', { [key]: value }, false);
      }),
    );
  }
  if (d.view === 'history') {
    root.querySelectorAll<HTMLButtonElement>('button[data-undo]').forEach((b) =>
      b.addEventListener('click', async () => {
        b.disabled = true;
        b.textContent = te('history.undoing');
        host.busy(true);
        try {
          const res = await host.app.callServerTool({ name: 'undo_library_edit', arguments: { editId: b.dataset.undo! } });
          const sc = res.structuredContent as Any | undefined;
          if (sc?.view === 'problem') {
            host.render(sc, true);
            return;
          }
          // Show the updated timeline (undone entries greyed out).
          const again = await host.app.callServerTool({ name: 'edit_history', arguments: {} });
          if (again.structuredContent) host.render(again.structuredContent as Any, false);
        } catch (e) {
          b.insertAdjacentHTML('afterend', `<p class="hint" role="alert">${host.esc((e as Error).message)}</p>`);
          b.disabled = false;
        } finally {
          host.busy(false);
        }
      }),
    );
  }
}
