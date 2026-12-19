// wave92: editor/Spelling.ts (never attacked before; grep of all
// karpathy-wave ledgers shows zero hits for "Spelling"). Encoded promise:
// "a word added to the dictionary or the languages changing are checked
// again everywhere" — forgetSpelling() clears verdicts so words are
// re-asked. But a spellCheck batch already in flight when the language
// changes (or a word is added) still writes its verdicts on return:
// the old language's answer resurrects over the cleared cache, and the
// re-ask that forgetSpelling triggered was filtered out by the `waiting`
// set, so the stale verdict is never corrected. Same for add-to-
// dictionary: forgetSpelling(word) sets it known, the in-flight batch
// then overwrites it back to wrong.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(
  () =>
    [] as Array<{
      words: string[];
      resolve: (v: { wrong: string[]; missing: string[] }) => void;
      reject: (e: unknown) => void;
    }>,
);

vi.mock('./platform/desktop', () => ({
  desktop: {
    spellCheck: (words: string[]) =>
      new Promise<{ wrong: string[]; missing: string[] }>((resolve, reject) => {
        calls.push({ words: [...words], resolve, reject });
      }),
  },
}));
vi.mock('./platform/preferences', () => ({
  getPreferences: () => ({ spellcheck: true }),
  subscribePreferences: () => () => {},
}));

import { forgetSpelling, misspelledIn } from './editor/Spelling';

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  forgetSpelling();
});
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe('wave92 spelling verdict races', () => {
  it('A1 language change during flight: old verdict cannot resurrect', async () => {
    expect(misspelledIn('alphaone')).toEqual([]);
    await vi.advanceTimersByTimeAsync(120);
    expect(calls).toHaveLength(1); // old-language batch in flight
    forgetSpelling(); // languages changed: check again everywhere
    expect(misspelledIn('alphaone')).toEqual([]);
    await vi.advanceTimersByTimeAsync(120);
    expect(calls.length).toBeGreaterThanOrEqual(2); // re-asked, not waiting-filtered
    calls[calls.length - 1]!.resolve({ wrong: [], missing: [] }); // new language knows it
    await settle();
    calls[0]!.resolve({ wrong: ['alphaone'], missing: [] }); // old answer lands late
    await settle();
    expect(misspelledIn('alphaone')).toEqual([]);
  });

  it('A2 add-to-dictionary during flight: known verdict not overwritten', async () => {
    misspelledIn('bravotwo');
    await vi.advanceTimersByTimeAsync(120);
    expect(calls).toHaveLength(1);
    forgetSpelling('bravotwo'); // user added it to the dictionary
    calls[0]!.resolve({ wrong: ['bravotwo'], missing: [] });
    await settle();
    expect(misspelledIn('bravotwo')).toEqual([]);
  });

  it('A3 forget before the batch is sent: one send, verdict applies', async () => {
    misspelledIn('charliethree');
    forgetSpelling();
    misspelledIn('charliethree');
    await vi.advanceTimersByTimeAsync(120);
    expect(calls).toHaveLength(1);
    calls[0]!.resolve({ wrong: ['charliethree'], missing: [] });
    await settle();
    expect(misspelledIn('charliethree').map((w) => w.word)).toEqual(['charliethree']);
  });

  it('B1 normal wrong verdict marks, known word does not', async () => {
    misspelledIn('deltafour echofive');
    await vi.advanceTimersByTimeAsync(120);
    calls[0]!.resolve({ wrong: ['deltafour'], missing: [] });
    await settle();
    expect(misspelledIn('deltafour echofive').map((w) => w.word)).toEqual(['deltafour']);
  });

  it('B2 forget with nothing in flight re-asks and applies new verdict', async () => {
    misspelledIn('foxtrotsix');
    await vi.advanceTimersByTimeAsync(120);
    calls[0]!.resolve({ wrong: ['foxtrotsix'], missing: [] });
    await settle();
    expect(misspelledIn('foxtrotsix')).toHaveLength(1);
    forgetSpelling();
    expect(misspelledIn('foxtrotsix')).toEqual([]);
    await vi.advanceTimersByTimeAsync(120);
    expect(calls).toHaveLength(2);
    calls[1]!.resolve({ wrong: [], missing: [] });
    await settle();
    expect(misspelledIn('foxtrotsix')).toEqual([]);
  });

  it('B3 all-caps and single letters are never asked about', async () => {
    expect(misspelledIn('NASA a I')).toEqual([]);
    await vi.advanceTimersByTimeAsync(120);
    expect(calls).toHaveLength(0);
  });

  it('C1 old batch resolving first still leaves the re-ask to decide', async () => {
    misspelledIn('golfseven');
    await vi.advanceTimersByTimeAsync(120);
    forgetSpelling();
    misspelledIn('golfseven');
    calls[0]!.resolve({ wrong: ['golfseven'], missing: [] }); // stale, lands first
    await settle();
    await vi.advanceTimersByTimeAsync(120);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    calls[calls.length - 1]!.resolve({ wrong: [], missing: [] });
    await settle();
    expect(misspelledIn('golfseven')).toEqual([]);
  });

  it('C2 adding another word drops the batch but re-ask recovers', async () => {
    misspelledIn('hoteleight');
    await vi.advanceTimersByTimeAsync(120);
    forgetSpelling('indiaother');
    misspelledIn('hoteleight');
    await vi.advanceTimersByTimeAsync(120);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    calls[calls.length - 1]!.resolve({ wrong: ['hoteleight'], missing: [] });
    await settle();
    calls[0]!.resolve({ wrong: [], missing: [] }); // stale batch said fine
    await settle();
    expect(misspelledIn('hoteleight').map((w) => w.word)).toEqual(['hoteleight']);
  });

  it('C3 a rejected spellCheck frees the words for a later re-ask', async () => {
    misspelledIn('julietnine');
    await vi.advanceTimersByTimeAsync(120);
    calls[0]!.reject(new Error('checker gone'));
    await settle();
    misspelledIn('julietnine');
    await vi.advanceTimersByTimeAsync(120);
    expect(calls).toHaveLength(2);
    calls[1]!.resolve({ wrong: ['julietnine'], missing: [] });
    await settle();
    expect(misspelledIn('julietnine')).toHaveLength(1);
  });
});
