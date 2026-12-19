// the type picked for a property outside a database, when its value alone can not say. a select holds one
// word just as text does, so the choice is kept for the whole vault in .morrow/property-types.json
import { useSyncExternalStore } from 'react';
import { desktop } from './platform/desktop';

export type ChosenType = 'select' | 'url' | 'text';

const FILE = '.morrow/property-types.json';
// a property name is the same name in any case (frontmatter findKey matches
// ignoring case), so keys are kept lowercase, as tag colours are. no
// prototype either: a hand-edited file can carry __proto__ as data
const noPrototype = (): Record<string, ChosenType> => Object.create(null) as Record<string, ChosenType>;
let types: Record<string, ChosenType> = noPrototype();
let loaded: Promise<void> | null = null;
const listeners = new Set<() => void>();

function load(): Promise<void> {
  loaded ??= (async () => {
    try {
      const text = await desktop?.vault?.readText(FILE);
      const raw = text ? (JSON.parse(text) as { types?: Record<string, unknown> }) : null;
      const next: Record<string, ChosenType> = noPrototype();
      for (const [key, value] of Object.entries(raw?.types ?? {}))
        if (value === 'select' || value === 'url' || value === 'text') next[key.toLowerCase()] = value;
      types = next;
      listeners.forEach((listener) => listener());
    } catch {
      // no types chosen yet
    }
  })();
  return loaded;
}

export function usePropertyTypes(): Record<string, ChosenType> {
  void load();
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => types,
  );
}

export async function setPropertyType(key: string, type: ChosenType | null): Promise<void> {
  await load();
  const next = Object.assign(noPrototype(), types);
  if (type) next[key.toLowerCase()] = type;
  else delete next[key.toLowerCase()];
  types = next;
  listeners.forEach((listener) => listener());
  await desktop?.vault?.apply([
    { op: 'write', path: FILE, text: `${JSON.stringify({ types: next }, null, 2)}\n` },
  ]);
}
