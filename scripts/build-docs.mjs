#!/usr/bin/env node
/**
 * Builds the website into _site/: the landing page (docs/index.html) plus
 * every Markdown guide in docs/ and the project's top-level docs, rendered to
 * HTML with a shared sidebar. Links between Markdown files keep working on
 * GitHub and on the site; links to code go to GitHub. The live demo (web/try)
 * is bundled into _site/try/.
 *
 *   npm run docs:build && npx serve _site
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { execFileSync } from 'node:child_process';
import { buildTry } from '../web/try/build.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Compatibility and benchmark pages are generated from test data first.
execFileSync(process.execPath, [join(root, 'scripts', 'trust-pages.mjs')], { stdio: 'inherit' });
const out = join(root, '_site');
const REPO = 'https://github.com/byw1/rekordbox-mcp';
const TOP = ['README.md', 'CONTRIBUTING.md', 'ROADMAP.md', 'CHANGELOG.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'RELEASING.md', 'CONTRIBUTORS.md', 'SUPPORT.md'];

const NAV = [
  ['For DJs', [['Get started', 'README.md'], ['Try the demo', 'docs/guide/demo.md'], ['Recipes', 'docs/guide/recipes.md'], ['Recipe gallery', 'docs/guide/gallery.md'], ['Convert and repair', 'docs/guide/convert-and-repair.md'], ['Any AI app', 'docs/guide/ai-apps.md'], ['Command line', 'docs/guide/command-line.md'], ['Plugins', 'docs/guide/plugins.md'], ['Stream Deck', 'docs/guide/streamdeck.md'], ['Windows', 'docs/windows.md'], ['Linux', 'docs/guide/linux.md'], ['Troubleshooting', 'docs/troubleshooting.md'], ['Getting help', 'SUPPORT.md'], ['Accessibility', 'docs/accessibility.md'], ['Privacy', 'docs/privacy.md']]],
  ['Reference', [['Claude tools', 'docs/reference/tools.md'], ['Changelog', 'CHANGELOG.md']]],
  ['Trust', [['Compatibility', 'docs/compatibility.md'], ['Real-gear tests', 'docs/hardware-tests.md'], ['How it compares', 'docs/comparison.md'], ['Benchmarks', 'docs/benchmarks.md'], ['Signed installers', 'docs/signing.md']]],
  ['Contribute', [['Contributing', 'CONTRIBUTING.md'], ['Contributors', 'CONTRIBUTORS.md'], ['Architecture', 'docs/guide/architecture.md'], ['Roadmap', 'ROADMAP.md'], ['Plugin API RFC', 'docs/rfcs/0001-plugin-api.md'], ['Translating', 'docs/translating.md'], ['Remote mode design', 'docs/remote-mode.md'], ['Community setup', 'docs/community-setup.md'], ['Releasing', 'RELEASING.md'], ['Publishing', 'docs/publishing.md'], ['Security', 'SECURITY.md'], ['Code of conduct', 'CODE_OF_CONDUCT.md']]],
];

/** Repo path of a Markdown page → its path on the site. */
function sitePath(repoPath) {
  if (repoPath === 'README.md') return 'start.html';
  const p = repoPath.startsWith('docs/') ? repoPath.slice(5) : repoPath;
  if (p.endsWith('README.md')) return p.replace(/README\.md$/, 'index.html');
  return p.replace(/\.md$/, '.html');
}

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const pages = [
  ...TOP.filter((f) => existsSync(join(root, f))),
  ...walk(join(root, 'docs'))
    .map((p) => relative(root, p).split('\\').join('/'))
    .filter((p) => p.endsWith('.md') && !p.startsWith('docs/listing/')),
];
const pageSet = new Set(pages);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'docs'), out, { recursive: true, filter: (src) => !src.endsWith('.md') });
// Images the top-level README uses
mkdirSync(join(out, 'assets'), { recursive: true });
cpSync(join(root, 'packages/mcp/assets/icon.png'), join(out, 'assets/icon.png'));

const css = `
:root{--bg:#141413;--panel:#1f1f1d;--fg:#f3f1ea;--muted:#a7a39a;--line:#34332f;--accent:#ff5a36;color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:var(--accent)}header{border-bottom:1px solid var(--line);padding:14px 24px;display:flex;gap:10px;align-items:center}
header a{color:var(--fg);text-decoration:none;font-weight:650;display:flex;gap:10px;align-items:center}header img{width:28px;height:28px;border-radius:7px}
.layout{display:grid;grid-template-columns:240px minmax(0,1fr);max-width:1180px;margin:0 auto}
aside{padding:24px;border-right:1px solid var(--line);position:sticky;top:0;align-self:start;max-height:100vh;overflow:auto}
aside h4{margin:18px 0 6px;font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}
aside a{display:block;color:var(--fg);text-decoration:none;padding:4px 8px;border-radius:6px;font-size:15px}aside a:hover{background:var(--panel)}aside a.on{background:var(--panel);color:var(--accent)}
main{padding:32px 48px 80px;min-width:0}h1{font-size:36px;letter-spacing:-.02em;line-height:1.15}h2{margin-top:2em;padding-top:.6em;border-top:1px solid var(--line)}
code{background:var(--panel);border:1px solid var(--line);border-radius:5px;padding:1px 5px;font-size:.9em}
pre{line-height:1.35;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px;overflow:auto}pre code{border:0;padding:0}
table{border-collapse:collapse;width:100%;display:block;overflow:auto;font-size:15px}th,td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}th{background:var(--panel)}
img{max-width:100%}blockquote{border-left:3px solid var(--accent);margin:0;padding:2px 16px;color:var(--muted)}
footer{color:var(--muted);font-size:14px;margin-top:60px;border-top:1px solid var(--line);padding-top:16px}
@media(max-width:820px){.layout{grid-template-columns:1fr}aside{position:static;border-right:0;border-bottom:1px solid var(--line);max-height:none}main{padding:24px}}`;

function rewriteHref(href, fromRepo) {
  if (/^([a-z]+:|#|\/\/)/i.test(href)) return href;
  const [p, hash] = href.split('#');
  if (!p) return href;
  const target = posix.normalize(posix.join(posix.dirname(fromRepo), p)).replace(/\/$/, '');
  const suffix = hash ? `#${hash}` : '';
  const fromSite = posix.dirname(sitePath(fromRepo));
  if (pageSet.has(target)) return posix.relative(fromSite, sitePath(target)) + suffix;
  if (pageSet.has(`${target}/README.md`)) return posix.relative(fromSite, sitePath(`${target}/README.md`)) + suffix;
  if (target.startsWith('docs/') && !target.endsWith('.md') && existsSync(join(root, target))) return posix.relative(fromSite, target.slice(5)) + suffix || '.';
  if (target === 'packages/mcp/assets/icon.png') return posix.relative(fromSite, 'assets/icon.png');
  const kind = existsSync(join(root, target)) && statSync(join(root, target)).isDirectory() ? 'tree' : 'blob';
  return `${REPO}/${kind}/main/${target}${suffix}`;
}

const slug = (s) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-');

for (const page of pages) {
  const md = readFileSync(join(root, page), 'utf8');
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const text = this.parser.parseInline(tokens);
        return `<h${depth} id="${slug(text)}">${text}</h${depth}>\n`;
      },
    },
  });
  let body = marked.parse(md);
  // Rewrite every link and image once, whether it came from Markdown or raw HTML.
  body = body.replace(/(src|href)="([^"]+)"/g, (m, attr, v) => `${attr}="${rewriteHref(v, page)}"`);
  const title = /^#\s+(.+)$/m.exec(md)?.[1]?.replace(/<[^>]+>/g, '') || 'Rekordbox Companion';
  const sp = sitePath(page);
  const rel = (p) => posix.relative(posix.dirname(sp), p) || posix.basename(p);
  const nav = NAV.map(([h, items]) => `<h4>${h}</h4>` + items.map(([label, p]) => `<a href="${rel(sitePath(p))}"${p === page ? ' class="on"' : ''}>${label}</a>`).join('')).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Rekordbox Companion</title><link rel="icon" href="${rel('img/icon.png')}"><style>${css}</style></head><body>
<header><a href="${rel('index.html')}"><img src="${rel('img/icon.png')}" alt="">Rekordbox Companion</a></header>
<div class="layout"><aside>${nav}</aside><main>${body}
<footer><a href="${REPO}/edit/main/${page}">Edit this page on GitHub</a> · MIT licence · Not affiliated with AlphaTheta or Pioneer DJ.</footer></main></div></body></html>`;
  mkdirSync(join(out, dirname(sp)), { recursive: true });
  writeFileSync(join(out, sp), html);
}
// The live demo: the real server and panel, bundled for the browser.
await buildTry(join(out, 'try'));
console.log(`_site/: ${pages.length} pages and the live demo (try/)`);
