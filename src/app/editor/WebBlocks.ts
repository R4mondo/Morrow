// links in a page: a website link card, a bookmark card, and a mention chip. opening a page never
// contacts the linked site; links only open in the browser when clicked (Whoop Whoop confidentiality trim)
import { mergeAttributes, Node } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import { t } from '../i18n';
import { openExternal } from '../platform/desktop';

// defence in depth: attrs can arrive from an imported document, so renderHTML
// and node views only ever emit http(s)/mailto hrefs (openExternal already
// guards clicks; exported/static HTML had no guard). Others become '#'.
export function safeHref(url: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(url).replace(/[\u0000-\u0020\u007f]/g, '');
  return /^(https?:|mailto:)/i.test(cleaned) ? cleaned : '#';
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

const globe =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';

// a globe stands for every linked site; the site itself is never contacted for its icon
function siteIcon(_url: string): HTMLElement {
  const holder = document.createElement('span');
  holder.className = 'site-icon';
  holder.innerHTML = globe;
  return holder;
}

// a website link in the page, shown as a static card. the site is never loaded in the page; the card
// only opens it in the browser. the node and its attrs stay so existing documents round-trip unchanged
export const WebEmbed = Node.create({
  name: 'webEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: { default: '' },
      height: { default: null },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'iframe[src]',
        getAttrs: (element) => {
          const src = element.getAttribute('src') ?? '';
          if (!/^https:\/\//i.test(src)) return false;
          const height = Number(element.getAttribute('height'));
          return { src, height: Number.isFinite(height) && height > 0 ? height : null };
        },
      },
      {
        tag: 'div[data-web-embed]',
        getAttrs: (element) => ({ src: element.getAttribute('data-web-embed') }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-web-embed': safeHref(String(node.attrs.src)) }),
      ['a', { href: safeHref(String(node.attrs.src)) }, String(node.attrs.src)],
    ];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div');
      dom.className = 'web-embed';
      dom.contentEditable = 'false';
      const bar = document.createElement('div');
      bar.className = 'web-embed-bar';
      const host = document.createElement('span');
      host.className = 'web-embed-host';
      host.append(siteIcon(String(node.attrs.src)), hostOf(String(node.attrs.src)));
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'link-button small';
      open.textContent = t('editor.web.openInBrowser');
      open.addEventListener('click', () => openExternal(String(node.attrs.src)));
      bar.append(host, open);
      dom.append(bar);
      return {
        dom,
        update: (updated) => updated.type === node.type && updated.attrs.src === node.attrs.src,
        stopEvent: (event) => event.target instanceof HTMLButtonElement,
        ignoreMutation: () => true,
      };
    };
  },
});

// a link as a card: the page's title, what it says about itself, and its site
export const Bookmark = Node.create({
  name: 'bookmark',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      href: { default: '' },
      title: { default: '' },
      description: { default: '' },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-bookmark]',
        getAttrs: (element) => ({
          href: element.getAttribute('data-bookmark'),
          title: element.querySelector('a')?.textContent ?? '',
          description: element.querySelector('p')?.textContent ?? '',
        }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-bookmark': safeHref(String(node.attrs.href)) }),
      ['a', { href: safeHref(String(node.attrs.href)) }, String(node.attrs.title || node.attrs.href)],
      ['p', {}, String(node.attrs.description ?? '')],
    ];
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('a');
      dom.className = 'bookmark-card';
      dom.contentEditable = 'false';
      dom.href = safeHref(String(node.attrs.href));
      const text = document.createElement('span');
      text.className = 'bookmark-text';
      const title = document.createElement('span');
      title.className = 'bookmark-title';
      title.textContent = String(node.attrs.title || hostOf(String(node.attrs.href)));
      text.append(title);
      if (node.attrs.description) {
        const description = document.createElement('span');
        description.className = 'bookmark-description';
        description.textContent = String(node.attrs.description);
        text.append(description);
      }
      const site = document.createElement('span');
      site.className = 'bookmark-site';
      site.append(siteIcon(String(node.attrs.href)), String(node.attrs.href).replace(/^https?:\/\//, ''));
      text.append(site);
      dom.append(text);
      dom.addEventListener('click', (event) => {
        event.preventDefault();
        openExternal(String(node.attrs.href));
      });
      return { dom, ignoreMutation: () => true };
    };
  },
});

// a link drawn as a chip with the title of the page it goes to, among the words of a line
export const LinkMention = Node.create({
  name: 'linkMention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      href: { default: '' },
      title: { default: '' },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'a[data-link-mention]',
        getAttrs: (element) => ({ href: element.getAttribute('href'), title: element.textContent ?? '' }),
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'a',
      mergeAttributes(HTMLAttributes, { href: safeHref(String(node.attrs.href)), 'data-link-mention': '' }),
      String(node.attrs.title || node.attrs.href),
    ];
  },

  renderText({ node }) {
    return String(node.attrs.title || node.attrs.href);
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('a');
      dom.className = 'link-mention';
      dom.contentEditable = 'false';
      dom.href = safeHref(String(node.attrs.href));
      dom.title = String(node.attrs.href);
      dom.append(siteIcon(String(node.attrs.href)));
      const label = document.createElement('span');
      label.textContent = String(node.attrs.title || hostOf(String(node.attrs.href)));
      dom.append(label);
      dom.addEventListener('click', (event) => {
        event.preventDefault();
        openExternal(String(node.attrs.href));
      });
      return { dom, ignoreMutation: () => true };
    };
  },
});

// a link pasted or typed in turned into a mention or a bookmark card, titled with the site's name.
// the linked page is never fetched to fill in its title
export function insertLinkAs(
  editor: Editor,
  from: number,
  to: number,
  url: string,
  kind: 'mention' | 'bookmark',
): void {
  const placeholder = hostOf(url);
  editor
    .chain()
    .focus()
    .deleteRange({ from, to })
    .insertContentAt(
      from,
      kind === 'mention'
        ? { type: 'linkMention', attrs: { href: url, title: placeholder } }
        : { type: 'bookmark', attrs: { href: url, title: placeholder, description: '' } },
    )
    .run();
}
