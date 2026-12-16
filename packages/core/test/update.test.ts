import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { checkForUpdate, compareVersions, updateCheckDisabled } from '../src/update.js';

const release = (tag: string, extra: Record<string, unknown> = {}) =>
  vi.fn(async () => new Response(JSON.stringify({ tag_name: tag, html_url: `https://github.com/x/releases/${tag}`, ...extra }), { status: 200 }));

describe('compareVersions', () => {
  it('orders versions, including v-prefixes, 4-part Stream Deck versions and pre-releases', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('v1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.2.0', '0.2.0.0')).toBe(0);
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('garbage', '1.0.0')).toBe(0);
  });
});

describe('checkForUpdate', () => {
  const env = {} as NodeJS.ProcessEnv;

  it('reports a newer release and caches it for a day', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'rbc-upd-'));
    const fetchImpl = release('v0.3.0');
    let t = 1_000_000;
    const info = await checkForUpdate({ current: '0.2.0', cacheDir, fetchImpl: fetchImpl as never, now: () => t, env });
    expect(info).toMatchObject({ current: '0.2.0', latest: '0.3.0', available: true });
    t += 60 * 60 * 1000;
    await checkForUpdate({ current: '0.2.0', cacheDir, fetchImpl: fetchImpl as never, now: () => t, env });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    t += 24 * 60 * 60 * 1000;
    await checkForUpdate({ current: '0.2.0', cacheDir, fetchImpl: fetchImpl as never, now: () => t, env });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('sends nothing identifying', async () => {
    const fetchImpl = release('v0.1.0');
    await checkForUpdate({ current: '0.1.0', cacheDir: mkdtempSync(join(tmpdir(), 'rbc-upd-')), fetchImpl: fetchImpl as never, env });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/byw1/rekordbox-mcp/releases/latest');
    expect(Object.keys(init.headers as Record<string, string>).sort()).toEqual(['Accept', 'User-Agent']);
    expect(init.method ?? 'GET').toBe('GET');
  });

  it('says up to date when the release is not newer', async () => {
    const info = await checkForUpdate({ current: '0.3.0.0', cacheDir: mkdtempSync(join(tmpdir(), 'rbc-upd-')), fetchImpl: release('v0.3.0') as never, env });
    expect(info?.available).toBe(false);
  });

  it('ignores drafts and pre-releases', async () => {
    const info = await checkForUpdate({ current: '0.1.0', cacheDir: mkdtempSync(join(tmpdir(), 'rbc-upd-')), fetchImpl: release('v9.0.0', { prerelease: true }) as never, env });
    expect(info).toBeNull();
  });

  it('never throws: offline or rate-limited returns null', async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), 'rbc-upd-'));
    const offline = vi.fn(async () => { throw new TypeError('fetch failed'); });
    expect(await checkForUpdate({ current: '0.1.0', cacheDir, fetchImpl: offline as never, env })).toBeNull();
    const limited = vi.fn(async () => new Response('{}', { status: 403 }));
    expect(await checkForUpdate({ current: '0.1.0', cacheDir, fetchImpl: limited as never, env })).toBeNull();
  });

  it('is off with RBC_NO_UPDATE_CHECK and makes no request', async () => {
    const fetchImpl = release('v9.0.0');
    expect(updateCheckDisabled({ RBC_NO_UPDATE_CHECK: '1' })).toBe(true);
    expect(updateCheckDisabled({ RBC_NO_UPDATE_CHECK: 'false' })).toBe(false);
    expect(await checkForUpdate({ current: '0.1.0', fetchImpl: fetchImpl as never, env: { RBC_NO_UPDATE_CHECK: '1' } })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
