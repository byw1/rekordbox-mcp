# Use it with any AI app

Rekordbox Companion is an [MCP](https://modelcontextprotocol.io) server, so any AI app that supports MCP can use it, not only Claude.
The answers are the same everywhere. The in-chat panel (waveforms, buttons, drag to reorder) appears only in apps that support MCP Apps; elsewhere you get text.

**Claude desktop app?** You don't need this page: [install the extension](../../README.md#set-up-about-a-minute) with a double-click.

## Before you start

- [Node.js](https://nodejs.org) 20 or newer.
- The `rekordbox-companion` command. Once it is on npm there is nothing to install: `npx` fetches it. If npm says the package doesn't exist yet, [run it from the source](#run-it-from-the-source).
- Your Rekordbox library is found automatically. To use another one, or a USB stick, add `--library "/path/to/it"`. No Rekordbox at all? Add `--demo` for a made-up library.

Let the command write the settings for you. It prints exactly what to paste:

```bash
npx -y rekordbox-companion setup cursor
```

Swap `cursor` for `claude-code`, `vscode`, `codex`, `gemini`, `antigravity`, `lmstudio`, `claude-desktop` or `other`.
Add `--read-only` if the AI should never be able to change your library.

Then ask your AI app: *"Check my Rekordbox setup."*

## App by app

### Claude Code

```bash
claude mcp add --scope user rekordbox -- npx -y rekordbox-companion
```

### Cursor

Put this in `~/.cursor/mcp.json` (create it if needed), then check that **rekordbox** is on under **Customize** in the sidebar:

```json
{
  "mcpServers": {
    "rekordbox": { "command": "npx", "args": ["-y", "rekordbox-companion"] }
  }
}
```

### VS Code

```bash
code --add-mcp '{"name":"rekordbox","type":"stdio","command":"npx","args":["-y","rekordbox-companion"]}'
```

Or without a terminal: open the Command Palette, run **MCP: Add Server**, pick **Command (stdio)** and enter `npx -y rekordbox-companion`.

### ChatGPT desktop app and Codex

They share one setting, so do this once:

```bash
codex mcp add rekordbox -- npx -y rekordbox-companion
```

Or in the ChatGPT desktop app: **Settings → MCP servers → Add server → STDIO**, enter `npx -y rekordbox-companion`, save and restart.

ChatGPT in the browser can't start programs on your computer, so it can't use this.

### Gemini CLI

Put this in `~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "rekordbox": { "command": "npx", "args": ["-y", "rekordbox-companion"] }
  }
}
```

Google has moved free and personal accounts from Gemini CLI to Antigravity. If that's you, use the next section.

### Google Antigravity

Same block as Gemini CLI, in `~/.gemini/config/mcp_config.json`.

### Any other app

Use the command `npx` with the arguments `-y rekordbox-companion`. Most apps take the same `mcpServers` block as Cursor.

### On Windows

Many apps can't start `npx` directly on Windows. Use the command `cmd` with the arguments `/c npx -y rekordbox-companion`. `setup` prints it that way for you.

## Local models, with no AI subscription

Everything can run on your own computer: the model, the tools and your library.

The full set of 40 tools takes about 13,000 tokens before you've asked anything, and small models get lost in it. Start the server with **`--tools small`** for ten simple tools that take about 1,000: search, track details, next track, set planning, playlists, past gigs, now playing, library overview and setup check. They can't change your library.

### LM Studio

**Program** tab → **Install** → **Edit mcp.json**, then add:

```json
{
  "mcpServers": {
    "rekordbox": { "command": "npx", "args": ["-y", "rekordbox-companion", "--tools", "small"] }
  }
}
```

Pick a model marked for tool use, and load it with a context length of 8,192 or more.

### Ollama

Ollama runs the model; you also need a chat app that connects models to MCP servers, such as [ollmcp](https://github.com/jonigl/mcp-client-for-ollama). Give that app the same block as LM Studio above.

On most computers Ollama gives models only 4,096 tokens of context. Raise it in the Ollama app's settings, or start it with:

```bash
OLLAMA_CONTEXT_LENGTH=8192 ollama serve
```

We asked local models six everyday questions, such as "What should I play after Fever by DJ Glass?" and "Plan a 45 minute techno set", with `--tools small` and an 8,192 context, on a computer with no graphics card:

| Model | Picked the right tool, and it worked | Time per question |
|---|---|---|
| `llama3.2:3b` | 6 of 6 | 11 to 44 seconds |
| `qwen2.5:3b` | 6 of 6 | 11 to 49 seconds |
| `qwen3:4b` | Not finished | Over 5 minutes on the first question |

Qwen 3 is a "thinking" model: it reasons at length before every answer. Without a graphics card, pick a model that doesn't.
Six questions is a small test, and small models can still garble details in their reply, so check anything important in Rekordbox.
The full tool set is about 13,000 tokens, so it doesn't fit in an 8,192 context at all.

## What we tested

Checked on 22 December 2026, on Linux, with the made-up sample library.

| App | Version | Tested? |
|---|---|---|
| Claude Code | 2.1.355 | ✅ Connected, ran a search, and the reply reached the model as intended |
| Codex CLI | 0.179.0 | ✅ Same |
| Gemini CLI | 0.74.1 | ✅ Same |
| Ollama | 0.40.25 | ✅ Real answers from two local models (above), using our own small test client |
| VS Code | latest | 🟡 It accepted the `code --add-mcp` command. Not tried in Copilot chat |
| Claude desktop app | | 🟡 The extension is tested the way the app starts it. Not clicked through in the app |
| ChatGPT desktop app | | ❌ Not tested. It shares Codex's settings, per OpenAI's docs |
| Cursor | | ❌ Not tested. Steps follow its docs |
| Google Antigravity | | ❌ Not tested. Steps follow its docs |
| LM Studio | | ❌ Not tested. Steps follow its docs |
| ollmcp | | ❌ Not tested |

For Claude Code, Codex and Gemini CLI, a stand-in replaced the online model, so this proves the connection and the tools, not how well each company's model uses them.

Got one of the untested ones working, or not? [Tell us](https://github.com/byw1/rekordbox-mcp/issues/new) and we'll update the table.

## Run it from the source

```bash
git clone https://github.com/byw1/rekordbox-mcp && cd rekordbox-mcp
npm ci && npm run build
node packages/mcp/dist/bundle/server/cli.mjs setup cursor
```

`setup` notices it isn't the npm version and prints settings that point at this copy.

## If something's wrong

- **No tools show up.** Run `npx -y rekordbox-companion check` in a terminal. If that works, restart the AI app fully.
- **The AI makes up tracks.** Common with small local models. Use `--tools small`, a longer context, or a bigger model.
- **It can't find the library.** See [troubleshooting](../troubleshooting.md), or [Linux](linux.md).
