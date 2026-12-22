/** @type {import('@rekordbox-companion/plugin-api').PluginDefinition} */
export default {
  crates: [
    {
      id: 'long-players',
      name: 'Long players',
      description: 'Tracks over 7 minutes, for long blends and bathroom breaks.',
      build: (library) => library.tracks.filter((t) => t.durationSec > 7 * 60),
    },
  ],
};
