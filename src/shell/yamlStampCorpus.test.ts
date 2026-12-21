// Milestone 13 step 1 (kimi26): shared YAML stamp corpus.
// The same fixture (src-tauri/fixtures/yaml-stamp-corpus.json) is
// read by the Rust peer-gate test in vault.rs, so TS grading and
// peer_may_receive_page are diffed case by case instead of drifting
// apart silently. Expectations pin current behaviour; divergences
// carry a verdict in the fixture (rust-stricter / uncertain /
// agree-special) and are registered in the ledger — this fixture
// changes no grading.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stampsOf } from '../core/syncGate';
import { splitFrontmatter } from '../core/vault/frontmatter';

interface CorpusCase {
  id: string;
  family: string;
  text: string;
  ts: { explicit: number | null; synthetic: boolean; claim: boolean; error: boolean };
  rustPeer: boolean;
  verdict: string;
  shadow: { explicit: number | null; synthetic: boolean; claim: boolean; error: boolean; peer: boolean };
  note?: string;
}

const corpus = JSON.parse(
  readFileSync(`${process.cwd()}/src-tauri/fixtures/yaml-stamp-corpus.json`, 'utf8'),
) as { version: number; cases: CorpusCase[] };

describe('yaml stamp corpus (TS end)', () => {
  it('corpus is non-trivial and every case is classified', () => {
    expect(corpus.cases.length).toBeGreaterThanOrEqual(80);
    const ids = new Set(corpus.cases.map((c) => c.id));
    expect(ids.size).toBe(corpus.cases.length);
    for (const c of corpus.cases) {
      expect(['agree', 'agree-special', 'rust-stricter', 'rust-looser', 'uncertain']).toContain(
        c.verdict,
      );
      // a rust-looser case is a P1 by definition; none may be pinned
      // into the corpus without a ledger registration and a fix queue
      expect(c.verdict, c.id).not.toBe('rust-looser');
      if (c.verdict === 'uncertain') expect(c.note, c.id).toBeTruthy();
    }
  });

  it('TS grading matches the pinned expectation for every case', () => {
    for (const c of corpus.cases) {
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
    }
  });

  it('verdicts are consistent with the two pinned ends', () => {
    // Patrol 1752: the label must not be able to hide a rust-looser
    // case. Rust serving where TS grading would not is looser
    // whatever the verdict says (agree-special / uncertain included);
    // the sole exception is encrypted-cipher, ciphertext shape with
    // no stamp, where serving is the design and the note says so.
    const tsServes = (c: CorpusCase) =>
      c.ts.explicit !== null && c.ts.explicit < 3 && !c.ts.error;
    const rustLooser = (c: CorpusCase) =>
      c.rustPeer && !tsServes(c) && c.id !== 'encrypted-cipher';
    for (const c of corpus.cases) {
      expect(rustLooser(c), c.id).toBe(false);
      if (c.verdict === 'agree') expect(c.rustPeer, c.id).toBe(tsServes(c));
      if (c.verdict === 'rust-stricter') {
        expect(tsServes(c), c.id).toBe(true);
        expect(c.rustPeer, c.id).toBe(false);
      }
      if (c.verdict === 'agree-special' && c.id !== 'encrypted-cipher')
        expect(c.rustPeer, c.id).toBe(tsServes(c));
    }
    // the gate itself, mutation-checked: a mislabelled looser case
    // must be caught, not waved through by its label
    const mutant: CorpusCase = {
      id: 'mutant',
      family: 'mutant',
      text: '---\nclassification: L3\n---\nbody\n',
      ts: { explicit: 3, synthetic: false, claim: false, error: false },
      rustPeer: true,
      verdict: 'agree-special',
      shadow: { explicit: 3, synthetic: false, claim: false, error: false, peer: true },
    };
    expect(rustLooser(mutant)).toBe(true);
  });

  it('shadow grading is never looser than TS, divergences itemized', () => {
    // Milestone 13 step 2: the Rust event-layer shadow grader pins
    // TS-equivalent semantics in the fixture. Serving where TS
    // would not (shadow-looser) must be zero, encrypted-cipher
    // excepted as above; every shadow/scanner divergence is named
    // here so a new one cannot slip in unregistered.
    const tsServes = (c: CorpusCase) =>
      c.ts.explicit !== null && c.ts.explicit < 3 && !c.ts.error;
    for (const c of corpus.cases) {
      expect(c.shadow.peer && !tsServes(c) && c.id !== 'encrypted-cipher', c.id).toBe(false);
      expect(
        {
          explicit: c.shadow.explicit,
          synthetic: c.shadow.synthetic,
          claim: c.shadow.claim,
          error: c.shadow.error,
        },
        c.id,
      ).toEqual(c.ts);
    }
    const looserThanScanner = corpus.cases
      .filter((c) => c.shadow.peer && !c.rustPeer)
      .map((c) => c.id)
      .sort();
    expect(looserThanScanner).toEqual(
      [
        'alias-class-l1',
        'bom',
        'comment-case-dup-empty',
        'crlf-case-dup-empty',
        'dup-empty-class',
        'flow-mapping-l1',
        'hex-bare-case-empty',
        'indented-top-l1',
        'merge-defined',
        'merge-seq',
        'quoted-case-dup-empty',
        'ps-flow-case-empty',
        'proto-empty-blocklist-case-empty',
        'proto-null-seq-case-empty',
        'quoted-class',
        'quoted-other-case-dup-empty',
        'tags-l4',
        'tags-nested-list',
      ].sort(),
    );
    const stricterThanScanner = corpus.cases
      .filter((c) => c.rustPeer && !c.shadow.peer)
      .map((c) => c.id);
    expect(stricterThanScanner).toEqual([]);
  });
});
