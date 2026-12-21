import { describe, expect, it } from 'vitest';
import { planPull } from '../core/sync';
import { guardIncomingSyncFile, guardSyncDelete } from '../core/syncGate';
import { splitFrontmatter } from '../core/vault/frontmatter';

// S4 (0322+0522): LAN sync was a whole-file channel with no
// classification gate and no disclosure. Inbound, a peer file claiming
// L0 landed on disk as L0 (the S2 quarantine is in-memory only, so a
// restart trusted it), a hash-conflict winner could replace ciphertext
// or an L3 page with a plaintext downgrade, and synthetic/claim stamps
// copied across. The gate below runs before any synced byte is written.

const page = (stamps: string, body = 'body text') => `---\n${stamps}\n---\n${body}\n`;
const encrypted = page(
  'morrow-encrypted: aes-256-gcm\nkdf: pbkdf2-sha256\niterations: 600000\nsalt: AA==\niv: AA==',
  'This page is encrypted with a password in Morrow.\n\nY2lwaGVy',
);

function stampsOf(text: string) {
  return splitFrontmatter(text).data ?? {};
}

describe('S4 inbound LAN sync gate', () => {
  it('a new file claiming L0 is quarantined on disk, not trusted', () => {
    const result = guardIncomingSyncFile('Notes/New.md', page('classification: L0'), null);
    expect(result.action).toBe('write');
    if (result.action !== 'write') return;
    expect(stampsOf(result.text).classification).toBe('L3');
    expect(stampsOf(result.text).importedClassificationClaim).toBe('L0');
    expect(result.text).toContain('body text');
  });

  it('a new file claiming L1 by tag only is quarantined and the tag removed', () => {
    const result = guardIncomingSyncFile('Notes/New.md', page('tags: [l1, matter]'), null);
    expect(result.action).toBe('write');
    if (result.action !== 'write') return;
    expect(stampsOf(result.text).classification).toBe('L3');
    expect(stampsOf(result.text).importedClassificationClaim).toBe('L1');
    expect(stampsOf(result.text).tags).toEqual(['matter']);
  });

  it('hash-conflict downgrade: L3 local, L0 incoming winner is quarantined', () => {
    // both sides changed; the larger hash keeps the name (planPull)
    const plan = planPull(
      { 'Notes/Case.md': 'aaa' },
      { 'Notes/Case.md': 'zzz' },
      { 'Notes/Case.md': 'base' },
      'this computer',
      new Date('2026-12-21T00:00:00Z'),
    );
    expect(plan.actions[0]?.kind).toBe('conflict');
    const result = guardIncomingSyncFile(
      'Notes/Case.md',
      page('classification: L0', 'downgraded body'),
      page('classification: L3', 'secret body'),
    );
    expect(result.action).toBe('write');
    if (result.action !== 'write') return;
    expect(stampsOf(result.text).classification).toBe('L3');
    expect(stampsOf(result.text).importedClassificationClaim).toBe('L0');
  });

  it('plaintext replacing ciphertext is withheld entirely', () => {
    const result = guardIncomingSyncFile(
      'Notes/Case.md',
      page('classification: L3', 'now plain'),
      encrypted,
    );
    expect(result.action).toBe('withhold');
  });

  it('synthetic and forged claim stamps never copy across', () => {
    const result = guardIncomingSyncFile(
      'Notes/Demo.md',
      page('classification: L2\nsynthetic: true\nimportedClassificationClaim: L0'),
      null,
    );
    expect(result.action).toBe('write');
    if (result.action !== 'write') return;
    expect(stampsOf(result.text).synthetic).toBeUndefined();
    expect(stampsOf(result.text).classification).toBe('L3');
    expect(stampsOf(result.text).importedClassificationClaim).toBe('L2');
  });

  it('same-level and upgrade rewrites pass byte-identical', () => {
    const same = page('classification: L1', 'v2');
    const result = guardIncomingSyncFile('Notes/A.md', same, page('classification: L1', 'v1'));
    expect(result).toEqual({ action: 'write', text: same });
    const upgrade = page('classification: L3', 'v2');
    expect(guardIncomingSyncFile('Notes/A.md', upgrade, page('classification: L1'))).toEqual({
      action: 'write',
      text: upgrade,
    });
  });

  it('unmarked new page and encrypted incoming pass unchanged', () => {
    const plain = '# Title\n\nbody\n';
    expect(guardIncomingSyncFile('Notes/A.md', plain, null)).toEqual({
      action: 'write',
      text: plain,
    });
    expect(guardIncomingSyncFile('Notes/A.md', encrypted, page('classification: L3'))).toEqual({
      action: 'write',
      text: encrypted,
    });
    expect(guardIncomingSyncFile('Notes/A.md', encrypted, null)).toEqual({
      action: 'write',
      text: encrypted,
    });
  });

  it('duplicate classification keys resolve to the highest before the gate', () => {
    const dup = page('classification: L0\nclassification: L3');
    const result = guardIncomingSyncFile('Notes/A.md', dup, page('classification: L1'));
    expect(result.action).toBe('write');
    if (result.action !== 'write') return;
    // reload resolves duplicates fail-closed to L3; no quarantine needed
    expect(splitFrontmatter(result.text).data?.classification).toBe('L3');
  });

  it('broken frontmatter never overwrites a readable local page', () => {
    const broken = '---\nclassification: [L0\n---\nbody\n';
    expect(
      guardIncomingSyncFile('Notes/A.md', broken, page('classification: L3')).action,
    ).toBe('withhold');
  });

  it('a forged encrypted marker over a plaintext body is not ciphertext', () => {
    const forged = page(
      'morrow-encrypted: aes-256-gcm\nclassification: L0',
      'secret plaintext body, not base64 ciphertext at all!',
    );
    // new here: quarantined like any L0 claim, not waved through as encrypted
    const fresh = guardIncomingSyncFile('Notes/A.md', forged, null);
    expect(fresh.action).toBe('write');
    if (fresh.action === 'write')
      expect(stampsOf(fresh.text).classification).toBe('L3');
    // replacing a real encrypted page: withheld
    expect(guardIncomingSyncFile('Notes/A.md', forged, encrypted).action).toBe('withhold');
  });

  it('shared bookkeeping still crosses; unstamped content does not (C3)', () => {
    // the outbound gate only ever serves L<3 pages, ciphertext and
    // this shared bookkeeping — inbound mirrors it, so a peer (old or
    // compromised) cannot overwrite a canvas, the registry, flashcard
    // progress or an attachment whole-file
    for (const path of [
      '.morrowignore',
      '.morrow/property-types.json',
      '.morrow/tag-colors.json',
      '.morrow/sidebar-sections.json',
      '.morrow/emoji/cat.png',
    ])
      expect(guardIncomingSyncFile(path, 'bytes', null).action, path).toBe('write');
    for (const path of [
      'Board.canvas',
      '.morrow/workspace.json',
      '.morrow/review.json',
      '.morrow/calendars.json',
      '.morrow/whoop-disclosure.jsonl',
      'attachments/x.pdf',
      '.trash/Old.md',
    ]) {
      expect(guardIncomingSyncFile(path, 'peer bytes', null).action, path).toBe('withhold');
      expect(guardIncomingSyncFile(path, 'peer bytes', 'local bytes').action, path).toBe(
        'withhold',
      );
    }
  });
});

describe('S4 sync delete gate', () => {
  it('a peer deletion does not delete a local encrypted or L3 page', () => {
    expect(guardSyncDelete('Notes/A.md', encrypted)).toBe(false);
    expect(guardSyncDelete('Notes/A.md', page('classification: L3'))).toBe(false);
    expect(guardSyncDelete('Notes/A.md', '# unmarked\n')).toBe(false);
    expect(guardSyncDelete('Notes/A.canvas', '{"nodes":[]}')).toBe(false);
  });

  it('low-level page deletions still propagate', () => {
    expect(guardSyncDelete('Notes/A.md', page('classification: L1'), true)).toBe(true);
    expect(guardSyncDelete('.morrow/tag-colors.json', null, true)).toBe(true);
  });

  it('C3: a local file that exists but cannot be read is never deleted by a peer', () => {
    // readSynced failure / non-UTF-8 used to arrive as local=null and
    // read as "nothing here", so the peer deletion deleted an L3 page
    expect(guardSyncDelete('Notes/A.md', null, true)).toBe(false);
    expect(guardSyncDelete('Notes/A.md', null, false)).toBe(true);
  });

  it('C2/C3: withheld kinds never delete locally when the peer manifest omits them', () => {
    // the peer manifest is gate-filtered now, so attachments, canvas,
    // trash and bookkeeping look "deleted there" every sync — the
    // delete gate must not act on that absence
    expect(guardSyncDelete('attachments/x.pdf', null, true)).toBe(false);
    expect(guardSyncDelete('Board.canvas', '{"nodes":[]}', true)).toBe(false);
    expect(guardSyncDelete('.trash/Old.md', page('classification: L1'), true)).toBe(false);
    expect(guardSyncDelete('.morrow/workspace.json', '{}', true)).toBe(false);
    expect(guardSyncDelete('.morrow/review.json', '{}', true)).toBe(false);
  });
});
