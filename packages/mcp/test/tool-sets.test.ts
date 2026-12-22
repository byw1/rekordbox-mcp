import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { launchCommand, PACKAGE } from '../src/app-setup.js';
import { isTextOnly, parseToolSet, tidyArguments } from '../src/tool-sets.js';

describe('tool sets', () => {
  it('uses the full set unless "small" is asked for', () => {
    expect([parseToolSet('small'), parseToolSet(' Small '), parseToolSet(undefined), parseToolSet('tiny')]).toEqual(['small', 'small', 'full', 'full']);
  });

  it('tidies the arguments small models get wrong, and leaves good ones alone', () => {
    const schema = { properties: { limit: { type: 'number' }, save: { type: 'boolean' }, track: { type: 'string' } } };
    expect(tidyArguments({ limit: '5', save: 'True', track: 42 }, schema)).toEqual({ limit: 5, save: true, track: '42' });
    expect(tidyArguments({ limit: null, save: '', track: 'Glue' }, schema)).toEqual({ track: 'Glue' });
    expect(tidyArguments({ limit: 'lots' }, schema)).toEqual({ limit: 'lots' });
    expect(tidyArguments(undefined, schema)).toEqual({});
  });

  it('knows which apps have no panel, however they introduce themselves', () => {
    const connected = (name?: string) => ({ server: { getClientVersion: () => (name ? { name } : undefined), getClientCapabilities: () => ({}) } }) as unknown as McpServer;
    const request = (name: string, extensions = {}) => ({ mcpReq: { envelope: { 'io.modelcontextprotocol/clientInfo': { name }, 'io.modelcontextprotocol/clientCapabilities': { extensions } } } });
    expect(isTextOnly(connected('gemini-cli-mcp-client'), {})).toBe(true);
    expect(isTextOnly(connected('claude-ai'), {})).toBe(false);
    expect(isTextOnly(connected(), request('claude-code'))).toBe(true);
    expect(isTextOnly(connected(), request('codex-mcp-client', { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } }))).toBe(false);
    expect(isTextOnly(connected(), undefined)).toBe(false);
  });
});

it('tells apps to start the installed package with npx, through cmd on Windows', () => {
  const url = pathToFileURL(join(process.cwd(), 'node_modules/rekordbox-companion/server/cli.mjs')).href;
  expect(launchCommand(url, ['--demo'], 'linux')).toEqual({ command: 'npx', args: ['-y', PACKAGE, '--demo'] });
  expect(launchCommand(url, [], 'win32')).toEqual({ command: 'cmd', args: ['/c', 'npx', '-y', PACKAGE] });
  const brew = 'file:///opt/homebrew/Cellar/rekordbox-companion/0.4.0/libexec/lib/node_modules/rekordbox-companion/server/cli.mjs';
  expect(launchCommand(brew, ['--read-only'], 'darwin')).toEqual({ command: '/opt/homebrew/bin/rekordbox-companion', args: ['--read-only'] });
  expect(launchCommand(url, [], 'win32', 'C:\\Tools\\rekordbox-companion.exe')).toEqual({ command: 'C:\\Tools\\rekordbox-companion.exe', args: [] });
});
