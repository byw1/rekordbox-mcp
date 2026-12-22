/** Panel view for things to post: image cards, text to paste, and what to fix first. */
import type { App } from '@modelcontextprotocol/ext-apps';
import { t } from './i18n.js';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function viewShare(d: Any, esc: (s: unknown) => string): string {
  const cards = (d.cards as Any[]) ?? [];
  const texts = (d.texts as Any[]) ?? [];
  const fixes = (d.fixes as Any[]) ?? [];
  // Card SVGs come from our own server, which escapes every track and artist name in them.
  return `<header><h1>${esc(d.title)}</h1><p class="sub">${esc(d.subtitle ?? '')}</p></header>
    <div class="cards" tabindex="0" role="group" aria-label="${esc(d.title)}">${cards.map((c, i) => `<figure>${c.svg}<button data-save="${i}" hidden>${esc(t('share.save'))}</button></figure>`).join('')}</div>
    ${fixes.length ? `<ul class="fixes">${fixes.map((f) => `<li><b>${esc(f.label)}</b> <span class="chip">${esc(t('share.gain', { n: f.gain }))}</span><div class="sub">${esc(f.fix)}</div></li>`).join('')}</ul>` : ''}
    ${texts.map((x, i) => `<section class="paste"><h2>${esc(x.name)}</h2><pre tabindex="0">${esc(x.text)}</pre><button data-copy="${i}">${esc(t('share.copy'))}</button></section>`).join('')}
    ${d.pageFile ? `<p class="sub">${esc(t('share.page'))} <code>${esc(d.pageFile)}</code></p>` : ''}
    <p class="sub" id="share-msg" role="status"></p>`;
}

/** Draws an SVG to a PNG and returns it as base64. */
async function toPng(svg: SVGSVGElement): Promise<string> {
  const { width, height } = svg.viewBox.baseVal;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(img, 0, 0, width, height);
  return canvas.toDataURL('image/png').split(',')[1]!;
}

async function copyText(text: string, pre: HTMLElement): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard access is often blocked inside the chat: select the text and use the old way.
    getSelection()?.selectAllChildren(pre);
    return document.execCommand('copy');
  }
}

export function bindShare(d: Any, root: HTMLElement, app: App): void {
  if (d.view !== 'share') return;
  const msg = root.querySelector<HTMLElement>('#share-msg')!;
  const canDownload = !!app.getHostCapabilities()?.downloadFile;
  root.querySelectorAll<HTMLButtonElement>('[data-save]').forEach((btn) => {
    btn.hidden = !canDownload;
    btn.addEventListener('click', async () => {
      try {
        const blob = await toPng(btn.parentElement!.querySelector('svg')!);
        const name = `${(d.cards as Any[])[Number(btn.dataset.save)]!.id}.png`;
        const res = await app.downloadFile({ contents: [{ type: 'resource', resource: { uri: `file:///${encodeURIComponent(name)}`, mimeType: 'image/png', blob } }] });
        msg.textContent = res.isError ? t('share.failed') : '';
      } catch {
        msg.textContent = t('share.failed');
      }
    });
  });
  root.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      if (await copyText((d.texts as Any[])[Number(btn.dataset.copy)]!.text as string, btn.previousElementSibling as HTMLElement)) btn.textContent = t('share.copied');
    }),
  );
}
