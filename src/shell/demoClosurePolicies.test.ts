import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { emptyWorkspace } from '../core/model';
import type { PageMeta } from '../core/model';
import { downgradedClassificationFields, effectiveLevel } from './ai';
import { providerLocalityLabel } from './ai';
import { crossTabWarning, makeTabMessage, parseTabMessage } from './crossTab';

function page(partial: Partial<PageMeta>): PageMeta {
  return {
    id: 'p1', parentId: null, title: 'Imported', kind: 'page',
    createdAt: 1, updatedAt: 1, ...partial,
  } as PageMeta;
}
function insert(p: PageMeta) {
  const r = applyCommand(emptyWorkspace(), {
    type: 'pages.insert', pages: [p],
    docs: { [p.id]: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] } },
  });
  if (!r.ok) throw new Error(r.error);
  return r.value.state.pages[p.id]!;
}

describe('policy 1: imported self-declared low classification defaults to L3', () => {
  it('classification L1 in extra is quarantined to L3 with claim kept', () => {
    const p = insert(page({ extra: { classification: 'L1', keep: 'yes' } }));
    expect(effectiveLevel(p)).toBe('L3');
    expect(p.extra?.importedClassificationClaim).toBe('L1');
    expect(p.extra?.keep).toBe('yes');
  });
  it('case variants, properties and l1 tag are quarantined too', () => {
    expect(effectiveLevel(insert(page({ extra: { Classification: 'l2' } })))).toBe('L3');
    expect(effectiveLevel(insert(page({ properties: { classification: 'L0' } })))).toBe('L3');
    const tagged = insert(page({ tags: ['l1', 'evidence'] }));
    expect(effectiveLevel(tagged)).toBe('L3');
    expect(tagged.tags).toContain('evidence');
    expect(tagged.tags?.map((t) => t.toLowerCase())).not.toContain('l1');
  });
  it('self-declared L3 and unmarked pages are unchanged in level', () => {
    expect(effectiveLevel(insert(page({ extra: { classification: 'L3' } })))).toBe('L3');
    const plain = insert(page({ extra: { note: 'hi' } }));
    expect(plain.extra).toEqual({ note: 'hi' });
  });
});

describe('policy 2: cross-tab last-write-wins is explicit', () => {
  it('other tab message warns; own tab and garbage do not', () => {
    const msg = makeTabMessage('tab-a', 123);
    expect(parseTabMessage(msg)).toEqual({ tabId: 'tab-a', at: 123 });
    expect(crossTabWarning('tab-b', msg)).toContain('another tab');
    expect(crossTabWarning('tab-b', msg)).toContain('last write wins');
    expect(crossTabWarning('tab-a', msg)).toBeNull();
    expect(crossTabWarning('tab-b', 'garbage')).toBeNull();
    expect(crossTabWarning('tab-b', { tabId: 42 })).toBeNull();
  });
});

describe('policy 4: provider locality by endpoint, not name', () => {
  const cfg = {
    cloudEndpoint: 'http://127.0.0.1:9999/v1', cloudModel: 'm',
    ollamaEndpoint: 'https://ollama.example.com', ollamaModel: 'm',
  };
  it('Local mode pointing remote is labelled remote; Demo on loopback is local', () => {
    expect(providerLocalityLabel('local', cfg)).toContain('remote');
    expect(providerLocalityLabel('local', cfg)).toContain('ollama.example.com');
    expect(providerLocalityLabel('local', cfg)).not.toContain('nothing leaves');
    expect(providerLocalityLabel('demo', cfg)).toContain('local');
    expect(providerLocalityLabel('demo', cfg)).toContain('127.0.0.1');
  });
});

describe('D2 regression: downgrade actually releases the quarantine (2026-12-20 attack)', () => {
  it('properties-origin claim: downgrade rewrites properties, level becomes the claim', () => {
    const p = insert(page({ properties: { classification: 'L1', owner: 'team' } }));
    expect(effectiveLevel(p)).toBe('L3');
    const fields = downgradedClassificationFields(p, 'L1');
    const down = { ...p, ...fields };
    expect(effectiveLevel(down)).toBe('L1');
    expect(down.extra.importedClassificationClaim).toBeUndefined();
    expect(down.properties?.owner).toBe('team');
  });
  it('mixed extra+properties with case-variant keys: every bag follows the claim', () => {
    const p = insert(page({
      extra: { Classification: 'L2' },
      properties: { CLASSIFICATION: 'L1' },
    }));
    expect(effectiveLevel(p)).toBe('L3');
    expect(p.extra?.importedClassificationClaim).toBe('L2');
    const down = { ...p, ...downgradedClassificationFields(p, 'L2') };
    expect(effectiveLevel(down)).toBe('L2');
  });
  it('tag-origin claim: properties untouched, level becomes the claim', () => {
    const p = insert(page({ tags: ['l1', 'evidence'], properties: { owner: 'team' } }));
    const fields = downgradedClassificationFields(p, 'L1');
    expect(fields.properties).toBeUndefined();
    expect(effectiveLevel({ ...p, ...fields })).toBe('L1');
  });
  it('full loop through page.setFields (the Shell command path)', () => {
    const r = applyCommand(emptyWorkspace(), {
      type: 'pages.insert',
      pages: [page({ properties: { classification: 'L1' } })],
      docs: { p1: { type: 'doc', content: [] } },
    });
    if (!r.ok) throw new Error(r.error);
    const p = r.value.state.pages.p1!;
    const fields = downgradedClassificationFields(p, 'L1');
    const r2 = applyCommand(r.value.state, {
      type: 'page.setFields', id: 'p1', extra: fields.extra,
      properties: fields.properties, now: 2,
    });
    if (!r2.ok) throw new Error(r2.error);
    expect(effectiveLevel(r2.value.state.pages.p1!)).toBe('L1');
  });
});
