import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script without types
import { buildProfile } from '../../../scripts/make-sd-profile.mjs';
import { MIX_MODES } from '../src/companion.js';
import { ASK_PRESETS } from '../src/ask.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const { profiles } = JSON.parse(readFileSync(join(ROOT, 'packages/streamdeck/profiles/layouts.json'), 'utf8'));

describe('ready-made Stream Deck profiles', () => {
  for (const p of profiles) {
    it(`${p.device}: every key is a real action with valid settings, and the file unzips`, () => {
      const built = buildProfile(p);
      const files = unzipSync(built.bytes);
      const names = Object.keys(files);
      expect(names).toHaveLength(2);
      expect(names[0]).toMatch(/^[0-9A-F-]{36}\.sdProfile\/manifest\.json$/);
      const page = JSON.parse(strFromU8(files[names[1]!]!));
      const actions = page.Controllers.flatMap((c: { Actions: Record<string, unknown> }) => Object.entries(c.Actions));
      expect(actions.length).toBe(Object.keys(p.keys ?? {}).length + Object.keys(p.dials ?? {}).length);
      for (const [pos, a] of actions as Array<[string, { UUID: string; Settings: { mode?: string; preset?: string } }]>) {
        expect(pos).toMatch(/^\d+,\d+$/);
        expect(a.UUID).toMatch(/^com\.byw1\.rekordbox-companion\./);
        if (a.Settings.mode) expect(MIX_MODES.map((m) => m.id)).toContain(a.Settings.mode);
        if (a.Settings.preset) expect(ASK_PRESETS.map((x) => x.id)).toContain(a.Settings.preset);
      }
      // Same input, same bytes: rebuilding never churns the file.
      expect(Buffer.from(buildProfile(p).bytes).equals(Buffer.from(built.bytes))).toBe(true);
    });
  }
});
