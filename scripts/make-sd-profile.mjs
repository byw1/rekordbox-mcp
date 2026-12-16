// Builds ready-made Stream Deck profiles from packages/streamdeck/profiles/layouts.json.
//
// Elgato does not publish the .streamDeckProfile format, so this writes the
// layout the Stream Deck app (6.x, "ProfilesV2") uses for its own exports, as
// far as the community has documented it: a zip holding <UUID>.sdProfile/
// with a profile manifest and one manifest per page. Until a profile made
// this way has been imported once on a real Stream Deck, the files go to
// out/profiles/ only and are NOT bundled in the plugin (a broken bundled
// profile could stop the plugin installing). See docs/streamdeck.md.
//
// Usage: node scripts/make-sd-profile.mjs [outDir]
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ?? join(root, 'out', 'profiles');
const plugin = JSON.parse(readFileSync(join(root, 'packages/streamdeck/com.byw1.rekordbox-companion.sdPlugin/manifest.json'), 'utf8'));
const { profiles } = JSON.parse(readFileSync(join(root, 'packages/streamdeck/profiles/layouts.json'), 'utf8'));
const PREFIX = `${plugin.UUID}.`;

/** Stable UUIDs (same input, same file) so rebuilding does not change the output. */
function uuid(...parts) {
  const h = createHash('sha256').update(parts.join('|')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
}

function action(profile, pos, spec, controller) {
  const uuidFull = PREFIX + spec.action;
  const def = plugin.Actions.find((a) => a.UUID === uuidFull);
  if (!def) throw new Error(`${profile.file}: unknown action "${spec.action}" at ${pos}`);
  if (!(def.Controllers ?? ['Keypad']).includes(controller)) throw new Error(`${profile.file}: ${def.Name} cannot go on a ${controller}`);
  return {
    ActionID: uuid(profile.file, controller, pos),
    LinkedTitle: true,
    Name: def.Name,
    Plugin: { Name: plugin.Name, UUID: plugin.UUID, Version: plugin.Version },
    Resources: null,
    Settings: spec.settings ?? {},
    State: 0,
    States: (def.States ?? [{}]).map(() => ({})),
    UUID: uuidFull,
  };
}

/** Builds one profile; returns { name, bytes, files } (files: path → JSON, for tests). */
export function buildProfile(profile) {
  const profileId = uuid(profile.file, 'profile');
  const pageId = uuid(profile.file, 'page-1').toLowerCase();
  const controllers = [
    { Type: 'Keypad', Actions: Object.fromEntries(Object.entries(profile.keys ?? {}).map(([pos, spec]) => [pos, action(profile, pos, spec, 'Keypad')])) },
  ];
  if (profile.dials) {
    controllers.push({ Type: 'Encoder', Actions: Object.fromEntries(Object.entries(profile.dials).map(([pos, spec]) => [pos, action(profile, pos, spec, 'Encoder')])) });
  }
  const dir = `${profileId}.sdProfile`;
  const files = {
    [`${dir}/manifest.json`]: {
      Device: { Model: profile.model, UUID: '' },
      Name: 'Rekordbox Companion',
      Pages: { Current: pageId, Default: pageId, Pages: [pageId] },
      Version: '2.0',
    },
    [`${dir}/Profiles/${pageId.toUpperCase()}/manifest.json`]: { Controllers: controllers, Icon: '', Name: '' },
  };
  const bytes = zipSync(Object.fromEntries(Object.entries(files).map(([p, j]) => [p, strToU8(JSON.stringify(j, null, 2))])), { mtime: new Date('2026-01-01T00:00:00Z') });
  return { name: `${profile.file}.streamDeckProfile`, bytes, files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(out, { recursive: true });
  for (const p of profiles) {
    const { name, bytes } = buildProfile(p);
    writeFileSync(join(out, name), bytes);
    console.log(`${join(out, name)} (${p.device}, ${Object.keys(p.keys ?? {}).length} keys${p.dials ? `, ${Object.keys(p.dials).length} dials` : ''})`);
  }
}
