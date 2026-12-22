// @vitest-environment happy-dom
// Patrol 1132 (2026-12-22): the neutral shell title removed the only
// resident synthetic label, while the submission draft says the demo
// is labelled on screen. The label must be vault-derived and resident
// in the top bar (every screen, rail collapsed or not), and a real
// vault must never wear it. Same-family prototype keys: customEmoji
// TYPES[ext] and FlatIcon FLAT_ICONS[name] with ext/name=constructor.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { customEmojiType } from '../app/customEmoji';
import { FlatIcon } from '../app/components/flatIcons';
import { SyntheticCapsule } from './controls';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function render(el: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  return host;
}

describe('patrol1132 resident synthetic capsule', () => {
  it('synthetic vault wears a visible capsule', async () => {
    const host = await render(createElement(SyntheticCapsule, { synthetic: true }));
    const capsule = host.querySelector('.whoop-synthetic-capsule');
    expect(capsule).toBeTruthy();
    expect(capsule?.textContent).toContain('Synthetic');
  });

  it('real vault is never mislabelled', async () => {
    const host = await render(createElement(SyntheticCapsule, { synthetic: false }));
    expect(host.querySelector('.whoop-synthetic-capsule')).toBeNull();
    expect(host.textContent).not.toContain('Synthetic');
  });
});

describe('patrol1132 prototype keys', () => {
  it('custom emoji type lookup rejects prototype keys', () => {
    expect(customEmojiType('constructor')).toBeNull();
    expect(customEmojiType('tostring')).toBeNull();
    expect(customEmojiType('hasownproperty')).toBeNull();
    expect(customEmojiType('png')).toBe('image/png');
    expect(customEmojiType('svg')).toBe('image/svg+xml');
  });

  it('FlatIcon with a prototype name falls back to the file icon', async () => {
    const host = await render(createElement(FlatIcon, { name: 'constructor', filled: false }));
    expect(host.querySelector('svg.flat-icon')).toBeTruthy();
  });
});
