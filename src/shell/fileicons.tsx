// File-type artwork for the file centre. Raymond picked version A
// (minimal fine-line, 2026-12-17) from four Gemini-generated sets;
// the contact sheet (files/file-icons/gemini-A-fine-line.jpeg) was
// sliced into 11 transparent PNGs under ./file-icons/, replacing the
// interim hand-drawn SVG family. One warm-grey line language, a
// single muted dot per kind, readable at list size.

import folderPng from './file-icons/folder.png';
import wordPng from './file-icons/word.png';
import excelPng from './file-icons/excel.png';
import pptPng from './file-icons/ppt.png';
import pdfPng from './file-icons/pdf.png';
import markdownPng from './file-icons/markdown.png';
import imagePng from './file-icons/image.png';
import audioPng from './file-icons/audio.png';
import videoPng from './file-icons/video.png';
import archivePng from './file-icons/archive.png';
import unknownPng from './file-icons/unknown.png';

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

export const FILE_ICON_SRC: Record<FileKind, string> = {
  folder: folderPng,
  word: wordPng,
  excel: excelPng,
  ppt: pptPng,
  pdf: pdfPng,
  markdown: markdownPng,
  image: imagePng,
  audio: audioPng,
  video: videoPng,
  archive: archivePng,
  unknown: unknownPng,
};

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
    <img
      className={`fc-art fc-art-${kind}${className ? ` ${className}` : ''}`}
      src={FILE_ICON_SRC[kind]}
      width={size}
      height={size}
      alt=""
      aria-hidden
      draggable={false}
    />
  );
}
