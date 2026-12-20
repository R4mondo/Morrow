// Raymond 2026-12-20: logo mark, Antigravity-style sidebar, transparent
// AI-panel toggle with the panel closed (not resident) by default.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const shell = readFileSync(path.join(here, 'Shell.tsx'), 'utf8');
const css = readFileSync(path.join(here, 'shell.css'), 'utf8');
// last rule wins in this file's phase-layered cascade
const lastBlock = (selector: string) => {
  const blocks = [...css.matchAll(new RegExp(`\\${selector}\\{([^}]*)\\}`, 'g'))];
  return blocks.at(-1)?.[1] ?? '';
};

describe('logo + sidebar + panel toggle (2026-12-20)', () => {
  it('right AI panel is closed by default, not resident', () => {
    expect(shell).toContain('useState(false);\n  const [quote');
    expect(shell).not.toMatch(/const \[rightOpen, setRightOpen\] = useState\(true\)/);
  });

  it('panel toggle has no background fill or frame at rest', () => {
    const rest = lastBlock('.whoop-panel-toggle');
    expect(rest).toContain('background:transparent');
    expect(rest).toContain('border:0');
    expect(rest).not.toContain('backdrop-filter');
  });

  it('sidebar selection is a neutral light capsule, not blue', () => {
    expect(css).toMatch(/--w-selected:#d[0-9a-f]{5}/i);
    const sel = css.match(/--w-selected:(#[0-9a-f]{6})/i)?.[1] ?? '';
    const [r, , b] = [1, 3, 5].map((i) => parseInt(sel.slice(i, i + 2), 16));
    expect(Math.abs(r! - b!)).toBeLessThanOrEqual(6);
    expect(lastBlock('.whoop-nav button.on,.whoop-nav-settings.on')).toContain(
      'background:var(--w-selected)',
    );
  });

  it('logo mark renders in the rail top, swap-able component', () => {
    expect(shell).toContain("from './logo'");
    expect(shell).toContain('<WhoopMark');
    const logo = readFileSync(path.join(here, 'logo.tsx'), 'utf8');
    expect(logo).toContain('<svg');
    expect(logo).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);
  });
});
