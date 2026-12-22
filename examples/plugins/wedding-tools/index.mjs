// Uses every extension point once. Copy the parts you need.

const DIRTY = /\b(explicit|dirty)\b/i;
const CLEAN = /\b(clean|radio edit|radio mix)\b/i;
const words = (s) => s.toLowerCase().replace(/[([].*?[)\]]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const label = (t) => `${t.artist} - ${t.title}`;

/** @type {(api: import('@rekordbox-companion/plugin-api').PluginTools) => import('@rekordbox-companion/plugin-api').PluginDefinition} */
export default ({ z }) => ({
  tools: [
    {
      name: 'clean_versions',
      title: 'Find clean versions',
      description: 'For each track in a playlist, looks for a clean or radio edit in the library. Use it before weddings, school events and corporate gigs.',
      input: z.object({ playlist: z.string().describe('Playlist name or id') }),
      run({ playlist }, { library }) {
        const tracks = library.playlistTracks(playlist);
        if (!tracks.length) return `There are no tracks in a playlist called "${playlist}".`;
        const clean = new Map(library.tracks.filter((t) => CLEAN.test(t.title)).map((t) => [`${words(t.artist)}|${words(t.title)}`, t]));
        return tracks.map((t) => {
          const edit = CLEAN.test(t.title) ? t : clean.get(`${words(t.artist)}|${words(t.title)}`);
          return { id: t.id, track: label(t), markedExplicit: DIRTY.test(`${t.title} ${t.comment}`), cleanVersion: edit ? { id: edit.id, track: label(edit) } : null };
        });
      },
    },
    {
      name: 'tag_first_dance',
      title: 'Tag first-dance tracks',
      description: 'Suggests adding the My Tag "First dance" to the given tracks. Shows a preview; nothing changes until the DJ agrees.',
      input: z.object({ trackIds: z.array(z.string()).min(1).max(100) }),
      async run({ trackIds }, { proposeEdit }) {
        if (!proposeEdit) return 'Changing the library is turned off.';
        return proposeEdit([{ op: 'addMyTag', trackIds, tag: 'First dance' }]);
      },
    },
  ],

  prompts: [
    {
      name: 'plan-wedding',
      title: 'Plan a wedding',
      description: 'Dinner, first dance and party in one go',
      arguments: { couple: 'What the couple likes', hours: 'How many hours you play' },
      text: ({ couple, hours }) =>
        `Plan ${hours ? `${hours} hours of music` : 'the music'} for a wedding${couple ? `. The couple likes: ${couple}` : ''}. ` +
        'Look at smart_crates (crate "wedding-tools--first-dance"), then call build_set with shape "wedding-tools--wedding-night", then check the playlist with wedding-tools__clean_versions.',
    },
  ],

  crates: [
    {
      id: 'first-dance',
      name: 'First dance ideas',
      description: 'Slower tracks you rated 3 stars or more.',
      build: (library) => library.tracks.filter((t) => t.bpm > 0 && t.bpm < 105 && t.rating >= 3),
    },
  ],

  setShapes: [
    {
      id: 'wedding-night',
      description: 'Dinner, first dance, a long party and a singalong ending',
      curve: (p) => (p < 0.2 ? 3 : p < 0.3 ? 4.5 : p < 0.85 ? 7.5 : 6),
    },
  ],

  exporters: [
    {
      id: 'running_order',
      title: 'Export a running order',
      description: 'A plain-text running order with start times, for the couple or the venue.',
      extension: 'txt',
      write({ name, tracks }) {
        let at = 0;
        const lines = tracks.map((t, i) => {
          const start = `${Math.floor(at / 3600)}:${String(Math.floor((at % 3600) / 60)).padStart(2, '0')}`;
          at += t.durationSec;
          return `${start}  ${i + 1}. ${label(t)}`;
        });
        return `${name}\n\n${lines.join('\n')}\n`;
      },
    },
  ],

  streamDeck: {
    keys: [
      {
        id: 'requests',
        name: 'Request counter',
        face: ({ state }) => ({ label: 'Requests', big: String(state.get('requests') ?? 0), title: 'tap +1', sub: 'hold to reset' }),
        onTap: ({ state }) => state.set('requests', (state.get('requests') ?? 0) + 1),
        onHold: ({ state }) => state.set('requests', 0),
      },
    ],
  },
});
