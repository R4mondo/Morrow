// wave81 (kimi26): updateSection is the generic rewrite behind the
// Settings rename/show controls, and it applied any Partial it was
// handed verbatim. Two invariants other paths keep were bypassed:
// a rename longer than 60 chars was stored whole (the Settings input
// has no maxLength) yet read() slices names to 60 on load, so the
// name silently changed on restart — wave19 excluded the 60 cap only
// because creation and load shared it, and rename shared neither.
// And the Partial type let a caller write `pages` directly, putting
// a page in two sections at once past wave80's one-section rule.
// updateSection had never been attacked (only registered wave80).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ text: null as string | null }));
vi.mock('../app/platform/desktop', () => ({
  desktop: {
    vault: {
      readText: async () => store.text,
      apply: async (ops: Array<{ text: string }>) => {
        store.text = ops[0]!.text;
      },
    },
  },
}));

type Section = { id: string; name: string; hidden: boolean; pages: string[] };
const seed = (sections: Section[]) => {
  store.text = JSON.stringify({ sections });
};
const section = (id: string, pages: string[]): Section => ({ id, name: id, hidden: false, pages });

async function open() {
  vi.resetModules();
  const mod = await import('../app/sidebarSections');
  await mod.loadSidebarSections();
  return mod;
}

beforeEach(() => {
  store.text = null;
});

describe('wave81: updateSection keeps the invariants other paths keep', () => {
  it('A1: a rename past 60 chars is capped at write, not silently on reload', async () => {
    seed([section('work', ['p1'])]);
    const mod = await open();
    await mod.updateSection('work', { name: 'x'.repeat(80) });
    expect(mod.getSidebarSections()[0]?.name).toBe('x'.repeat(60));
    const saved = JSON.parse(store.text!) as { sections: Section[] };
    expect(saved.sections[0]?.name).toBe('x'.repeat(60));
    // and a reload sees the same name the user was shown
    const reopened = await open();
    expect(reopened.getSidebarSections()[0]?.name).toBe('x'.repeat(60));
  });

  it('A2: writing pages through updateSection cannot put a page in two sections', async () => {
    seed([section('work', ['p1']), section('home', ['p2'])]);
    const mod = await open();
    // the type no longer offers pages; a stray runtime caller must not win either
    await mod.updateSection('home', { pages: ['p2', 'p1'] } as never);
    const homes = mod.getSidebarSections().filter((item) => item.pages.includes('p1'));
    expect(homes.map((item) => item.id)).toEqual(['work']);
    expect(mod.getSidebarSections().find((item) => item.id === 'home')?.pages).toEqual(['p2']);
  });

  it('A3: a blank rename does not blank the section name', async () => {
    seed([section('work', ['p1'])]);
    const mod = await open();
    await mod.updateSection('work', { name: '   ' });
    expect(mod.getSidebarSections()[0]?.name).toBe('Section');
  });

  it('B1 guard: an ordinary rename and hide still apply, pages untouched', async () => {
    seed([section('work', ['p1', 'p2']), section('home', ['p3'])]);
    const mod = await open();
    await mod.updateSection('work', { name: 'Matters' });
    await mod.updateSection('work', { hidden: true });
    expect(mod.getSidebarSections()).toEqual([
      { id: 'work', name: 'Matters', hidden: true, pages: ['p1', 'p2'] },
      { id: 'home', name: 'home', hidden: false, pages: ['p3'] },
    ]);
  });

  it('B2 guard: renaming an unknown id changes nothing', async () => {
    seed([section('work', ['p1'])]);
    const mod = await open();
    await mod.updateSection('nope', { name: 'Ghost' });
    expect(mod.getSidebarSections()).toEqual([section('work', ['p1'])]);
  });
});
