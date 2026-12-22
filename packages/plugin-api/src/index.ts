/** For plugin authors: types, definePlugin and z. The apps use ./host. */
import * as z from 'zod/v4';
import type { PluginDefinition } from './types.js';

export * from './types.js';
export { z };

/** Returns the definition unchanged; it exists so your editor can check it. */
export function definePlugin(definition: PluginDefinition): PluginDefinition {
  return definition;
}
