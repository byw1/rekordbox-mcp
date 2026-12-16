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
      if (process.env.DEBUG_SD) process.stderr.write(`[sd] ${msg.event}\n`);
    });
    for (const a of ['now', 'next', 'prev', 'set']) {
      sock.send(JSON.stringify({ event: 'willAppear', action: `${P}.${a}`, context: a, device: 'dev', payload: { controller: 'Keypad', coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: {} } }));
    }
    // Wait for the library to load and keys to be drawn
    const until = Date.now() + 15000;
    while (Date.now() < until && !(decodeURIComponent(images.get('now') ?? '').includes('122') && decodeURIComponent(images.get('next') ?? '').includes('Track 2'))) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }, 30_000);

  afterAll(() => {
    proc?.kill();
    wss?.close();
  });

  it('draws the last played track from history', () => {
    // Fixture history: latest session ends with track 4
    expect(decodeURIComponent(images.get('now') ?? '')).toContain('LAST PLAYED');
  });

  it('shows the next track of the active set and advances on key press', async () => {
    expect(decodeURIComponent(images.get('next')!)).toContain('Track 2');
    expect(decodeURIComponent(images.get('set')!)).toContain('1/3');
    sock.send(JSON.stringify({ event: 'keyDown', action: `${P}.next`, context: 'next', device: 'dev', payload: { coordinates: { column: 0, row: 0 }, isInMultiAction: false, settings: {} } }));
    const until = Date.now() + 5000;
    while (Date.now() < until && !decodeURIComponent(images.get('next')!).includes('Track 3')) await new Promise((r) => setTimeout(r, 100));
    expect(decodeURIComponent(images.get('next')!)).toContain('Track 3');
    expect(decodeURIComponent(images.get('set')!)).toContain('2/3');
  });
});
