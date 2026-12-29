// @vitest-environment happy-dom
// Wave 11 fresh angles (kimi26): retrieval omission past the limit was
// silent (model/user/log saw a subset as if it were the record) and
// citation validation only knew ASCII [n]; backup restore skipped a
// page on id+title+updatedAt alone and remapped only pageLink nodes;
// revision accept/reject had no in-flight guard, so Accept-then-Reject
// during the async write-back logged a rejection that never happened.
// Each test was red before its fix.
import { readFileSync} from 'node:fs';
import path from 'node:path';
import { fileURLToPath} from 'node:url';
import { act, createElement} from 'react';
import { createRoot} from 'react-dom/client';
import { describe, expect, it} from 'vitest';
import type { DocNode, PageMeta, WorkspaceState} from '../core/model';
import { parseBackup, planRestore} from '../core/portability';
import * as ai from './ai';
import { askAi, readAiConfig, validateCitations} from './ai';
import { DisclosureLog} from './disclosure';
import { HybridRetriever} from './retrieval';
import { RevisionBar} from './RevisionBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const para = (text: string): DocNode => ({ type: 'paragraph', content: [{ type: 'text', text}]});
const doc = (...texts: string[]): DocNode => ({ type: 'doc', content: texts.map(para)});

function page(id: string, title: string, extra: Record<string, unknown> = {}): PageMeta {
return {
id,
parentId: null,
title,
icon: null,
kind: 'page',
order: 0,
createdAt: 0,
updatedAt: 0,
trashedAt: null,
archivedAt: null,
hideTasks: false,
favorite: false,
dailyDate: null,
lastOpenedAt: null,
tags: [],
properties: {},
extra,
database: null,
cover: null,
encrypted: false,
} as PageMeta;
}

function memoryLog() {
let text: string | null = null;
return new DisclosureLog({
read: async () => text,
write: async (t) => {
text = t;
},
});
}

/* ------------------------------------------- retrieval omission */

function manyPages(n: number, synthetic = true): WorkspaceState {
const pages: Record<string, PageMeta> = {};
const docs: Record<string, DocNode> = {};
for (let i = 0; i < n; i++) {
pages[`p${i}`] = page(`p${i}`, `Exhibit ${i}`, synthetic? { synthetic: true}: {});
docs[`p${i}`] = doc(`The settlement payment record number ${i} was filed.`);
}
return { pages, docs};
}

describe('wave11 retrieval omission past the limit is labelled', () => {
it('retrieveDetailed reports how many matching passages were omitted', () => {
const fn = (ai as unknown as {
retrieveDetailed?: (
s: WorkspaceState,
q: string,
limit?: number,
) => { passages: unknown[]; omitted: number; matched: number};
}).retrieveDetailed;
expect(fn, 'retrieveDetailed must exist').toBeTypeOf('function');
const result = fn!(manyPages(8), 'settlement payment', 5);
expect(result.passages).toHaveLength(5);
expect(result.matched).toBe(8);
expect(result.omitted).toBe(3);
const whole = fn!(manyPages(3), 'settlement payment', 5);
expect(whole.omitted).toBe(0);
});

it('askAi tells the model, the user and the log that sources were omitted', async () => {
const log = memoryLog();
let body = '';
const result = await askAi({ history: [], unreadable: new Set(),
state: manyPages(8),
question: 'What settlement payment records were filed?',
mode: 'demo',
log,
config: {...readAiConfig({}), cloudEndpoint: 'https://demo.example/v1', cloudModel: 'demo-x'},
fetchImpl: async (_u, init) => {
body = String(init.body);
return new Response(JSON.stringify({ choices: [{ message: { content: 'Filed [1].'}}]}), {
status: 200,
});
},
});
expect(result.status).toBe('answered');
expect(body).toMatch(/3 more matching passage/);
expect(result.provenance).toMatch(/3 more matching passage/);
const entries = await log.entries();
expect(entries[0]!.summary).toMatch(/3 more matching passage/);
});

it('the local extract does not silently quote 3 of 5 sources', async () => {
const result = await askAi({ history: [], unreadable: new Set(),
state: manyPages(5),
question: 'What settlement payment records were filed?',
mode: 'demo',
log: memoryLog(),
config: readAiConfig({}), // no endpoint: local extract
});
expect(result.status).toBe('fallback');
expect(result.sources).toHaveLength(5);
expect(result.answer).toMatch(/2 more source/);
});

it('HybridRetriever.searchDetailed reports omitted citations', async () => {
const retriever = new HybridRetriever(
Array.from({ length: 8}, (_, i) => ({
id: `d${i}`,
title: `Exhibit ${i}`,
text: `The settlement payment record number ${i} was filed.`,
metadata: { level: 'L2'},
})),
);
const fn = (retriever as unknown as {
searchDetailed?: (
q: string,
o?: { limit?: number},
) => { citations: unknown[]; omitted: number; matched: number};
}).searchDetailed;
expect(fn, 'searchDetailed must exist').toBeTypeOf('function');
const result = fn!.call(retriever, 'settlement payment record', { limit: 5});
expect(result.citations).toHaveLength(5);
expect(result.omitted).toBeGreaterThan(0);
expect(result.matched).toBe(result.citations.length + result.omitted);
});

it('citation validation catches fullwidth, list and range forgeries', () => {
const { text, removed} = validateCitations(
'A [９] B 【9】 C [9, 1] D [1-9] E [ 9 ] F [1, 2] G [1-2] H [１] I [2]',
2,
);
expect(text).not.toContain('9');
expect(text).not.toContain('９');
expect(removed).toBe(5);
expect(text).toContain('[1, 2]');
expect(text).toContain('[1-2]');
expect(text).toContain('[2]');
});
});

/* ------------------------------------------- backup restore identity */

describe('wave11 backup restore identity and remapping', () => {
it('same id/title/updatedAt but different body and classification is not skipped', () => {
const existing: WorkspaceState = {
pages: { a: page('a', 'Award', { classification: 'L1'})},
docs: { a: doc('Old wording.')},
};
const backup = {
pages: [page('a', 'Award', { classification: 'L3'})],
docs: { a: doc('New secret wording.')},
files: [],
problems: [],
};
let n = 0;
const plan = planRestore(existing, backup, () => `copy${n++}`);
expect(plan.skipped).toBe(0);
expect(plan.pages).toHaveLength(1);
expect(plan.pages[0]!.extra).toMatchObject({ classification: 'L3'});
expect(JSON.stringify(plan.docs)).toContain('New secret wording.');
});

it('a truly identical page (volatile lastOpenedAt aside) still skips', () => {
const existing: WorkspaceState = {
pages: { a: {...page('a', 'Award'), lastOpenedAt: 123}},
docs: { a: doc('Same wording.')},
};
const backup = {
pages: [page('a', 'Award')],
docs: { a: doc('Same wording.')},
files: [],
problems: [],
};
const plan = planRestore(existing, backup, () => 'copy0');
expect(plan.skipped).toBe(1);
expect(plan.pages).toHaveLength(0);
});

it('remapping covers link marks, canvas page nodes and database relations', () => {
const existing: WorkspaceState = {
pages: { x: page('x', 'Target')},
docs: { x: doc('Existing target.')},
};
const linker = page('y', 'Linker');
const board = {...page('b', 'Board'), kind: 'canvas' as const};
const db = page('db', 'Database');
db.database = {
properties: [{ id: 'rel', name: 'Rel', type: 'relation', relation: 'x'}],
views: [],
} as unknown as PageMeta['database'];
const backup = {
pages: [{...page('x', 'Target'), updatedAt: 9}, linker, board, db],
docs: {
x: doc('Restored target.'),
y: {
type: 'doc',
content: [
{
type: 'paragraph',
content: [
{ type: 'text', text: 'see', marks: [{ type: 'link', attrs: { href: '#/page/x'}}]},
{ type: 'pageLink', attrs: { id: 'x'}},
],
},
],
} as DocNode,
b: {
type: 'doc',
content: [
{
type: 'canvas',
attrs: {
nodes: [{ id: 'n1', type: 'page', pageId: 'x', x: 0, y: 0, width: 200, height: 100}],
edges: [],
},
},
],
} as unknown as DocNode,
db: doc('rows'),
},
files: [],
problems: [],
};
const plan = planRestore(existing, backup, () => 'copyX');
expect(JSON.stringify(plan.docs.y)).toContain('#/page/copyX');
expect(JSON.stringify(plan.docs.y)).not.toContain('#/page/x"');
expect(JSON.stringify(plan.docs.b)).toContain('"pageId":"copyX"');
const restoredDb = plan.pages.find((p) => p.id === 'db')!;
expect(restoredDb.database?.properties[0]?.relation).toBe('copyX');
});

it('duplicate page and file ids in a backup are reported, not silently dropped', () => {
const parsed = parseBackup(
JSON.stringify({
format: 'morrow-backup',
schemaVersion: 3,
pages: [
{ id: 'a', title: 'First'},
{ id: 'a', title: 'Second, different page, same id'},
],
docs: { a: doc('body')},
files: [
{ id: 'f1', name: 'one.pdf', type: 'application/pdf', size: 1, createdAt: 0, data: 'QQ=='},
{ id: 'f1', name: 'two.pdf', type: 'application/pdf', size: 1, createdAt: 0, data: 'Qg=='},
],
}),
);
expect(parsed.ok).toBe(true);
if (!parsed.ok) return;
expect(parsed.value.pages).toHaveLength(1);
expect(parsed.value.files).toHaveLength(1);
expect(parsed.value.problems.join(' ')).toMatch(/duplicate/i);
});
});

/* ------------------------------------------- revision concurrency */

describe('wave11 revision decisions cannot double-fire while resolving', () => {
it('RevisionBar disabled prop blocks accept/reject/accept-all', async () => {
const host = document.createElement('div');
document.body.append(host);
const root = createRoot(host);
let changes = 0;
const marked = 'Pay {--[id=r1;author=AI;src=ai]late--}{++[id=r1;author=AI;src=ai]allegedly late++} now.';
await act(async () =>
root.render(
createElement(RevisionBar, {
text: marked,
disabled: true,
onChange: () => {
changes++;
},
} as never),
),
);
const buttons = [...host.querySelectorAll('button')];
const decision = buttons.filter((b) => /^(Accept|Reject|Accept all|Reject all)$/.test(b.textContent?.trim()?? ''));
expect(decision.length).toBeGreaterThanOrEqual(4);
for (const b of decision) expect((b as HTMLButtonElement).disabled).toBe(true);
await act(async () => {
for (const b of decision) b.dispatchEvent(new window.MouseEvent('click', { bubbles: true}));
});
expect(changes).toBe(0);
await act(async () => root.unmount());
host.remove();
});

it('Shell guards onChange and suggest while a decision is in flight (no false log line)', () => {
const shell = read('src/shell/Shell.tsx');
// the in-flight guard must run before any logEvent in onChange, so an
// Accept-then-Reject during the async write-back cannot log a
// rejection that never happened
const onChange = shell.slice(shell.indexOf('const decide = (next: string'));
expect(onChange.slice(0, 700)).toMatch(/resolving\.current/);
expect(shell).toContain('disabled={resolvingUi}');
// double-clicking Suggest in one tick must not create two revisions
const suggest = shell.slice(shell.indexOf('const suggest = ()'));
expect(suggest.slice(0, 600)).toMatch(/suggesting\.current|resolving\.current/);
});
});

describe('wave11 re-attack: fresh angles on the same three surfaces', () => {
  it('blocked answers also label omitted sources', async () => {
    const state = manyPages(8, false); // unmarked = L3, cloud blocked
    const result = await askAi({ history: [], unreadable: new Set(),
      state,
      question: 'What settlement payment records were filed?',
      mode: 'demo',
      log: memoryLog(),
      config: { ...readAiConfig({}), cloudEndpoint: 'https://demo.example/v1', cloudModel: 'demo-x' },
      fetchImpl: async () => {
        throw new Error('must not be called for L3');
      },
    });
    expect(result.status).toBe('blocked');
    expect(result.provenance).toMatch(/more matching passage\(s\) omitted/);
  });

  it('citation validation leaves footnotes and huge ranges safe', () => {
    const { text, removed } = validateCitations('A [^1] B [1-999999999] C [0] D [2]', 2);
    expect(text).toContain('[^1]');
    expect(text).toContain('[2]');
    expect(removed).toBe(2);
  });

  it('identity ignores key order; href remap does not prefix-match another page', () => {
    const existing: WorkspaceState = {
      pages: { a: page('a', 'Award', { classification: 'L1', owner: 'x' }), xy: page('xy', 'Other') },
      docs: { a: doc('Same.'), xy: doc('Other.') },
    };
    const backup = {
      pages: [page('a', 'Award', { owner: 'x', classification: 'L1' }), page('y', 'Linker')],
      docs: {
        a: doc('Same.'),
        y: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'a', marks: [{ type: 'link', attrs: { href: '#/page/xy' } }] },
                { type: 'text', text: 'b', marks: [{ type: 'link', attrs: { href: '#/page/a/block1' } }] },
              ],
            },
          ],
        } as DocNode,
      },
      files: [],
      problems: [],
    };
    const plan = planRestore(existing, backup, () => 'copy0');
    expect(plan.skipped).toBe(1); // a identical despite key order
    expect(JSON.stringify(plan.docs.y)).toContain('#/page/xy');
    expect(JSON.stringify(plan.docs.y)).toContain('#/page/a/block1'); // a skipped = same page, link stays
  });

  it('RevisionBar disabled also locks the tracking switch', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let toggles = 0;
    await act(async () =>
      root.render(
        createElement(RevisionBar, {
          text: 'Pay {++[id=r1;author=AI;src=ai]allegedly ++}late.',
          disabled: true,
          onChange: () => {},
          onRevisionEvent: () => {
            toggles++;
          },
        } as never),
      ),
    );
    const sw = host.querySelector('[role="switch"]') as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    await act(async () => sw.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    expect(toggles).toBe(0);
    await act(async () => root.unmount());
    host.remove();
  });
});
