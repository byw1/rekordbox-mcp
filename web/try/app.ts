/** The live demo page: a small chat around the real server and the real panel. */
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import { DemoSession, type Answer } from './session.js';

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const log = $('#log');
const form = $<HTMLFormElement>('#ask');
const input = $<HTMLInputElement>('#q');
const status = $('#status');

const STARTERS = [
  'What mixes after the last track I played?',
  'Build me a 60-minute warm-up set',
  'Review my last gig',
  'Dark techno 128-134, never played out',
  'Make a playlist called Sunday Sunset with four deep house tracks',
  'Find duplicates and missing files',
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

const panelHtml = fetch(new URL('panel.html', import.meta.url)).then((r) => {
  if (!r.ok) throw new Error(`panel.html: ${r.status}`);
  return r.text();
});
const starting = DemoSession.start();

/** Shows one result in the real in-chat panel, wired to the server as an AI app wires it. */
async function mountPanel(host: HTMLElement, session: DemoSession, answer: Answer): Promise<void> {
  const frame = el('iframe');
  frame.title = 'Rekordbox Companion panel';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.srcdoc = await panelHtml;
  host.append(frame);
  const bridge = new AppBridge(null, { name: 'live-demo', version: '1.0.0' }, { serverTools: {}, openLinks: {} }, { hostContext: { theme: 'dark', displayMode: 'inline', locale: navigator.language } });
  bridge.oncalltool = async (req) => (await session.call(req.name, (req.arguments ?? {}) as Record<string, unknown>)) as never;
  bridge.onopenlink = async ({ url }) => {
    if (/^https:\/\//.test(url)) window.open(url, '_blank', 'noopener');
    return {};
  };
  bridge.onmessage = async ({ content }) => {
    const text = content.map((c) => (c.type === 'text' ? c.text : '')).join(' ').trim();
    if (text) void ask(text);
    return {};
  };
  const ready = new Promise<void>((resolve) => {
    let sized = false;
    bridge.onsizechange = ({ height }) => {
      if (!height) return;
      frame.style.height = `${Math.ceil(height)}px`;
      if (!sized) resolve();
      sized = true;
    };
    setTimeout(resolve, 3000);
  });
  bridge.oninitialized = () => void bridge.sendToolResult(answer.result as never);
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
  await ready;
}

function chips(questions: string[]): HTMLElement {
  const row = el('div', 'chips');
  for (const q of questions) {
    const b = el('button', 'chip', q);
    b.type = 'button';
    b.addEventListener('click', () => void ask(q));
    row.append(b);
  }
  return row;
}

function used(answer: Answer): HTMLElement | null {
  if (!answer.steps.length) return null;
  const d = el('details', 'used');
  d.append(el('summary', '', `Used ${answer.steps.map((s) => s.tool).join(', then ')}`));
  d.append(el('pre', '', answer.steps.map((s) => `${s.tool}(${JSON.stringify(s.args, null, 2)})`).join('\n\n')));
  return d;
}

let busy = false;

async function ask(question: string): Promise<void> {
  if (busy) return;
  busy = true;
  form.classList.add('busy');
  $('#starters').hidden = true;
  for (const old of log.querySelectorAll('.chips')) old.remove();
  const turn = el('section', 'turn');
  turn.append(el('p', 'me', question));
  const reply = el('div', 'reply');
  reply.append(el('p', 'thinking', 'Looking through the crates…'));
  turn.append(reply);
  log.append(turn);
  turn.scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const session = await starting;
    await new Promise((r) => setTimeout(r)); // let the question paint first
    const answer = await session.ask(question);
    reply.replaceChildren();
    const u = used(answer);
    if (u) reply.append(u);
    if (answer.text) reply.append(el('p', 'say', answer.text));
    if (answer.result?.structuredContent) {
      const host = el('div', 'panel');
      reply.append(host);
      await mountPanel(host, session, answer);
    }
    reply.append(chips(answer.next));
  } catch (e) {
    console.error(e);
    reply.replaceChildren(el('p', 'say', 'That did not work here. Try one of these instead:'), chips(STARTERS.slice(0, 3)));
  } finally {
    busy = false;
    form.classList.remove('busy');
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = input.value.trim();
  if (!q || busy) return;
  input.value = '';
  void ask(q);
});

$('#starters').append(chips(STARTERS));

starting.then(
  () => {
    status.textContent = 'Ready: 401 made-up tracks, 12 past gigs';
    document.documentElement.dataset.ready = 'true';
  },
  (e: unknown) => {
    console.error(e);
    status.textContent = 'This browser could not start the demo. Please try a recent Chrome, Edge, Firefox or Safari.';
    form.hidden = true;
  },
);

// Links can carry a question: /try/?q=Review+my+last+gig
const shared = new URLSearchParams(location.search).get('q')?.trim().slice(0, 300);
if (shared) void ask(shared);
