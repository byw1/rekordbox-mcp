/**
 * End-to-end: runs the *built* extension (dist/bundle/server/index.mjs) the way
 * Claude Desktop does, over stdio, against the encrypted test library.
 */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SERVER = join(ROOT, 'packages', 'mcp', 'dist', 'bundle', 'server', 'index.mjs');
const LIB = join(ROOT, 'packages', 'core', 'test', 'fixtures', 'small');

type Res = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

describe.skipIf(!existsSync(SERVER))('built MCP server over stdio', () => {
  let client: Client;
  const home = mkdtempSync(join(tmpdir(), 'rbc-home-'));

  beforeAll(async () => {
    client = new Client({ name: 'e2e', version: '1.0.0' });
    const stderr: string[] = [];
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [SERVER],
      env: { ...process.env, RBC_LIBRARY_PATH: LIB, HOME: home, USERPROFILE: home, APPDATA: home, RBC_NO_UPDATE_CHECK: '1' } as Record<string, string>,
      stderr: 'pipe',
    });
    transport.stderr?.on('data', (d) => stderr.push(String(d)));
    await client.connect(transport);
  });

  afterAll(async () => {
    await client?.close();
  });

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Res> =>
    (await client.callTool({ name, arguments: args })) as unknown as Res;
  const json = (r: Res): any => JSON.parse(r.content[0]!.text!); // eslint-disable-line @typescript-eslint/no-explicit-any

  it('lists the tools with UI metadata and read-only hints', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(expect.arrayContaining(['build_set', 'check_setup', 'get_playlist', 'gig_prep', 'get_track', 'dj_wrapped', 'gig_insights', 'health_score', 'library_health', 'library_overview', 'list_playlists', 'plan_transitions', 'play_history', 'query_library', 'saved_sets', 'search_tracks', 'share_set', 'smart_crates', 'suggest_next_tracks']));
    const get = tools.find((t) => t.name === 'get_track')!;
    expect((get._meta as any)?.ui?.resourceUri).toBe('ui://rekordbox-companion/panel.html'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(get.annotations?.readOnlyHint).toBe(true);
  });

  it('serves the panel as an MCP App resource', async () => {
    const r = await client.readResource({ uri: 'ui://rekordbox-companion/panel.html' });
    const c = r.contents[0] as { mimeType: string; text: string };
    expect(c.mimeType).toBe('text/html;profile=mcp-app');
    expect(c.text).toContain('<main id="root"');
    expect(c.text.length).toBeGreaterThan(10_000);
  });

  it('check_setup reports a connected library with a checklist', async () => {
    const r = await call('check_setup');
    expect(r.isError).toBeFalsy();
    const sc = r.structuredContent as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(sc.view).toBe('setup');
    expect(sc.ok).toBe(true);
    expect(sc.headline).toMatch(/^Library connected · \d/);
    expect(sc.checks.find((c: any) => c.id === 'unlock').status).toBe('ok'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(r.content[0]!.text).toContain('✓ Library found');
  });

  it('library_overview', async () => {
    const r = await call('library_overview');
    expect(r.isError).toBeFalsy();
    expect(json(r).tracks).toBe(399);
    expect(r.structuredContent?.view).toBe('overview');
  });

  it('search_tracks with filters and playlist name', async () => {
    const r = json(await call('search_tracks', { compatibleWithKey: '8A', bpmMin: 118, bpmMax: 126, limit: 5 }));
    expect(r.total).toBeGreaterThan(0);
    expect(r.tracks.length).toBeLessThanOrEqual(5);
    const p = json(await call('search_tracks', { playlist: 'Friday Warmup' }));
    expect(p.total).toBe(4);
  });

  it('get_track by fuzzy text', async () => {
    const r = await call('get_track', { track: 'Bicep - Glue' });
    const t = json(r);
    expect(t.title).toBe('Glue');
    expect(r.structuredContent?.view).toBe('track');
  });

  it('get_track by id returns cues', async () => {
    const t = json(await call('get_track', { track: '1' }));
    expect(t.cues.map((c: { slot: string | null }) => c.slot)).toEqual([null, 'A', 'D']);
    expect(t.playlists).toEqual(['Friday Warmup']);
  });

  it('playlists, history and suggestions', async () => {
    expect(json(await call('list_playlists')).some((p: { name: string }) => p.name === 'Gigs')).toBe(true);
    const pl = json(await call('get_playlist', { playlist: 'friday' }));
    expect(pl.tracks.map((t: { id: string }) => t.id)).toEqual(['5', '3', '9', '1']);
    const h = json(await call('play_history', { session: 'last' }));
    expect(h.session.date).toBe('2024-12-01');
    const s = json(await call('suggest_next_tracks', { track: '1', limit: 5 }));
    expect(s.suggestions.length).toBeGreaterThan(0);
  });

  it('build_set and save it for the Stream Deck', async () => {
    const r = await call('build_set', { seed: '1', length: 6, name: 'Test Set', save: true });
    const j = json(r);
    expect(j.tracks).toHaveLength(6);
    expect(j.saved.playlistFile).toMatch(/test-set\.m3u8$/);
    const sets = json(await call('saved_sets'));
    expect(sets.activeSetId).toBe(j.saved.id);
  });

  it('library_health and query_library', async () => {
    const h = json(await call('library_health'));
    expect(h.duplicates.length + h.versions.length).toBeGreaterThan(0);
    expect(h.versions.some((v: { song: string }) => v.song.includes('Glue'))).toBe(true);
    expect(Array.isArray(h.fixes)).toBe(true);
    const q = json(await call('query_library', { sql: 'SELECT COUNT(*) AS n FROM djmdContent WHERE rb_local_deleted = 0' }));
    expect(q.rows[0][0]).toBe(399);
    const bad = await call('query_library', { sql: 'DELETE FROM djmdContent' });
    expect(bad.isError).toBe(true);
  });

  it('energy-curve sets, like a past gig, and reorder by trackIds', async () => {
    const r = await call('build_set', { durationMin: 45, shape: 'warmup', avoidRecentGigs: 1 });
    const j = json(r);
    expect(j.tracks.length).toBeGreaterThan(5);
    expect(j.fit).toBeGreaterThan(0);
    expect(j.tracks.some((t: { id: string }) => ['7', '8', '4'].includes(t.id))).toBe(false);
    expect((r.structuredContent?.steps as unknown[]).length).toBe(j.tracks.length);
    const like = json(await call('build_set', { like: 'last', genre: '' }));
    expect(like.basedOn.date).toBe('2024-12-01');
    const ids = j.tracks.map((t: { id: string }) => t.id).reverse();
    const re = json(await call('build_set', { trackIds: ids }));
    expect(re.tracks.map((t: { id: string }) => t.id)).toEqual(ids);
  });

  it('plan_transitions, gig_insights, smart_crates', async () => {
    const p = json(await call('plan_transitions', { from: '1', to: '3' }));
    expect(p.transitions).toHaveLength(1);
    expect(p.transitions[0].blendBars).toBeGreaterThan(0);
    expect(p.transitions[0].technique).toBeTruthy();
    const g = await call('gig_insights');
    expect(json(g).totalSessions).toBe(2);
    expect(g.structuredContent?.view).toBe('gigs');
    const one = json(await call('gig_insights', { session: 'last' }));
    expect(one.tracks).toHaveLength(3);
    const c = json(await call('smart_crates'));
    expect(c.crates.length).toBeGreaterThan(0);
    const crate = json(await call('smart_crates', { crate: c.crates[0].id, save: true }));
    expect(crate.tracks.length).toBeGreaterThan(0);
    expect(crate.playlistFile).toMatch(/\.m3u8$/);
  });

  it('routes to a requested track, teaches mixes, and plans by venue', async () => {
    const r = await call('suggest_next_tracks', { track: '1', toward: '3', maxTempoShiftPct: 16 });
    if (!r.isError) {
      const routes = json(r).routes;
      expect(routes[0].tracks[0].id).toBe('1');
      expect(routes[0].tracks[routes[0].tracks.length - 1].id).toBe('3');
      expect(r.structuredContent?.view).toBe('set');
    } else {
      expect(r.content[0]!.text).toMatch(/No route/);
    }
    const t = json(await call('plan_transitions', { from: '1', to: '3', explain: true }));
    expect(t.transitions[0].whyItWorks.length).toBeGreaterThan(2);
    const v = await call('build_set', { venue: 'wedding', length: 5 });
    expect(v.isError).toBeFalsy();
    expect(json(v).venue.name).toMatch(/Wedding/);
    expect((await call('build_set', { venue: 'moon base' })).isError).toBe(true);
  });

  it('gig_prep checks a set and writes a printable sheet; usb_library reads a stick', async () => {
    const usb = join(ROOT, 'packages', 'core', 'test', 'fixtures', 'usb');
    const r = await call('gig_prep', { trackIds: ['1', '2', '3'], usb, venue: 'club', date: '2026-12-31' });
    expect(r.isError).toBeFalsy();
    const g = json(r);
    expect(g.tracks).toBe(3);
    expect(g.verdict).toBeTruthy();
    expect(g.usb.missing).toBe(3);
    expect(existsSync(g.sheetFile)).toBe(true);
    expect(r.structuredContent?.view).toBe('prep');
    const u = await call('usb_library', { drive: usb });
    expect(json(u).tracks).toBe(2);
    const c = json(await call('usb_library', { drive: usb, compare: 'all' }));
    expect(c.onlyOnStick).toBe(2);
    expect(json(await call('usb_library', { drive: usb, query: 'demo track 2' })).total).toBe(1);
    expect((await call('usb_library', { drive: '/no/such/drive' })).isError).toBe(true);
  });

  it('recaps a gig with a card, digs crates, suggests merges and tags', async () => {
    const r = await call('gig_insights', { session: 'last', card: true, title: 'Test Club' });
    const g = json(r);
    expect(g.highlights.length).toBeGreaterThan(1);
    expect(existsSync(g.cardFile)).toBe(true);
    expect(String((r.structuredContent?.recap as { card: string }).card)).toContain('<svg');
    const dig = await call('smart_crates', { like: '1' });
    expect(dig.isError).toBeFalsy();
    expect(json(dig).crate).toMatch(/Dug up/);
    const h = json(await call('library_health', { mergeDuplicates: true, suggestTags: true }));
    expect(Array.isArray(h.mergeChanges)).toBe(true);
    for (const c of h.mergeChanges) expect(c.op).toBe('mergeTracks');
    expect(Array.isArray(h.tagChanges)).toBe(true);
  });

  it('track_preview is panel-only and explains a missing file', async () => {
    const { tools } = await client.listTools();
    const pv = tools.find((t) => t.name === 'track_preview')!;
    expect((pv._meta as { ui: { visibility: string[] } }).ui.visibility).toEqual(['app']);
    const r = await call('track_preview', { track: '1', at: 'drop' });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent?.audio).toBeNull();
    expect(String(r.structuredContent?.note)).toMatch(/missing/);
  });

  it('imports a pasted playlist, plans a USB export, and shows the set history timeline', async () => {
    const first = json(await call('search_tracks', { limit: 2 })).tracks as Array<{ artist: string; title: string }>;
    const text = [...first.map((t) => `${t.artist} - ${t.title}`), 'Nobody Real - Not In This Library 9000'].join('\n');
    const imp = json(await call('import_playlist', { text, name: 'Pasted' }));
    expect(imp.tracks).toBe(3);
    expect(imp.matched).toBeGreaterThanOrEqual(2);
    expect(imp.missing).toBe(1);
    expect(imp.missingTracks[0].beatport).toMatch(/^https:\/\/www\.beatport\.com\/search\?q=/);
    expect(imp.changes[0]).toMatchObject({ op: 'createPlaylist', name: 'Pasted' });
    expect(imp.savedSet.id).toBeTruthy();
    const noArgs = await call('import_playlist', {});
    expect(noArgs.isError).toBe(true);

    const stick = mkdtempSync(join(tmpdir(), 'rbc-stick-'));
    const plan = json(await call('export_to_usb', { drive: stick, setId: imp.savedSet.id }));
    // The fixture's audio files aren't on disk, so nothing can be copied, and nothing is written.
    expect(plan.blocked).toMatch(/can go on a stick|can't go/);
    expect(existsSync(join(stick, 'PIONEER'))).toBe(false);

    const tl = await call('set_history', { grain: 'quarter' });
    expect(tl.isError).toBeFalsy();
    const t = json(tl);
    expect(t.sessions === 0 || Array.isArray(t.periods)).toBe(true);
  });

  it('makes DJ Wrapped, a set page with tracklists, and a health score with a before-and-after', async () => {
    const wr = await call('dj_wrapped', { djName: 'Tester <b>' });
    expect(wr.isError).toBeFalsy();
    const w = json(wr);
    if (w.pageFile) {
      const page = readFileSync(w.pageFile, 'utf8');
      expect(page).toContain('Tester &lt;b&gt;');
      expect(page).not.toContain('Tester <b>');
      expect((wr.structuredContent?.cards as unknown[]).length).toBeGreaterThan(3);
    } else expect(w.note).toMatch(/no play history/i);
    expect((await call('dj_wrapped', { year: 2001 })).isError || w.note).toBeTruthy();

    const s = json(await call('share_set', { trackIds: ['1', '2', '3', '4'], title: 'Test: night', recordingLength: '20:00', hide: [2], link: 'https://youtu.be/abc' }));
    expect(existsSync(s.pageFile)).toBe(true);
    expect(s.length).toBe('20:00');
    expect(s.tracklists.map((t: { for: string }) => t.for)).toEqual(['YouTube chapters', 'Mixcloud', '1001Tracklists']);
    expect(s.tracklists[0].text).toMatch(/^0:00 .+\n\d+:\d\d ID - ID\n/);
    expect(readFileSync(s.tracklists[1].file, 'utf8')).toBe(s.tracklists[1].text);
    const one = json(await call('share_set', { trackIds: ['1', '2'], formats: ['mixcloud'] }));
    expect(one.tracklists).toHaveLength(1);
    expect(one.pageFile).toBeUndefined();
    for (const bad of [{ recordingLength: 'soon' }, { link: 'javascript:alert(1)' }, { hide: [99] }]) expect((await call('share_set', { trackIds: ['1', '2'], ...bad })).isError).toBe(true);

    const h = json(await call('health_score'));
    expect(h.score).toBeGreaterThan(0);
    expect(h.compared).toMatch(/First score/);
    expect(existsSync(h.pageFile)).toBe(true);
    expect(json(await call('health_score')).compared).toMatch(/Nothing has changed/);
  });

  it('serves workflow prompts', async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(expect.arrayContaining(['booth-mode', 'dig-crates', 'get-started', 'next-track', 'plan-gig', 'review-last-gig', 'teach-me', 'tidy-library', 'track-request']));
    const p = await client.getPrompt({ name: 'plan-gig', arguments: { slot: 'warm-up', minutes: '90' } });
    expect(JSON.stringify(p.messages)).toContain('build_set');
  });

  it('friendly error for unknown things', async () => {
    const r = await call('get_track', { track: 'zzzz no such track qqq' });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/No track matches/);
  });
});
