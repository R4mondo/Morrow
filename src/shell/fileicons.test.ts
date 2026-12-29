import { describe, expect, it } from 'vitest';
import { FILE_ICON_SRC, FILE_KINDS, fileKindOf } from './fileicons';

describe('fileKindOf', () => {
  it('maps office/pdf/media extensions', () => {
    expect(fileKindOf('Award.docx')).toBe('word');
    expect(fileKindOf('quantum.XLSX')).toBe('excel');
    expect(fileKindOf('slides.pptx')).toBe('ppt');
    expect(fileKindOf('exhibit.pdf')).toBe('pdf');
    expect(fileKindOf('photo.heic')).toBe('image');
    expect(fileKindOf('hearing.mp4')).toBe('video');
    expect(fileKindOf('bundle.zip')).toBe('archive');
  });
  it('defaults vault pages to markdown', () => {
    expect(fileKindOf('C-1 Framework Agreement')).toBe('markdown');
    expect(fileKindOf(null)).toBe('markdown');
    expect(fileKindOf('mystery.xyz', 'unknown')).toBe('unknown');
  });
});

describe('FILE_ICON_SRC', () => {
  it('every kind has a distinct sliced PNG asset', () => {
    const srcs = FILE_KINDS.map((kind) => FILE_ICON_SRC[kind]);
    for (const src of srcs) expect(src.length).toBeGreaterThan(0);
    expect(new Set(srcs).size).toBe(FILE_KINDS.length);
  });
});
