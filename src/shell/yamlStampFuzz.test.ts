// Patrol 1912: eligibility differential fuzz, TS end. The fixture
// (src-tauri/fixtures/yaml-stamp-fuzz.json, seed 1912) pins TS
// grading per generated case and shadow == TS; the Rust test in
// vault.rs asserts the shadow grader against the same fixture, so
// a parseSimple-eligibility divergence on either end (JS trim set,
// LS/PS regex-dot bail, __proto__ prototype state machine, dup/hex
// bail) fails a named case instead of reviving silently.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stampsOf } from '../core/syncGate';
import { splitFrontmatter } from '../core/vault/frontmatter';

interface FuzzCase {
  id: string;
  text: string;
  ts: { explicit: number | null; synthetic: boolean; claim: boolean; error: boolean };
  shadow: { explicit: number | null; synthetic: boolean; claim: boolean; error: boolean; peer: boolean };
}

const fixture = JSON.parse(
  readFileSync(`${process.cwd()}/src-tauri/fixtures/yaml-stamp-fuzz.json`, 'utf8'),
) as { version: number; cases: FuzzCase[] };

describe('yaml stamp eligibility fuzz (TS end)', () => {
  it('400 seeded cases, TS grading matches the pin, shadow pinned to TS', () => {
    expect(fixture.cases.length).toBe(400);
    for (const c of fixture.cases) {
      const split = splitFrontmatter(c.text);
      const stamps = stampsOf(split.data);
      expect(
        {
          explicit: stamps.explicit,
          synthetic: stamps.synthetic,
          claim: stamps.claim,
          error: split.error !== null,
        },
        c.id,
      ).toEqual(c.ts);
      expect(
        {
          explicit: c.shadow.explicit,
          synthetic: c.shadow.synthetic,
          claim: c.shadow.claim,
          error: c.shadow.error,
        },
        c.id,
      ).toEqual(c.ts);
      expect(c.shadow.peer, c.id).toBe(
        c.ts.explicit !== null && c.ts.explicit < 3 && !c.ts.error,
      );
    }
  });
});
