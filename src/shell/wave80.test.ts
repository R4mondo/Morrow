// wave80 (kimi26): sidebarSections promises "a page is in one
// section at a time, it moves there from Pages and from any other
// section" (togglePageInSection), but two other ways in broke it:
// addSection(name, pageId) — the page menu's "new section" — left
// the page in its old section too, and placeInSection — dropping a
// page above/below a section root, reachable with a subpage that is
// another section's root — inserted it without taking it out of the
// other section. The page then showed in two sections at once and
// the duplication persisted to .morrow/sidebar-sections.json.
// sidebarSections had only been attacked for load caps (wave17).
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
const pagesOf = (mod: Awaited<ReturnType<typeof open>>) =>
  mod.getSidebarSections().map((item) => [item.id, item.pages] as const);
const homes = (mod: Awaited<ReturnType<typeof open>>, pageId: string) =>
  mod.getSidebarSections().filter((item) => item.pages.includes(pageId)).length;

beforeEach(() => {
  store.text = null;
});

describe('wave80: a page is in one sidebar section at a time', () => {
  it('A1: a new section made for a page takes it out of its old section', async () => {
    seed([section('work', ['p1', 'p2']), section('home', ['p3'])]);
    const mod = await open();
    await mod.addSection('Fresh', 'p1');
    expect(homes(mod, 'p1')).toBe(1);
    expect(pagesOf(mod).slice(0, 2)).toEqual([
      ['work', ['p2']],
      ['home', ['p3']],
    ]);
    expect(mod.getSidebarSections().at(-1)?.pages).toEqual(['p1']);
    // and the file on disk agrees
    const saved = JSON.parse(store.text!) as { sections: Section[] };
    expect(saved.sections.filter((item) => item.pages.includes('p1'))).toHaveLength(1);
  });

  it('A2: dropping a page by a root of another section moves it there', async () => {
    seed([section('work', ['p1', 'p2']), section('home', ['p3', 'p4'])]);
    const mod = await open();
    await mod.placeInSection('home', 'p1', 'p4', 'before');
    expect(homes(mod, 'p1')).toBe(1);
    expect(pagesOf(mod)).toEqual([
      ['work', ['p2']],
      ['home', ['p3', 'p1', 'p4']],
    ]);
  });

  it('B1 guard: toggling into a section already moves the page', async () => {
    seed([section('work', ['p1']), section('home', ['p3'])]);
    const mod = await open();
    await mod.togglePageInSection('home', 'p1');
    expect(pagesOf(mod)).toEqual([
      ['work', []],
      ['home', ['p3', 'p1']],
    ]);
    await mod.togglePageInSection('home', 'p1');
    expect(homes(mod, 'p1')).toBe(0);
  });

  it('B2 guard: reordering inside one section keeps every page once', async () => {
    seed([section('work', ['p1', 'p2', 'p3'])]);
    const mod = await open();
    await mod.placeInSection('work', 'p3', 'p1', 'before');
    expect(pagesOf(mod)).toEqual([['work', ['p3', 'p1', 'p2']]]);
    await mod.placeInSection('work', 'p3', 'p2', 'after');
    expect(pagesOf(mod)).toEqual([['work', ['p1', 'p2', 'p3']]]);
  });

  it('B3 guard: a new section without a page, or for an unsectioned page, disturbs nothing', async () => {
    seed([section('work', ['p1'])]);
    const mod = await open();
    await mod.addSection('Empty');
    await mod.addSection('Fresh', 'p9');
    expect(pagesOf(mod).map(([, pages]) => pages)).toEqual([['p1'], [], ['p9']]);
  });

  it('C1 re-attack: a page duplicated in the file collapses to the section it is moved to', async () => {
    seed([section('work', ['p1', 'p2']), section('home', ['p1', 'p3']), section('away', ['p1'])]);
    const mod = await open();
    await mod.placeInSection('home', 'p1', 'p3', 'after');
    expect(homes(mod, 'p1')).toBe(1);
    expect(pagesOf(mod)).toEqual([
      ['work', ['p2']],
      ['home', ['p3', 'p1']],
      ['away', []],
    ]);
  });

  it('C2 re-attack: toggling a duplicated page out leaves it in no section', async () => {
    seed([section('work', ['p1']), section('home', ['p1', 'p3'])]);
    const mod = await open();
    await mod.togglePageInSection('work', 'p1');
    expect(homes(mod, 'p1')).toBe(0);
    expect(pagesOf(mod)).toEqual([
      ['work', []],
      ['home', ['p3']],
    ]);
  });

  it('C3 re-attack: dropping a duplicated page on a section it is already in repairs the rest', async () => {
    seed([section('work', ['p1', 'p2']), section('home', ['p1'])]);
    const mod = await open();
    await mod.addPageToSection('work', 'p1');
    expect(homes(mod, 'p1')).toBe(1);
    expect(pagesOf(mod)).toEqual([
      ['work', ['p1', 'p2']],
      ['home', []],
    ]);
  });
});
