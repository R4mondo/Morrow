import { describe, expect, it } from 'vitest';
import type { PageMeta, WorkspaceState } from '../core/model';
import { deriveThreeQuestions } from './threeQuestions';

const page = (
  id: string,
  title: string,
  extra: Partial<PageMeta> = {},
): PageMeta =>
  ({
    id,
    parentId: null,
    title,
    kind: 'page',
    order: 0,
    trashedAt: null,
    archivedAt: null,
    properties: {},
    ...extra,
  }) as PageMeta;

const database = (id: string, title: string, props: Record<string, [string, string][]>): PageMeta =>
  page(id, title, {
    kind: 'database',
    database: {
      properties: Object.entries(props).map(([propId, options]) => ({
        id: propId,
        name: propId,
        type: 'select',
        options: options.map(([optId, name]) => ({ id: optId, name })),
      })),
      views: [],
    } as unknown as PageMeta['database'],
  });

const chronParent = database('chron', 'Chronology', {
  status: [
    ['agreed', 'Agreed'],
    ['disputed', 'Disputed'],
    ['to-check', 'To check'],
  ],
  party: [
    ['aldermere', 'Aldermere'],
    ['impersonator', 'Impersonator'],
  ],
});
const ttParent = database('tt', 'Timetable', {
  status: [
    ['todo', 'To do'],
    ['doing', 'Doing'],
    ['done', 'Done'],
  ],
  owner: [['both', 'Both parties']],
});

const chronRow = (id: string, title: string, properties: PageMeta['properties']): PageMeta =>
  page(id, title, { parentId: 'chron', properties });
const ttRow = (id: string, title: string, properties: PageMeta['properties']): PageMeta =>
  page(id, title, { parentId: 'tt', properties });

const stateOf = (pages: PageMeta[]): WorkspaceState => ({
  pages: Object.fromEntries(pages.map((p) => [p.id, p])),
  docs: {},
});

const DEMO_TODAY = new Date('2026-01-09T00:00:00');

// seed-shaped vault at the demo date: nothing overdue, disputed + to-check
// events, next milestone in 7 days
const seedState = stateOf([
  chronParent,
  ttParent,
  page('r2', 'R-2 Email Directing Change of Bank Account'),
  page('x1', 'X-1 Email Header Extract'),
  page('r7', 'R-7 Draft Amendment No 1 Unsigned'),
  chronRow('e1', '2025-04-08 Impersonation email changes bank account', {
    date: '2025-04-08',
    status: 'disputed',
    party: 'impersonator',
    source: '[[R-2 Email Directing Change of Bank Account]] · [[X-1 Email Header Extract]]',
  }),
  chronRow('e2', '2025-04-09 Alleged verification call', {
    date: '2025-04-09',
    status: 'disputed',
    source: '[[Missing Exhibit]]',
  }),
  chronRow('e3', '2025-05-01 Draft Amendment No 1 circulated unsigned', {
    date: '2025-05-01',
    status: 'to-check',
    source: '[[R-7 Draft Amendment No 1 Unsigned]]',
  }),
  chronRow('e4', '2025-02-14 Framework Agreement signed', {
    date: '2025-02-14',
    status: 'agreed',
    source: '[[R-2 Email Directing Change of Bank Account]]',
  }),
  ttRow('t1', '2026-01-16 Joint chronology exchange', {
    due: '2026-01-16',
    status: 'todo',
    owner: 'both',
    milestone: true,
  }),
  ttRow('t2', '2026-05-15 Hearing one day London', {
    due: '2026-05-15',
    status: 'todo',
    milestone: true,
  }),
]);

describe('deriveThreeQuestions', () => {
  it('seed-shaped vault: disputed, to-check, nearest milestone — all rule-labelled', () => {
    const questions = deriveThreeQuestions(seedState, DEMO_TODAY);
    expect(questions).toHaveLength(3);
    expect(questions.map((q) => q.kind)).toEqual([
      'disputed',
      'to-check',
      'upcoming-milestone',
    ]);
    expect(questions.every((q) => q.origin === 'rule')).toBe(true);

    const [disputed, toCheck, milestone] = questions;
    expect(disputed?.question).toContain('Impersonation email changes bank account');
    expect(disputed?.question).toContain('8 Apr 2025');
    expect(disputed?.detail).toContain('party: Impersonator');
    // source documents resolved to real ids for click-through
    expect(disputed?.sources).toEqual([
      { docId: 'r2', title: 'R-2 Email Directing Change of Bank Account', screen: 'doc' },
      { docId: 'x1', title: 'X-1 Email Header Extract', screen: 'doc' },
    ]);
    expect(toCheck?.sources[0]?.docId).toBe('r7');
    expect(milestone?.question).toContain('Joint chronology exchange');
    expect(milestone?.question).toContain('in 7 days');
    expect(milestone?.daysUntil).toBe(7);
    expect(milestone?.sources).toEqual([
      { docId: null, title: 'Joint chronology exchange', screen: 'timetable' },
    ]);
  });

  it('overdue leads, and one-per-kind stops overdue crowding out the rest', () => {
    const state = stateOf([
      chronParent,
      ttParent,
      ttRow('late2', '2026-01-05 Witness statements', { due: '2026-01-05', status: 'todo' }),
      ttRow('late1', '2026-01-02 Expert reports', { due: '2026-01-02', status: 'doing' }),
      chronRow('e1', '2025-04-08 Impersonation email', {
        date: '2025-04-08',
        status: 'disputed',
        source: '',
      }),
      chronRow('e2', '2025-05-01 Draft Amendment unsigned', {
        date: '2025-05-01',
        status: 'to-check',
        source: '',
      }),
      ttRow('soon', '2026-01-16 Joint chronology exchange', {
        due: '2026-01-16',
        status: 'todo',
        milestone: true,
      }),
    ]);
    const questions = deriveThreeQuestions(state, DEMO_TODAY);
    expect(questions.map((q) => q.kind)).toEqual(['overdue', 'disputed', 'to-check']);
    // most overdue first
    expect(questions[0]?.rowId).toBe('late1');
    expect(questions[0]?.question).toContain('7 days overdue');
    // a fourth slot would take the milestone before the second overdue
    expect(deriveThreeQuestions(state, DEMO_TODAY, 4).map((q) => q.kind)).toEqual([
      'overdue',
      'disputed',
      'to-check',
      'upcoming-milestone',
    ]);
    expect(deriveThreeQuestions(state, DEMO_TODAY, 5)[4]?.rowId).toBe('late2');
  });

  it('returns fewer than three when the data supports fewer — no filler', () => {
    const quiet = stateOf([
      chronParent,
      ttParent,
      chronRow('e1', '2025-02-14 Framework Agreement signed', {
        date: '2025-02-14',
        status: 'agreed',
        source: '[[C-1]]',
      }),
      ttRow('t1', '2026-01-16 Joint chronology exchange', {
        due: '2026-01-16',
        status: 'done',
        milestone: true,
      }),
    ]);
    expect(deriveThreeQuestions(quiet, DEMO_TODAY)).toEqual([]);
    expect(deriveThreeQuestions(stateOf([]), DEMO_TODAY)).toEqual([]);
    expect(deriveThreeQuestions(seedState, DEMO_TODAY, 0)).toEqual([]);
  });

  it('excludes done and invalid-dated timetable items; due-today milestone counts', () => {
    const state = stateOf([
      chronParent,
      ttParent,
      ttRow('done-late', '2026-01-01 Filed already', { due: '2026-01-01', status: 'done' }),
      ttRow('bad-date', 'Someday', { due: 'not-a-date', status: 'todo', milestone: true }),
      ttRow('today', '2026-01-09 Case management conference', {
        due: '2026-01-09',
        status: 'todo',
        milestone: true,
      }),
    ]);
    const questions = deriveThreeQuestions(state, DEMO_TODAY);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ kind: 'upcoming-milestone', rowId: 'today', daysUntil: 0 });
    expect(questions[0]?.question).toContain('due today');
  });

  it('unsourced and unresolvable citations stay honest text, never fake ids', () => {
    const state = stateOf([
      chronParent,
      ttParent,
      chronRow('e1', '2025-04-09 Alleged verification call', {
        date: '2025-04-09',
        status: 'disputed',
        source: '[[Missing Exhibit]]',
      }),
      chronRow('e2', '2025-05-08 Batch 2 acceptance certificate dated', {
        date: '2025-05-08',
        status: 'to-check',
      }),
    ]);
    const [disputed, toCheck] = deriveThreeQuestions(state, DEMO_TODAY);
    expect(disputed?.sources).toEqual([
      { docId: null, title: 'Missing Exhibit', screen: 'chronology' },
    ]);
    expect(toCheck?.detail).toContain('no source recorded');
    expect(toCheck?.sources).toEqual([
      { docId: null, title: 'Batch 2 acceptance certificate dated', screen: 'chronology' },
    ]);
  });
});
