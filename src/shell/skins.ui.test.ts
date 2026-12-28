// @vitest-environment happy-dom
// V3 multi-skin UI regression tests: 4 skin presets, Aa Popover & Settings
// switching, localStorage persistence, data-whoop-skin / ap-skin-* mounting,
// Night Desk dark auto-linkage (with manual light override), collapsed rail
// quick-access icons + vault initials capsule, and single-source token wiring.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setSession } from '../app/workspace';
import { MemoryVault } from '../storage/memoryVault';
import { WorkspaceSession } from '../storage/session';
import { VaultRepository } from '../storage/vaultRepository';
import { APPEARANCE_STORAGE_KEY, loadAppearance } from './appearance';
import { Shell } from './Shell';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const here = path.dirname(fileURLToPath(import.meta.url));
const skinsCss = readFileSync(path.join(here, 'skins.css'), 'utf8');
const railCss = readFileSync(path.join(here, 'polish-rail.css'), 'utf8');
const ribbonSrc = readFileSync(path.join(here, 'DocRibbon.tsx'), 'utf8');

let counter = 0;

async function openMinimalShell() {
  const vault = new MemoryVault({
    'Draft.md': '# Draft Award\n\nClause 14.3 notice period.',
  });
  const opened = await WorkspaceSession.open(new VaultRepository(vault, () => `skin-id-${++counter}`), {
    delayMs: 0,
  });
  if (!opened.ok) throw new Error(opened.error);
  setSession(opened.value);

  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(Shell));
  });
  return {
    host,
    root,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
}

const click = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  });
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe('WOOP V3 multi-skin UI & persistence', () => {
  it('defaults to chambers skin and mounts data-whoop-skin and ap-skin-chambers on .whoop', async () => {
    const { host, unmount } = await openMinimalShell();
    try {
      const rootEl = host.querySelector<HTMLElement>('.whoop')!;
      expect(rootEl).toBeTruthy();
      expect(rootEl.dataset.whoopSkin).toBe('chambers');
      expect(rootEl.dataset.whoopTheme).toBe('light');
      expect(rootEl.classList.contains('ap-skin-chambers')).toBe(true);
    } finally {
      await unmount();
    }
  });

  it('switches all 4 skins from the top-bar Aa popover, persists to localStorage, and links night-desk to dark (with manual light override)', async () => {
    const { host, unmount } = await openMinimalShell();
    try {
      const rootEl = host.querySelector<HTMLElement>('.whoop')!;
      const aaBtn = host.querySelector<HTMLButtonElement>('.ap-capsule')!;
      await click(aaBtn);

      const pop = host.querySelector<HTMLElement>('.ap-pop');
      expect(pop).toBeTruthy();
      expect(pop!.textContent).toContain('Chambers');
      expect(pop!.textContent).toContain('Classic Word');
      expect(pop!.textContent).toContain('Minimal Slate');
      expect(pop!.textContent).toContain('Night Desk');

      // Switch to Classic Word
      await click(pop!.querySelector('[data-skin-option="classic-word"]')!);
      expect(rootEl.dataset.whoopSkin).toBe('classic-word');
      expect(rootEl.classList.contains('ap-skin-classic-word')).toBe(true);
      expect(rootEl.dataset.whoopTheme).toBe('light');
      expect(loadAppearance().skin).toBe('classic-word');

      // Switch to Minimal Slate
      await click(pop!.querySelector('[data-skin-option="minimal-slate"]')!);
      expect(rootEl.dataset.whoopSkin).toBe('minimal-slate');
      expect(rootEl.classList.contains('ap-skin-minimal-slate')).toBe(true);

      // Switch to Night Desk while light -> auto-links to dark
      await click(pop!.querySelector('[data-skin-option="night-desk"]')!);
      expect(rootEl.dataset.whoopSkin).toBe('night-desk');
      expect(rootEl.classList.contains('ap-skin-night-desk')).toBe(true);
      expect(rootEl.dataset.whoopTheme).toBe('dark');
      expect(rootEl.classList.contains('ap-theme-dark')).toBe(true);
      expect(JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY)!)).toMatchObject({
        skin: 'night-desk',
        theme: 'dark',
      });

      // Manual switch back to Light stays allowed on Night Desk
      const lightBtn = [...pop!.querySelectorAll<HTMLButtonElement>('.ap-seg button')].find(
        (b) => b.textContent?.trim() === 'Light',
      )!;
      await click(lightBtn);
      expect(rootEl.dataset.whoopSkin).toBe('night-desk');
      expect(rootEl.dataset.whoopTheme).toBe('light');
      expect(loadAppearance()).toMatchObject({ skin: 'night-desk', theme: 'light' });
    } finally {
      await unmount();
    }
  });

  it('switches skins from Settings -> Appearance and restores persisted skin across remounts', async () => {
    localStorage.setItem(
      APPEARANCE_STORAGE_KEY,
      JSON.stringify({ skin: 'minimal-slate', theme: 'dark' }),
    );
    const { host, unmount } = await openMinimalShell();
    try {
      const rootEl = host.querySelector<HTMLElement>('.whoop')!;
      expect(rootEl.dataset.whoopSkin).toBe('minimal-slate');
      expect(rootEl.dataset.whoopTheme).toBe('dark');

      // Open Settings screen
      const settingsBtn = host.querySelector<HTMLButtonElement>('.whoop-nav-settings')!;
      await click(settingsBtn);

      const skinCard = host.querySelector<HTMLButtonElement>('.ap-panel [data-skin-option="classic-word"]')!;
      expect(skinCard).toBeTruthy();
      await click(skinCard);

      expect(rootEl.dataset.whoopSkin).toBe('classic-word');
      expect(rootEl.classList.contains('ap-skin-classic-word')).toBe(true);
      expect(loadAppearance().skin).toBe('classic-word');
    } finally {
      await unmount();
    }
  });

  it('collapsed left rail keeps compact vault initials capsule and quick-access icon column', async () => {
    const { host, unmount } = await openMinimalShell();
    try {
      const rail = host.querySelector<HTMLElement>('.whoop-rail')!;
      if (!rail.classList.contains('collapsed')) {
        const collapseBtn = rail.querySelector<HTMLButtonElement>('button[aria-label="Collapse sidebar"]')!;
        await click(collapseBtn);
      }
      expect(rail.classList.contains('collapsed')).toBe(true);
      expect(rail.querySelector('.whoop-vault-btn--icon .whoop-vault-badge')).toBeTruthy();
      expect(rail.querySelector('button[aria-label="Search (Cmd+K)"]')).toBeTruthy();
      expect(rail.querySelector('button[aria-label="Chronology"]')).toBeTruthy();
      expect(rail.querySelector('button[aria-label="Files"]')).toBeTruthy();
      expect(rail.querySelector('button[aria-label="Settings"]')).toBeTruthy();
    } finally {
      await unmount();
    }
  });

  it('skins.css bridges embedded Morrow variables, polish-rail defines --rp-surface, and DocRibbon uses 1.5px Fluent Undo/Redo SVGs', () => {
    for (const skin of ['chambers', 'classic-word', 'minimal-slate', 'night-desk']) {
      expect(skinsCss).toContain(`[data-whoop-skin='${skin}']`);
    }
    for (const morrowVar of ['--bg:', '--surface:', '--text:', '--border:', '--accent:']) {
      expect(skinsCss).toContain(morrowVar);
    }
    expect(railCss).toContain('--rp-surface:var(--w-surface');
    expect(ribbonSrc).toContain('function FluentUndoIcon');
    expect(ribbonSrc).toContain('function FluentRedoIcon');
  });
});
