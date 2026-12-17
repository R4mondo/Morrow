import { describe, expect, it } from 'vitest';
import { FILE_KINDS, fileIconSvg, fileKindOf } from './fileicons';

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

describe('fileIconSvg', () => {
  it('every kind renders non-empty svg markup', () => {
    for (const kind of FILE_KINDS) expect(fileIconSvg(kind).length).toBeGreaterThan(80);
  });
});
