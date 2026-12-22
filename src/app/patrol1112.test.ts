// patrol 1112 (2026-12-22) old-red four: attack first, then fix.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseFlatIcon } from './components/flatIcons';

describe('patrol1112 old reds', () => {
  it('icon:constructor and other prototype keys are not icons', () => {
    expect(parseFlatIcon('icon:constructor')).toBeNull();
    expect(parseFlatIcon('icon:tostring')).toBeNull();
    expect(parseFlatIcon('icon:hasownproperty')).toBeNull();
  });

  it('custom emoji load enforces the byte cap on read, not only on add', () => {
    const source = readFileSync('src/app/customEmoji.ts', 'utf8');
    const readFn = source.slice(source.indexOf('async function read('), source.indexOf('export function loadCustomEmoji'));
    expect(readFn).toContain('MAX_EMOJI_BYTES');
  });

  it('shell title does not hardcode the synthetic demo name', () => {
    const source = readFileSync('src/main.tsx', 'utf8');
    expect(source).not.toContain('Aldermere demo (synthetic data only)');
  });

  it('cloud copy excludes the vault deleted folder', () => {
    const source = readFileSync('src-tauri/src/vault.rs', 'utf8');
    const fn = source.slice(source.indexOf('fn copy_excluded'), source.indexOf('fn copy_tree('));
    expect(fn).toContain('".morrow/deleted"');
  });
});
