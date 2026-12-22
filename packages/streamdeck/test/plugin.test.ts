/**
 * Runs the built plugin against a fake Stream Deck app (WebSocket server),
 * the way Stream Deck launches it, and checks the keys it draws.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PluginHost } from '@rekordbox-companion/plugin-api/host';
import { renderKey, wrap } from '../src/render.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const PLUGIN = join(ROOT, 'packages', 'streamdeck', 'com.byw1.rekordbox-companion.sdPlugin', 'bin', 'plugin.js');
const P = 'com.byw1.rekordbox-companion';

describe('render', () => {
  it('wraps long titles with an ellipsis', () => {
    expect(wrap('A Very Long Track Title That Keeps Going Forever', 15, 2)).toEqual(['A Very Long', 'Track Title…']);
  });
  it('produces an SVG data URL with escaped text', () => {
    const url = renderKey({ label: 'Next', big: '124', camelot: '8A', title: 'Rock & Roll <3', sub: 'Artist' });
    expect(url.startsWith('data:image/svg+xml')).toBe(true);
    expect(decodeURIComponent(url)).toContain('Rock &amp; Roll &lt;3');
  });
});

describe.skipIf(!existsSync(PLUGIN))('plugin against a fake Stream Deck', () => {
  let wss: WebSocketServer;
  let proc: ChildProcess;
  let sock: WebSocket;
  const images = new Map<string, string>();
  const feedback = new Map<string, string>();
  const urls: string[] = [];
  const strip = (ctx: string) => Buffer.from((feedback.get(ctx) ?? 'x,').split(',')[1]!, 'base64').toString();
  const press = (a: string, ev = 'keyDown') => sock.send(JSON.stringify({ event: ev, action: `${P}.${a}`, context: a, device: 'dev', payload: { coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: {} } }));
  const tap = async (a: string, holdMs = 0) => {
    press(a, 'keyDown');
    if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
    press(a, 'keyUp');
  };
  const waitFor = async (fn: () => boolean, ms = 5000) => {
    const until = Date.now() + ms;
    while (Date.now() < until && !fn()) await new Promise((r) => setTimeout(r, 100));
  };
  const home = mkdtempSync(join(tmpdir(), 'rbc-sd-'));
  const lib = join(home, 'lib');

  beforeAll(async () => {
    mkdirSync(lib, { recursive: true });
    cpSync(join(ROOT, 'packages/core/test/fixtures/small/master.db'), join(lib, 'master.db'));
    // An active set saved "by Claude"
    const dir =
      process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Rekordbox Companion')
      : process.platform === 'win32' ? join(home, 'Rekordbox Companion')
      : join(home, '.local', 'share', 'rekordbox-companion');
    mkdirSync(join(dir, 'sets'), { recursive: true });
    const tracks = [1, 2, 3].map((i) => ({ id: String(i), title: `Track ${i}`, artist: 'DJ', bpm: 120 + i, key: 'Am', camelot: '8A', durationSec: 300, path: '/x.mp3' }));
    writeFileSync(join(dir, 'sets', 'friday.json'), JSON.stringify({ id: 'friday', name: 'Friday', createdAt: new Date().toISOString(), tracks }));
    writeFileSync(join(dir, 'active-set.json'), JSON.stringify({ setId: 'friday', position: 0, updatedAt: new Date().toISOString() }));

    // A community plugin the DJ turned on in Claude
    cpSync(join(ROOT, 'examples/plugins/wedding-tools'), join(dir, 'plugins', 'wedding-tools'), { recursive: true });
    await new PluginHost({ dir }).setEnabled('wedding-tools', true);

    wss = new WebSocketServer({ port: 0 });
    const port = (wss.address() as { port: number }).port;
    const connected = new Promise<WebSocket>((resolve) => wss.on('connection', resolve));
    const info = { application: { font: '', language: 'en', platform: 'mac', platformVersion: '14', version: '7.1.0' }, colors: {}, devicePixelRatio: 2, devices: [{ id: 'dev', name: 'SD', size: { columns: 5, rows: 3 }, type: 0 }], plugin: { uuid: P, version: '0.1.0.0' } };
    proc = spawn(process.execPath, [PLUGIN, '-port', String(port), '-pluginUUID', P, '-registerEvent', 'registerPlugin', '-info', JSON.stringify(info)], {
      cwd: join(PLUGIN, '..', '..'),
      env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, XDG_DATA_HOME: '' },
      stdio: 'pipe',
    });
    proc.stderr?.on('data', (d) => process.stderr.write(`[plugin] ${d}`));
    proc.stdout?.on('data', (d) => process.stderr.write(`[plugin] ${d}`));
    sock = await connected;
    sock.on('message', (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.event === 'getGlobalSettings') sock.send(JSON.stringify({ event: 'didReceiveGlobalSettings', payload: { settings: { libraryPath: lib } } }));
      if (msg.event === 'setImage') images.set(msg.context, msg.payload.image);
      if (msg.event === 'setFeedback') feedback.set(msg.context, msg.payload.canvas);
      if (msg.event === 'openUrl') urls.push(msg.payload.url);
      if (process.env.DEBUG_SD) process.stderr.write(`[sd] ${msg.event}\n`);
    });
    for (const a of ['now', 'next', 'prev', 'set', 'mix', 'wheel', 'timer', 'session', 'sets', 'clock', 'ask']) {
      sock.send(JSON.stringify({ event: 'willAppear', action: `${P}.${a}`, context: a, device: 'dev', payload: { controller: 'Keypad', coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: {} } }));
    }
    for (const [context, pluginKey] of [['plugin', 'wedding-tools/requests'], ['plugin-gone', 'nope/key'], ['plugin-unset', undefined]]) {
      sock.send(JSON.stringify({ event: 'willAppear', action: `${P}.plugin`, context, device: 'dev', payload: { controller: 'Keypad', coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: { pluginKey } } }));
    }
    for (const a of ['dial-mix', 'dial-set', 'dial-bpm', 'dial-timeline']) {
      sock.send(JSON.stringify({ event: 'willAppear', action: `${P}.${a}`, context: a, device: 'dev', payload: { controller: 'Encoder', coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: {} } }));
    }
    // Wait for the library to load and keys to be drawn
    const until = Date.now() + 15000;
    while (Date.now() < until && !(images.has('now') && !decodeURIComponent(images.get('now')!).includes('Loading') && decodeURIComponent(images.get('next') ?? '').includes('Track 2'))) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }, 30_000);

  afterAll(() => {
    proc?.kill();
    wss?.close();
  });

  it('draws and runs a key from a community plugin', async () => {
    const face = (ctx: string) => decodeURIComponent(images.get(ctx) ?? '');
    await waitFor(() => face('plugin').includes('REQUESTS') && face('plugin-gone').includes('missing'));
    expect(face('plugin')).toContain('>0<');
    expect(face('plugin-gone')).toContain('missing');
    expect(face('plugin-unset')).toContain('settings');
    await tap('plugin');
    await waitFor(() => face('plugin').includes('>1<'));
    expect(face('plugin')).toContain('>1<');
    await tap('plugin', 650);
    await waitFor(() => face('plugin').includes('>0<'));
    expect(face('plugin')).toContain('>0<');
  });

  it('draws the last played track from history', () => {
    // Fixture history: latest session ends with track 4
    expect(decodeURIComponent(images.get('now') ?? '')).toContain('LAST PLAYED');
  });

  it('shows the next track of the active set and advances on key press', async () => {
    expect(decodeURIComponent(images.get('next')!)).toContain('Track 2');
    expect(decodeURIComponent(images.get('set')!)).toContain('1/3');
    await tap('next');
    await waitFor(() => decodeURIComponent(images.get('next')!).includes('Track 3'));
    expect(decodeURIComponent(images.get('next')!)).toContain('Track 3');
    expect(decodeURIComponent(images.get('set')!)).toContain('2/3');
  });

  it('draws the new keys', async () => {
    await waitFor(() => images.has('mix') && images.has('wheel') && images.has('session') && images.has('sets'));
    expect(decodeURIComponent(images.get('mix')!)).toMatch(/MIX \d\/\d/);
    expect(decodeURIComponent(images.get('wheel')!)).toContain('KEY NOW');
    expect(decodeURIComponent(images.get('session')!)).toContain('PLAYED');
    expect(decodeURIComponent(images.get('sets')!)).toContain('Friday');
    expect(decodeURIComponent(images.get('timer')!)).toContain('0:00');
  });

  it('switches mix mode on hold and runs the timer', async () => {
    const before = decodeURIComponent(images.get('mix')!);
    await tap('mix', 650);
    await waitFor(() => decodeURIComponent(images.get('mix')!) !== before);
    expect(decodeURIComponent(images.get('mix')!)).toContain('Up ↑');
    await tap('timer');
    await waitFor(() => decodeURIComponent(images.get('timer')!).includes('SET TIME'));
    expect(decodeURIComponent(images.get('timer')!)).toContain('SET TIME');
  });

  it('drives the touch strip from dials', async () => {
    await waitFor(() => strip('dial-mix').includes('MIX') && strip('dial-set').includes('SET') && strip('dial-bpm').includes('BPM'));
    expect(strip('dial-mix')).toContain('MIX · BEST MATCH');
    expect(strip('dial-bpm')).toMatch(/\d+ BPM/);
    const before = strip('dial-set');
    sock.send(JSON.stringify({ event: 'dialRotate', action: `${P}.dial-set`, context: 'dial-set', device: 'dev', payload: { controller: 'Encoder', coordinates: { column: 0, row: 0 }, settings: {}, ticks: -1, pressed: false } }));
    await waitFor(() => strip('dial-set') !== before);
    expect(strip('dial-set')).toContain('Track 1');
  });

  it('shows the track clock and syncs it on hold', async () => {
    await waitFor(() => images.has('clock'));
    // The fixture history is old, so the clock starts idle until you sync it.
    expect(decodeURIComponent(images.get('clock')!)).toContain('TRACK CLOCK');
    await tap('clock', 650);
    await waitFor(() => /TRACK LEFT|MIX SOON|MIX NOW/.test(decodeURIComponent(images.get('clock')!)));
    expect(decodeURIComponent(images.get('clock')!)).toMatch(/-\d+:\d\d/);
    await waitFor(() => decodeURIComponent(images.get('now')!).includes('ON AIR'));
    expect(decodeURIComponent(images.get('now')!)).toContain('ON AIR');
  });

  it('opens Claude with a filled-in prompt', async () => {
    expect(decodeURIComponent(images.get('ask')!)).toContain('ASK CLAUDE');
    await tap('ask');
    await waitFor(() => urls.length > 0);
    expect(urls[0]).toMatch(/^claude:\/\/claude\.ai\/new\?q=/);
    expect(decodeURIComponent(urls[0]!.split('q=')[1]!)).toContain('BPM');
  });

  it('draws the set timeline on the touch strip', async () => {
    await waitFor(() => strip('dial-timeline').includes('<rect'));
    expect(strip('dial-timeline')).toMatch(/\d\/3/);
  });
});
