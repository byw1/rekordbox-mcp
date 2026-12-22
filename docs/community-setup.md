# Community setup: clicks for the repo owner

These are repository settings that can only be changed by the owner in the GitHub web UI.
The files they rely on (discussion templates) are already in the repo. About 10 minutes in total.

## 1. Turn on Discussions (2 min)

1. Open <https://github.com/byw1/rekordbox-mcp/settings> → **General** → **Features**.
2. Tick **Discussions**. GitHub creates default categories.
3. Open the **Discussions** tab → pencil icon next to *Categories* and make these four (the slugs must match the
   template file names in `.github/DISCUSSION_TEMPLATE/` for the forms to appear):

| Category | Slug | Format | Purpose |
|---|---|---|---|
| 📣 Announcements | `announcements` | Announcement (only maintainers post) | Releases, store listings |
| 💡 Ideas | `ideas` | Open-ended discussion | Feature requests; 👍 to vote |
| 🙏 Q&A | `q-a` | Question / Answer | Setup help, with answers marked |
| 🙌 Show and tell | `show-and-tell` | Open-ended discussion | Setups, prompts, sets |

4. Delete the default *General* and *Polls* categories if you don't want them.
5. Pin a welcome post in Announcements: what the project is, link to the download page, "ask for help in Q&A,
   report bugs in Issues".

## 2. Labels (2 min)

**Issues → Labels → New label** for each (colours are suggestions):

| Label | Colour | Use |
|---|---|---|
| `good first issue` | `#7057ff` | Exists by default; keep it |
| `help wanted` | `#008672` | Exists by default; keep it |
| `area: claude` | `#ff5a36` | Claude extension and panels |
| `area: stream-deck` | `#1f6feb` | Stream Deck plugin |
| `area: core` | `#6e7781` | Library reading and writing |
| `area: docs` | `#0e8a16` | Docs and website |
| `windows` | `#0078d4` | Windows-only issues |
| `i18n` | `#c5def5` | Translations |
| `recipe` | `#e99695` | Recipes shared through the form |
| `idea` | `#fbca04` | Used by the Ideas discussion form |

## 3. Repo page polish (3 min)

On the repo's front page, gear icon next to **About**:

- Description: *Talk to your Rekordbox library in Claude, and keep your next track on your Stream Deck.*
- Website: `https://byw1.github.io/rekordbox-mcp/`
- Topics: `rekordbox`, `dj`, `mcp`, `claude`, `stream-deck`, `elgato`, `model-context-protocol`, `music`

**Settings → General → Social preview → Edit → Upload an image:** `docs/listing/gallery-1.png`.

## 4. Protect `main` (2 min)

**Settings → Rules → Rulesets → New branch ruleset**: target `main`, enable *Require a pull request before merging*
and *Require status checks to pass* (pick `build` and both `smoke-mac-windows` jobs, not *Apple Silicon*, which can fail just because GitHub has no free machine), and *Block force pushes*.
Add yourself to the bypass list so you can still fix things in a hurry.

## 5. Security and contributor basics (1 min)

**Settings → Code security:** turn on *Private vulnerability reporting*, *Dependabot alerts* and *Dependabot security updates*.

## Discord?

Not yet. GitHub Discussions keeps questions searchable and next to the code, and costs nothing to moderate.
Revisit once Discussions gets more than a few posts a week; then make a Discord with `#help`, `#show-your-setup`
and `#dev`, and link it from the README and the Announcements welcome post.
