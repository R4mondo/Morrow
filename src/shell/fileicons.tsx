// Unified file-type artwork for the file centre (Raymond 2026-12-17:
// the old blue folder / plain doc looked ugly). One warm, restrained
// family matching the shell's warm-grey gradient: soft paper page,
// muted type colour, a single bold glyph readable at 28px. Drawn as
// inline SVG (crisp at every size, no raster assets, no emoji, no
// copied vendor artwork — letters/glyphs only).
//
// fileIconSvg() returns the inner SVG markup so the same artwork can
// be exported as standalone .svg files (files/file-icons/) and used
// inline by <FileArt>.

export type FileKind =
  | 'folder'
  | 'word'
  | 'excel'
  | 'ppt'
  | 'pdf'
  | 'markdown'
  | 'image'
  | 'audio'
  | 'video'
  | 'archive'
  | 'unknown';

export const FILE_KINDS: FileKind[] = [
  'folder',
  'word',
  'excel',
  'ppt',
  'pdf',
  'markdown',
  'image',
  'audio',
  'video',
  'archive',
  'unknown',
];

const EXT_KIND: Record<string, FileKind> = {
  doc: 'word',
  docx: 'word',
  odt: 'word',
  rtf: 'word',
  xls: 'excel',
  xlsx: 'excel',
  ods: 'excel',
  csv: 'excel',
  ppt: 'ppt',
  pptx: 'ppt',
  odp: 'ppt',
  key: 'ppt',
  pdf: 'pdf',
  md: 'markdown',
  markdown: 'markdown',
  txt: 'markdown',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  heic: 'image',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  flac: 'audio',
  ogg: 'audio',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
};

/** kind from a filename / title / source-file hint; vault pages are
 *  Markdown documents unless a hint says otherwise */
export function fileKindOf(hint: string | null | undefined, fallback: FileKind = 'markdown'): FileKind {
  if (!hint) return fallback;
  const ext = hint.trim().toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1];
  return (ext && EXT_KIND[ext]) || fallback;
}

const INK = '#4a4238';
const PAPER = '#fffdf8';
const PAPER_EDGE = '#ddd3c2';

/** soft page with folded corner; glyph drawn by caller */
const page = (accent: string, glyph: string) => `
  <path d="M30 8h24l14 14v58a6 6 0 0 1-6 6H30a6 6 0 0 1-6-6V14a6 6 0 0 1 6-6Z" fill="${PAPER}" stroke="${PAPER_EDGE}" stroke-width="1.6"/>
  <path d="M54 8v12a2 2 0 0 0 2 2h12Z" fill="#efe7d8" stroke="${PAPER_EDGE}" stroke-width="1.3"/>
  <rect x="24" y="64" width="44" height="7" fill="${accent}" opacity="0.16"/>
  ${glyph}`;

const badge = (accent: string, label: string) => `
  <circle cx="34" cy="70" r="14" fill="${accent}"/>
  <circle cx="34" cy="70" r="14" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-width="1.4"/>
  <text x="34" y="75.5" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif" font-size="15" font-weight="700" fill="#ffffff">${label}</text>`;

const lines = (accent: string) => `
  <g stroke="${accent}" stroke-width="3" stroke-linecap="round" opacity="0.55">
    <path d="M34 32h24"/><path d="M34 41h24"/><path d="M34 50h15"/>
  </g>`;

export function fileIconSvg(kind: FileKind): string {
  switch (kind) {
    case 'folder':
      return `
  <defs>
    <linearGradient id="fi-folder-back" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#c99a55"/><stop offset="1" stop-color="#a87c3e"/>
    </linearGradient>
    <linearGradient id="fi-folder-front" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#eec987"/><stop offset="1" stop-color="#d9ab5e"/>
    </linearGradient>
  </defs>
  <path d="M10 78V26a7 7 0 0 1 7-7h17l8 9h37a7 7 0 0 1 7 7v43a7 7 0 0 1-7 7H17a7 7 0 0 1-7-7Z" fill="url(#fi-folder-back)"/>
  <rect x="19" y="20" width="58" height="40" rx="3" fill="#fffdf8" opacity="0.94"/>
  <g stroke="#cbbfa8" stroke-width="2.6" stroke-linecap="round"><path d="M27 29h42"/><path d="M27 36h30"/></g>
  <path d="M7 44a8 8 0 0 1 8-8h66a8 8 0 0 1 8 8v34a8 8 0 0 1-8 8H15a8 8 0 0 1-8-8Z" fill="url(#fi-folder-front)"/>
  <path d="M7 48a8 8 0 0 1 8-8h66a8 8 0 0 1 8 8" fill="none" stroke="#ffffff" stroke-opacity="0.5" stroke-width="1.8"/>`;
    case 'word':
      return page('#2b579a', `${lines('#2b579a')}${badge('#2b579a', 'W')}`);
    case 'excel':
      return page(
        '#217346',
        `<g fill="none" stroke="#217346" stroke-width="2.4" opacity="0.75">
           <rect x="34" y="28" width="26" height="24" rx="2"/>
           <path d="M34 36h26M34 44h26M42.7 28v24M51.3 28v24"/>
         </g>${badge('#217346', 'X')}`,
      );
    case 'ppt':
      return page(
        '#c7502b',
        `<circle cx="47" cy="40" r="12" fill="none" stroke="#c7502b" stroke-width="2.6" opacity="0.8"/>
         <path d="M47 40V28a12 12 0 0 1 10.4 18Z" fill="#c7502b" opacity="0.85"/>${badge('#c7502b', 'P')}`,
      );
    case 'pdf':
      return page(
        '#b3372c',
        `${lines('#b3372c')}
         <rect x="24" y="63" width="44" height="13" fill="#b3372c"/>
         <text x="46" y="73.5" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif" font-size="10.5" font-weight="700" letter-spacing="1.5" fill="#ffffff">PDF</text>`,
      );
    case 'markdown':
      return page(
        INK,
        `<text x="46" y="48" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif" font-size="21" font-weight="700" fill="${INK}">M</text>
         <path d="M54 42v10m0 0-4-4m4 4 4-4" fill="none" stroke="${INK}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    case 'image':
      return `
  <rect x="14" y="18" width="68" height="56" rx="7" fill="${PAPER}" stroke="${PAPER_EDGE}" stroke-width="1.6"/>
  <circle cx="66" cy="34" r="6" fill="#d9ab5e"/>
  <path d="M14 66l20-22 13 13 9-9 26 26v0a7 7 0 0 1-7 7H21a7 7 0 0 1-7-7Z" fill="#7d8b6a"/>
  <path d="M14 66l20-22 13 13 9-9 26 26" fill="none" stroke="#5f6d4f" stroke-width="2" stroke-linejoin="round"/>`;
    case 'audio':
      return page(
        '#6b5b95',
        `<path d="M52 26v26" stroke="#6b5b95" stroke-width="3" stroke-linecap="round"/>
         <path d="M52 26c4 1 8 3 10 7" fill="none" stroke="#6b5b95" stroke-width="3" stroke-linecap="round"/>
         <ellipse cx="45" cy="54" rx="8" ry="6" fill="#6b5b95" transform="rotate(-18 45 54)"/>`,
      );
    case 'video':
      return `
  <rect x="12" y="22" width="72" height="52" rx="9" fill="#3c3833"/>
  <rect x="12" y="22" width="72" height="52" rx="9" fill="none" stroke="#57504a" stroke-width="1.6"/>
  <path d="M42 36l20 12-20 12Z" fill="#f2e7d3"/>`;
    case 'archive':
      return page(
        '#8a6d3b',
        `<g fill="#8a6d3b">
           <rect x="43" y="14" width="7" height="6" rx="1"/><rect x="43" y="24" width="7" height="6" rx="1"/>
           <rect x="43" y="34" width="7" height="6" rx="1"/><rect x="43" y="44" width="7" height="6" rx="1"/>
         </g>
         <rect x="40" y="54" width="13" height="17" rx="4" fill="none" stroke="#8a6d3b" stroke-width="3"/>`,
      );
    case 'unknown':
      return page(
        '#8d8578',
        `<text x="46" y="54" text-anchor="middle" font-family="ui-sans-serif,system-ui,sans-serif" font-size="30" font-weight="700" fill="#8d8578">?</text>`,
      );
  }
}

export function FileArt({
  kind,
  size = 72,
  className,
}: {
  kind: FileKind;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={`fc-art fc-art-${kind}${className ? ` ${className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 96 96"
      aria-hidden
      focusable="false"
      dangerouslySetInnerHTML={{ __html: fileIconSvg(kind) }}
    />
  );
}
