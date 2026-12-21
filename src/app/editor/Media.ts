import { Extension, mergeAttributes, Node } from '@tiptap/core';
import type { Editor } from '@tiptap/core';
import type { Node as ProseNode, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { FileMeta } from '../../core/model';
import { mimeType } from '../../core/importer';
import { downloadFile, fileUrl, formatBytes, MAX_FILE_BYTES, storeFiles } from '../platform/attachments';
import { desktop, nativeFileUrl, openExternal } from '../platform/desktop';
import { activeRoute } from '../router';
import { selectedBlocks } from './BlockSelect';
import { getSession } from '../workspace';
import { errorMessage } from '../../core/result';
import { toast } from '../ui';
import { t } from '../i18n';
import type { PdfViewHandle } from './PdfView';

export const Image = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      fileId: { default: null, parseHTML: (element) => element.getAttribute('data-file-id') },
      // an image on the web or at a path morrow could not find, kept as written
      src: { default: null, parseHTML: (element) => element.getAttribute('data-src') },
      alt: { default: '', parseHTML: (element) => element.getAttribute('alt') ?? '' },
      // the words under the picture
      caption: {
        default: '',
        parseHTML: (element) =>
          element.getAttribute('data-caption') ??
          element.closest('figure')?.querySelector('figcaption')?.textContent?.trim() ??
          '',
        renderHTML: (attributes) => (attributes.caption ? { 'data-caption': attributes.caption } : {}),
      },
      // where a picture narrower than the page sits, null for the middle
      align: {
        default: null,
        parseHTML: (element) => {
          const value = element.getAttribute('data-align');
          return value === 'left' || value === 'right' ? value : null;
        },
        renderHTML: (attributes) => (attributes.align ? { 'data-align': attributes.align } : {}),
      },
      // the width the picture was dragged to, null to fit the page
      width: {
        default: null,
        parseHTML: (element) => Number(element.getAttribute('width')) || null,
        renderHTML: (attributes) => (attributes.width ? { width: String(attributes.width) } : {}),
      },
    };
  },

  parseHTML() {
    return [
      { tag: 'img[data-file-id]' },
      { tag: 'img[data-src]' },
      // a picture pasted from the web or another app, such as notion, saved into the vault once it lands
      {
        tag: 'img',
        getAttrs: (element) => {
          const src = pastedImageSrc(element);
          const caption = element.closest('figure')?.querySelector('figcaption')?.textContent?.trim() ?? '';
          return src ? { src, alt: element.getAttribute('alt') ?? '', caption } : false;
        },
      },
    ];
  },

  // a picture from the web keeps its address when copied, so other apps can show it too. the vault's own
  // pictures are put in the copy by copyWithImages
  renderHTML({ node, HTMLAttributes }) {
    const src = typeof node.attrs.src === 'string' ? node.attrs.src : '';
    return [
      'img',
      mergeAttributes(HTMLAttributes, {
        'data-file-id': node.attrs.fileId,
        'data-src': node.attrs.src,
        ...(!node.attrs.fileId && /^https?:\/\//i.test(src) ? { src } : {}),
        alt: node.attrs.alt,
      }),
    ];
  },

  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement('figure');
      dom.className = 'image-block is-loading';
      dom.contentEditable = 'false';
      const img = document.createElement('img');
      img.alt = String(node.attrs.alt ?? '');
      img.draggable = false;
      if (node.attrs.fileId) dom.dataset.fileId = String(node.attrs.fileId);
      // a double click shows the picture over the whole window, see Lightbox
      img.addEventListener('dblclick', (event) => {
        event.preventDefault();
        dom.dispatchEvent(new CustomEvent('morrow:lightbox', { bubbles: true, detail: dom }));
      });
      const frame = document.createElement('span');
      frame.className = 'image-frame';
      frame.appendChild(img);
      dom.appendChild(frame);
      const width = typeof node.attrs.width === 'number' ? node.attrs.width : null;
      if (width) img.style.width = `${width}px`;
      const align = node.attrs.align === 'left' || node.attrs.align === 'right' ? node.attrs.align : null;
      if (align) dom.classList.add(`is-align-${align}`);
      // the picture's sides drag to make it smaller or larger. a centred one grows both ways, one set to a
      // side grows from that side
      if (editor.isEditable)
        for (const side of ['left', 'right'] as const) {
          const handle = document.createElement('span');
          handle.className = `image-resize is-${side}`;
          handle.addEventListener('pointerdown', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const startX = event.clientX;
            const start = img.getBoundingClientRect().width;
            const most = dom.getBoundingClientRect().width;
            let next = start;
            const onMove = (move: PointerEvent) => {
              const delta = (move.clientX - startX) * (side === 'right' ? 1 : -1) * (align ? 1 : 2);
              next = Math.round(Math.min(most, Math.max(60, start + delta)));
              img.style.width = `${next}px`;
            };
            const onUp = () => {
              window.removeEventListener('pointermove', onMove);
              window.removeEventListener('pointerup', onUp);
              const pos = getPos();
              if (typeof pos !== 'number' || next === start) return;
              // as wide as the page is the same as no width at all
              const value = next >= most - 2 ? null : next;
              editor.view.dispatch(
                editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, width: value }),
              );
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
          });
          frame.appendChild(handle);
        }
      const src = typeof node.attrs.src === 'string' ? node.attrs.src : null;
      const local = src && !node.attrs.fileId ? localMediaUrl(src) : null;
      if (local) {
        dom.classList.remove('is-loading');
        const kind = mediaKind(src!);
        if (kind === 'audio' || kind === 'video') {
          const player = document.createElement(kind);
          player.controls = true;
          player.preload = 'metadata';
          player.src = local;
          player.addEventListener('error', () => dom.classList.add('is-missing'));
          frame.replaceWith(player);
          return { dom, stopEvent: (event) => event.target === player, ignoreMutation: () => true };
        }
        img.src = local;
        img.addEventListener('error', () => {
          dom.classList.add('is-missing');
          dom.textContent = t('editor.imageNotFound', { src: src! });
        });
        return { dom, ...pictureNotes(dom, frame, node, getPos, editor) };
      }
      if (!node.attrs.fileId && src) {
        // pictures from the web are never fetched; the box only offers to open the address
        dom.classList.remove('is-loading');
        const remote = /^https:\/\//i.test(src);
        const box = document.createElement('div');
        box.className = 'image-remote';
        const label = document.createElement('span');
        label.textContent = remote
          ? t('editor.imageFrom', { host: safeHost(src) })
          : t('editor.imageNotFound', { src });
        box.append(label);
        if (remote) {
          const open = document.createElement('button');
          open.type = 'button';
          open.className = 'button small';
          open.textContent = t('editor.web.openInBrowser');
          open.addEventListener('click', (event) => {
            event.preventDefault();
            openExternal(src);
          });
          box.append(open);
        }
        dom.prepend(box);
        return { dom, ...pictureNotes(dom, frame, node, getPos, editor) };
      }
      img.addEventListener('error', () => {
        dom.classList.add('is-missing');
        dom.textContent = t('editor.imageMissing');
      });
      void fileUrl(String(node.attrs.fileId ?? '')).then((url) => {
        dom.classList.remove('is-loading');
        if (url) img.src = url;
        else {
          dom.classList.add('is-missing');
          dom.textContent = t('editor.imageMissing');
        }
      });
      return { dom, ...pictureNotes(dom, frame, node, getPos, editor) };
    };
  },
});

// the caption under a picture and its alt text, which describes it to someone who can't see it. the caption
// shows when it has words or is asked for from the block's menu, the alt text is behind a small ALT badge
function pictureNotes(
  dom: HTMLElement,
  frame: HTMLElement,
  node: ProseNode,
  getPos: () => number | undefined,
  editor: Editor,
) {
  const save = (attrs: Record<string, unknown>) => {
    const pos = getPos();
    const current = typeof pos === 'number' ? editor.state.doc.nodeAt(pos) : null;
    if (typeof pos !== 'number' || !current || current.type.name !== 'image') return;
    if (Object.entries(attrs).every(([key, value]) => current.attrs[key] === value)) return;
    editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, ...attrs }));
  };
  const caption = document.createElement('figcaption');
  caption.className = 'image-caption';
  caption.textContent = String(node.attrs.caption ?? '');
  caption.dataset.placeholder = t('editor.captionPlaceholder');
  caption.hidden = !node.attrs.caption;
  if (editor.isEditable) {
    caption.contentEditable = 'plaintext-only';
    caption.spellcheck = true;
    caption.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        caption.blur();
      }
    });
    caption.addEventListener('blur', () => {
      const words = (caption.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (!words) caption.hidden = true;
      save({ caption: words });
    });
  }
  dom.appendChild(caption);
  // the block's menu asks for a caption on this picture
  const onAsk = (event: Event) => {
    if (!dom.isConnected || !(event.target instanceof globalThis.Node) || !event.target.contains(dom)) return;
    if ((event as CustomEvent<number>).detail !== getPos()) return;
    caption.hidden = false;
    requestAnimationFrame(() => {
      caption.focus();
      const range = document.createRange();
      range.selectNodeContents(caption);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  };
  document.addEventListener('morrow:caption', onAsk);

  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = `image-alt-badge${node.attrs.alt ? ' has-alt' : ''}`;
  badge.textContent = 'ALT';
  badge.title = node.attrs.alt ? String(node.attrs.alt) : t('editor.altAdd');
  let box: HTMLElement | null = null;
  const close = () => {
    box?.remove();
    box = null;
  };
  badge.addEventListener('mousedown', (event) => event.preventDefault());
  badge.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (box) return close();
    box = document.createElement('div');
    box.className = 'image-alt-box';
    const input = document.createElement('textarea');
    input.rows = 2;
    input.value = String(node.attrs.alt ?? '');
    input.placeholder = t('editor.altPlaceholder');
    input.readOnly = !editor.isEditable;
    input.addEventListener('keydown', (key) => {
      if (key.key === 'Enter' && !key.shiftKey) {
        key.preventDefault();
        input.blur();
      } else if (key.key === 'Escape') {
        key.preventDefault();
        input.value = String(node.attrs.alt ?? '');
        input.blur();
      }
    });
    input.addEventListener('blur', () => {
      if (editor.isEditable) save({ alt: input.value.replace(/\s+/g, ' ').trim() });
      close();
    });
    box.appendChild(input);
    frame.appendChild(box);
    input.focus();
  });
  frame.appendChild(badge);
  const own = (target: EventTarget | null) =>
    target instanceof globalThis.Node &&
    (caption.contains(target) || badge.contains(target) || !!box?.contains(target));
  return {
    stopEvent: (event: Event) => own(event.target),
    // a picture has nothing the editor reads back from it, the caption and alt text are saved by themselves.
    // reading its changes rebuilt the picture each time it loaded
    ignoreMutation: () => true,
    destroy: () => document.removeEventListener('morrow:caption', onAsk),
  };
}

export const FileAttachment = Node.create({
  name: 'fileAttachment',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      fileId: { default: null, parseHTML: (element) => element.getAttribute('data-file-id') },
      name: { default: 'file', parseHTML: (element) => element.textContent ?? 'file' },
      size: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-file-attachment]' }];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-file-attachment': '', 'data-file-id': node.attrs.fileId }),
      String(node.attrs.name ?? 'file'),
    ];
  },

  addNodeView() {
    return ({ node, editor }) => {
      const dom = document.createElement('div');
      dom.className = 'file-block';
      dom.contentEditable = 'false';
      const name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = String(node.attrs.name ?? 'file');
      const meta = document.createElement('span');
      meta.className = 'file-meta';
      meta.textContent = typeof node.attrs.size === 'number' ? formatBytes(node.attrs.size) : '';
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'file-save';
      save.textContent = t('editor.saveACopy');
      save.addEventListener('click', (event) => {
        event.preventDefault();
        void downloadFile(String(node.attrs.fileId ?? ''));
      });
      dom.append(name, meta, save);
      // sound, video and pdfs play right on the page
      const kind = mediaKind(String(node.attrs.name ?? ''));
      if (!kind) return { dom };
      if (kind === 'pdf') return pdfView(dom, String(node.attrs.fileId ?? ''), editor.isEditable);
      const shell = document.createElement('div');
      shell.className = `media-block media-${kind}`;
      shell.contentEditable = 'false';
      const player = document.createElement(kind === 'audio' ? 'audio' : 'video');
      player.controls = true;
      player.preload = 'metadata';
      dom.classList.add('is-compact');
      shell.append(player, dom);
      void fileUrl(String(node.attrs.fileId ?? '')).then((url) => {
        if (url) player.src = url;
        else shell.classList.add('is-missing');
      });
      return {
        dom: shell,
        stopEvent: (event) => event.target === player,
        ignoreMutation: () => true,
      };
    };
  },
});

// a pdf shown by morrow, where its text can be highlighted. the viewer loads with pdf.js the first time a page
// shows a pdf, and anything it still has to save is saved when the block goes away
function pdfView(dom: HTMLElement, fileId: string, editable: boolean) {
  const shell = document.createElement('div');
  shell.className = 'media-block media-pdf is-loading';
  shell.contentEditable = 'false';
  dom.classList.add('is-compact');
  shell.append(dom);
  // the editor lets a block be dragged anywhere on it, which in a pdf would carry the block off rather than
  // select the text to highlight. pressed on the pdf it can't be dragged, from its name row it still can
  shell.addEventListener('pointerdown', (event) => {
    if (event.target instanceof globalThis.Node && dom.contains(event.target)) return;
    const draggable = shell.draggable;
    shell.draggable = false;
    const restore = () => {
      shell.draggable = draggable;
      window.removeEventListener('pointerup', restore, true);
      window.removeEventListener('pointercancel', restore, true);
    };
    window.addEventListener('pointerup', restore, true);
    window.addEventListener('pointercancel', restore, true);
  });
  let handle: PdfViewHandle | null = null;
  let gone = false;
  void import('./PdfView')
    .then(({ mountPdf }) => mountPdf(shell, fileId, editable))
    .then((mounted) => {
      shell.classList.remove('is-loading');
      if (gone) void mounted.destroy();
      else handle = mounted;
    })
    .catch(() => {
      shell.classList.remove('is-loading');
      shell.classList.add('is-missing');
    });
  return {
    dom: shell,
    // the viewer takes its own clicks, keys and selections, the name and save button stay the editor's
    stopEvent: (event: Event) => event.target instanceof globalThis.Node && !dom.contains(event.target),
    ignoreMutation: () => true,
    destroy: () => {
      gone = true;
      void handle?.destroy();
    },
  };
}

// a picture, sound or video elsewhere on the computer, shown from where it is: a file:// address, a full path
// or one relative to the page, like ../Videos/talk.mp4
function localMediaUrl(src: string): string | null {
  const value = src.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^file:/i.test(value) && !/^[a-z]:[\\/]/i.test(value))
    return null;
  let absolute: string;
  if (/^file:/i.test(value)) {
    try {
      absolute = decodeURIComponent(new URL(value).pathname);
    } catch {
      return null;
    }
  } else if (value.startsWith('/') || /^[a-z]:[\\/]/i.test(value)) absolute = value;
  else if (/^\.{1,2}[\\/]/.test(value)) {
    const session = getSession();
    const route = activeRoute();
    const page = route.name === 'page' ? session.pathOf(route.id) : null;
    if (!session.location) return null;
    absolute = `${session.location}/${page ? page.split('/').slice(0, -1).join('/') : ''}/${value}`;
  } else return null;
  const parts: string[] = [];
  for (const part of absolute.replace(/\\/g, '/').split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  // a windows drive keeps its colon, C:/Videos/talk.mp4
  const path = parts
    .map(encodeURIComponent)
    .join('/')
    .replace(/^([a-z])%3A/i, '$1:');
  return nativeFileUrl('local', path);
}

export function mediaKind(name: string): 'audio' | 'video' | 'pdf' | null {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'weba'].includes(extension)) return 'audio';
  if (['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(extension)) return 'video';
  if (extension === 'pdf') return 'pdf';
  return null;
}

function safeHost(src: string): string {
  try {
    return new URL(src).host;
  } catch {
    return 'the web';
  }
}

export function mediaNodes(files: FileMeta[]) {
  return files.map((file) =>
    file.type.startsWith('image/')
      ? { type: 'image', attrs: { fileId: file.id, alt: file.name.replace(/\.[^.]+$/, '') } }
      : { type: 'fileAttachment', attrs: { fileId: file.id, name: file.name, size: file.size } },
  );
}

// Astra R5: rolling stored files back must never fail silently — the
// delete error names the paths that remain in the vault, and the user
// sees them instead of discovering orphans later
async function rollbackStored(ids: string[]): Promise<void> {
  try {
    await getSession().deleteFiles(ids);
  } catch (error) {
    toast(`Stored files could not be removed: ${errorMessage(error)}`, { tone: 'error' });
  }
}

// stores the files first and only then inserts blocks that point at them
export async function insertFiles(
  editor: Editor,
  files: File[],
  at: number | undefined,
  // S11: the owner page is named by the editor that received the
  // files, never guessed from the app route — the Whoop shell sets
  // no route, so its pasted attachments landed ownerless (plaintext
  // beside an encrypted page's ciphertext). 1352: required, so a
  // caller cannot forget it back into existence
  pageId: string | null,
): Promise<void> {
  const stored = await storeFiles(files, pageId);
  if (stored.length === 0) return;
  // 1352 P1: storing is async — if the page locked (or the editor
  // went read-only) meanwhile, do not dispatch into it; roll the
  // stored files back like the destroyed-editor path
  if (editor.isDestroyed || !editor.isEditable) {
    // NO-GO 4: the editor went away while storing — roll back, no orphans
    await rollbackStored(stored.map((file) => file.id));
    return;
  }
  const position = at ?? editor.state.selection.to;
  try {
    // the empty line after the media takes the cursor, so typing never replaces the new block
    editor
      .chain()
      .focus()
      .insertContentAt(Math.min(position, editor.state.doc.content.size), [
        ...mediaNodes(stored),
        { type: 'paragraph' },
      ])
      .run();
  } catch (error) {
    // 4d: insertion threw — stored files would be orphans, roll back;
    // Astra R5: both the insertion error and any cleanup failure show
    await rollbackStored(stored.map((file) => file.id));
    toast(`The files could not be inserted: ${errorMessage(error)}`, { tone: 'error' });
  }
}

function filesFrom(data: DataTransfer | null): File[] {
  return data ? Array.from(data.files) : [];
}

// pictures pasted by address: on the web, held in the address itself, or a file on this computer the way
// word and libreoffice put the pictures among the words they copy
const PASTED_IMAGE = /^(https?:\/\/|data:image\/|file:\/\/)/i;

// an address as pasted, made whole: //host/path, which a web page means as https, gets it written out
export function pastedSrc(src: string): string {
  const trimmed = src.trim();
  return trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
}

// the candidate addresses in a srcset, in order. a candidate is an address with no spaces in it,
// then its size, then a comma, so a comma inside the address itself (the usual cdn transform form)
// is part of the address and only a comma after the size separates candidates
function srcsetUrls(set: string | null): string[] {
  if (!set) return [];
  const urls: string[] = [];
  let rest = set;
  while (rest.trim()) {
    rest = rest.replace(/^[\s,]+/, '');
    const address = /^\S+/.exec(rest)?.[0] ?? '';
    if (!address) break;
    rest = rest.slice(address.length);
    if (address.endsWith(',')) {
      urls.push(address.replace(/,+$/, ''));
      continue;
    }
    urls.push(address);
    const separator = rest.indexOf(',');
    rest = separator < 0 ? '' : rest.slice(separator + 1);
  }
  return urls;
}

// the address of a pasted picture. pages that load pictures as they scroll keep a tiny stand in as its src
// and the real one in data-src, and a picture in several sizes may have only srcset, its first is taken.
// a src that cannot travel (a blob address, a bare relative path) or one held in the address itself
// counts as the stand in whenever a lazy or srcset address stands behind it
const LAZY_SOURCES = ['data-src', 'data-original', 'data-lazy-src', 'data-actualsrc'];
export function pastedImageSrc(element: HTMLElement): string | null {
  const src = pastedSrc(element.getAttribute('src') ?? '');
  const placeholder = !PASTED_IMAGE.test(src) || /^data:image\//i.test(src);
  const lazy = LAZY_SOURCES.map((name) => pastedSrc(element.getAttribute(name) ?? '')).find((value) =>
    /^https?:\/\//i.test(value),
  );
  const sets = [
    element.getAttribute('srcset'),
    ...Array.from(element.parentElement?.matches('picture') ? element.parentElement.children : [])
      .filter((child) => child.tagName === 'SOURCE')
      .map((child) => child.getAttribute('srcset')),
  ];
  const fromSet = sets
    .flatMap(srcsetUrls)
    .map(pastedSrc)
    .find((value) => /^https?:\/\//i.test(value));
  const chosen = placeholder ? (lazy ?? fromSet ?? src) : src;
  return chosen && PASTED_IMAGE.test(chosen) ? chosen : null;
}

// the bytes of a picture pasted by its address, or held in the address itself
async function pastedImage(src: string): Promise<File | null> {
  try {
    const inline = /^data:(image\/[\w.+-]+);base64,(.*)$/is.exec(src);
    if (inline) {
      // S11: cap before decoding — a pasted data: image must not
      // allocate unbounded memory ahead of the store cap
      if (inline[2]!.length > Math.ceil((MAX_FILE_BYTES * 4) / 3) + 4) return null;
      const binary = atob(inline[2]!.replace(/\s+/g, ''));
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      const type = inline[1]!.toLowerCase();
      return new File([bytes], `image.${type.split('/')[1]!.replace('svg+xml', 'svg')}`, { type });
    }
    if (src.startsWith('data:')) return null;
    if (/^file:/i.test(src)) {
      const bytes = await desktop?.readPastedPicture?.(src);
      // 1352 P1: same cap as data: — an oversized file: picture is
      // refused, not stored (the native read itself is unbounded;
      // capping there is queued)
      if (!bytes || bytes.length > MAX_FILE_BYTES) return null;
      const name = decodeURIComponent(src.split(/[\\/]/).pop() ?? '') || 'image.png';
      return new File([bytes.slice().buffer as ArrayBuffer], name, { type: mimeType(name) });
    }
    return null;
  } catch {
    return null;
  }
}

// pictures that came in by address are saved into the vault and pointed at there. a web address is
// never fetched; it stays as a link, with its button to open it in the browser
async function adoptPastedImages(
  editor: Editor,
  sources: string[],
  pageId: string | null,
): Promise<void> {
  for (const src of sources) {
    const file = await pastedImage(src);
    const stored = file ? await storeFiles([file], pageId) : [];
    if (!stored[0]) continue;
    if (editor.isDestroyed || !editor.isEditable) {
      await rollbackStored(stored.map((f) => f.id));
      continue;
    }
    const { tr } = editor.state;
    tr.doc.descendants((node, pos) => {
      if (node.type.name === 'image' && !node.attrs.fileId && node.attrs.src === src)
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, fileId: stored[0]!.id, src: null });
    });
    if (tr.docChanged) editor.view.dispatch(tr);
  }
  // a picture that stayed as a data address would fill the page's markdown with it
  if (editor.isDestroyed || !editor.isEditable) return;
  const { tr } = editor.state;
  tr.doc.descendants((node, pos) => {
    if (node.type.name === 'image' && !node.attrs.fileId && String(node.attrs.src ?? '').startsWith('data:'))
      tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + node.nodeSize));
  });
  if (tr.docChanged) editor.view.dispatch(tr);
}

function pastedSources(slice: Slice): string[] {
  const sources = new Set<string>();
  slice.content.descendants((node) => {
    if (node.type.name === 'image' && !node.attrs.fileId && PASTED_IMAGE.test(String(node.attrs.src ?? '')))
      sources.add(String(node.attrs.src));
  });
  return [...sources];
}

function bytesToBase64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function pictureSize(blob: Blob): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size.width && size.height ? size : null;
  } catch {
    return null;
  }
}

// the browser copies pictures as references only morrow understands. once the copy is done the clipboard is
// written again with the pictures inside it, so pasting into another app brings them along with the words
async function copyWithImages(view: EditorView, slice: Slice): Promise<void> {
  const images: ProseNode[] = [];
  slice.content.descendants((node) => {
    if (node.type.name === 'image' && node.attrs.fileId) images.push(node);
  });
  const lone = slice.content.childCount === 1 && slice.content.firstChild?.type.name === 'image';
  if (images.length === 0 || lone) return;
  // the same html and text the browser was given, so pasting back into morrow still works as before
  const { dom: container, text } = view.serializeForClipboard(slice);
  for (const img of container.querySelectorAll<HTMLImageElement>('img[data-file-id]')) {
    const file = await getSession().getFile(img.dataset.fileId ?? '');
    if (!file) continue;
    img.src = `data:${file.meta.type};base64,${bytesToBase64(file.data)}`;
    // a size in the html of its own, apps that read only the width drew the picture as a thin line
    const size = await pictureSize(new Blob([file.data], { type: file.meta.type }));
    if (size) {
      const width = Math.min(Number(img.getAttribute('width')) || size.width, size.width, 720);
      const height = Math.round((size.height * width) / size.width);
      img.setAttribute('width', String(width));
      img.setAttribute('height', String(height));
      img.style.width = `${width}px`;
      img.style.height = `${height}px`;
    }
  }
  if (desktop?.copyRich) await desktop.copyRich(text, container.innerHTML);
  else
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([container.innerHTML], { type: 'text/html' }),
      }),
    ]);
}

// blocks picked in the margin are copied whole, pictures at either end included, which a text selection
// spread over them would leave out. pictures then go to other apps as part of the copied html
function copyBlocks(view: EditorView, event: ClipboardEvent, cut: boolean): boolean {
  const range = selectedBlocks(view.state);
  const slice = range ? view.state.doc.slice(range.from, range.to) : view.state.selection.content();
  if (!range && view.state.selection.empty) return false;
  let pictures = false;
  slice.content.descendants((node) => {
    if (node.type.name === 'image' && node.attrs.fileId) pictures = true;
    return !pictures;
  });
  // blocks picked in the margin, or words with pictures among them, are written here rather than left to
  // the web view, so the copy with the pictures inside it that follows is the only other write
  if ((range || pictures) && event.clipboardData) {
    const { dom, text } = view.serializeForClipboard(slice);
    event.clipboardData.clearData();
    event.clipboardData.setData('text/html', dom.innerHTML);
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    if (cut) {
      const from = range?.from ?? view.state.selection.from;
      const to = range?.to ?? view.state.selection.to;
      view.dispatch(view.state.tr.delete(from, to).scrollIntoView());
    }
  }
  if (pictures) setTimeout(() => void copyWithImages(view, slice).catch(() => {}), 0);
  return range !== null || pictures;
}

// a picture or video copied in the file manager reaches the page on windows as its name alone. its name is
// held back while morrow asks the system for the file, and goes in as text if there is none
const MEDIA_NAME =
  /^[^\\/:*?"<>|\n]+\.(png|jpe?g|gif|webp|bmp|svg|avif|mp3|wav|ogg|m4a|flac|mp4|webm|mov|m4v|pdf)$/i;
function pasteCopiedFiles(editor: Editor, event: ClipboardEvent, pageId: string | null): boolean {
  const data = event.clipboardData;
  const text = data?.getData('text/plain').trim() ?? '';
  const names = text.split(/\r?\n/).filter(Boolean);
  if (!desktop?.clipboardFiles || data?.getData('text/html') || !names.length) return false;
  if (!names.every((name) => MEDIA_NAME.test(name))) return false;
  event.preventDefault();
  const at = editor.state.selection.from;
  void desktop
    .clipboardFiles()
    .catch(() => [])
    .then((copied) => {
      if (editor.isDestroyed) return;
      if (copied.length) void insertFiles(editor, copied, at, pageId);
      else editor.chain().focus().insertContent(text).run();
    });
  return true;
}

export const FileDrop = Extension.create<{ pageId?: string | null }>({
  name: 'fileDrop',
  addOptions() {
    return { pageId: null };
  },
  addProseMirrorPlugins() {
    const editor = this.editor;
    const pageId = this.options.pageId ?? null;
    return [
      new Plugin({
        key: new PluginKey('fileDrop'),
        props: {
          // pictures in what was pasted are saved once the paste is in
          transformPasted(slice: Slice) {
            const sources = pastedSources(slice);
            if (sources.length) setTimeout(() => void adoptPastedImages(editor, sources, pageId), 0);
            return slice;
          },
          handleDOMEvents: {
            copy: (view: EditorView, event: ClipboardEvent) => copyBlocks(view, event, false),
            cut: (view: EditorView, event: ClipboardEvent) => copyBlocks(view, event, true),
          },
          handlePaste(_view: EditorView, event: ClipboardEvent) {
            const files = filesFrom(event.clipboardData);
            if (files.length === 0) return pasteCopiedFiles(editor, event, pageId);
            // words and pictures copied together come as html, files alongside it are only copies of the pictures
            const html = event.clipboardData?.getData('text/html') ?? '';
            if (html && new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim())
              return false;
            event.preventDefault();
            void insertFiles(editor, files, undefined, pageId);
            return true;
          },
          handleDrop(view: EditorView, event: DragEvent, _slice, moved: boolean) {
            const files = filesFrom(event.dataTransfer);
            if (moved || files.length === 0) return false;
            event.preventDefault();
            const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
            void insertFiles(editor, files, position, pageId);
            return true;
          },
        },
      }),
    ];
  },
});
