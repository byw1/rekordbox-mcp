/** How to add the server to each AI app: `rekordbox-companion setup <app>`. Guide: docs/guide/ai-apps.md. */
import { fileURLToPath } from 'node:url';

export interface Launch {
  command: string;
  args: string[];
}

/** The command an AI app should run: npx for an installed package, this very file for a copy built from source. */
export function launchCommand(cliUrl: string, flags: string[], os: string = process.platform): Launch {
  const file = fileURLToPath(cliUrl);
  if (/[\\/]node_modules[\\/]rekordbox-companion[\\/]/.test(file)) {
    const npx = ['npx', '-y', 'rekordbox-companion', ...flags];
    // Apps start programs without a shell, and on Windows npx is a script that needs one.
    return os === 'win32' ? { command: 'cmd', args: ['/c', ...npx] } : { command: npx[0]!, args: npx.slice(1) };
  }
  return { command: 'node', args: [file, ...flags] };
}

const shellWord = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const line = (l: Launch): string => [l.command, ...l.args].map(shellWord).join(' ');
const servers = (l: Launch): string => JSON.stringify({ mcpServers: { rekordbox: l } }, null, 2);

interface AppGuide {
  name: string;
  /** Suggest the small tool set (local models). */
  small?: boolean;
  steps: (l: Launch) => string;
}

export const APPS: Record<string, AppGuide> = {
  'claude-desktop': {
    name: 'Claude desktop app',
    steps: (l) => `Easiest: download Rekordbox-Companion.mcpb from the latest release and double-click it.\nBy hand: Settings → Developer → Edit Config, add this, then restart Claude:\n\n${servers(l)}`,
  },
  'claude-code': { name: 'Claude Code', steps: (l) => `Run:\n\nclaude mcp add --scope user rekordbox -- ${line(l)}` },
  cursor: { name: 'Cursor', steps: (l) => `Add this to ~/.cursor/mcp.json (merge it if the file exists):\n\n${servers(l)}` },
  vscode: { name: 'VS Code', steps: (l) => `Run:\n\ncode --add-mcp ${shellWord(JSON.stringify({ name: 'rekordbox', type: 'stdio', ...l }))}` },
  codex: { name: 'ChatGPT desktop app and Codex', steps: (l) => `Run (the ChatGPT desktop app and Codex share this setting):\n\ncodex mcp add rekordbox -- ${line(l)}\n\nOr in the ChatGPT desktop app: Settings → MCP servers → Add server → STDIO, with the command\n\n${line(l)}` },
  gemini: { name: 'Gemini CLI', steps: (l) => `Add this to ~/.gemini/settings.json (merge it if the file exists):\n\n${servers(l)}` },
  antigravity: { name: 'Google Antigravity', steps: (l) => `Add this to ~/.gemini/config/mcp_config.json (merge it if the file exists):\n\n${servers(l)}` },
  lmstudio: { name: 'LM Studio (local models)', small: true, steps: (l) => `In LM Studio: Program tab → Install → Edit mcp.json, then add:\n\n${servers(l)}` },
  other: { name: 'Any other MCP app', steps: (l) => `Most apps take this in their MCP settings:\n\n${servers(l)}\n\nIf yours asks for a command instead:\n\n${line(l)}` },
};

export function setupText(app: string, cliUrl: string, flags: string[]): string | null {
  const guide = APPS[app];
  if (!guide) return null;
  const all = guide.small && !flags.includes('--tools') ? ['--tools', 'small', ...flags] : flags;
  return `${guide.name}\n\n${guide.steps(launchCommand(cliUrl, all))}`;
}
