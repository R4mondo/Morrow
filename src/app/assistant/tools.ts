// what the assistant can do with your pages. reading is free, every change is proposed first,
// kept in page history before it happens, and can be undone from the chat
import { findDatabaseOf } from '../../core/database';
import { dateKey } from '../../core/daily';
import { validateDoc } from '../../core/doc';
import { markdownToDoc } from '../../core/markdown/parse';
import { docToMarkdown } from '../../core/markdown/serialize';
import { displayTitle, emptyDoc } from '../../core/model';
import type { DocNode, PageId, PageMeta, Snapshot, WorkspaceState } from '../../core/model';
import { pageIdByTitle, resolveLinkTarget, searchWorkspace } from '../../core/search';
import { ancestorsOf, childrenOf, descendantsOf, isEffectivelyTrashed } from '../../core/tree';
import { ensureToday, expandPage } from '../operations';
import type { AssistantToolSpec } from '../platform/desktop';
import { newId } from '../platform/files';
import { activeRoute, openPage } from '../router';
import { getSession, getState, run } from '../workspace';
import { proposeSelectionChange, selectionContext, selectionLevel } from './selection';
import { finalDoc, hasRevisions } from '../../shell/trackchanges';
import {
  contentLevel,
  highestLevel,
  pageModelLevel,
  pageVisibleToModel,
  remoteAllowed,
  withheldText,
} from './egress';
import type { DataLevel } from './egress';

/**
 * 2026-12-21 (kimi26) P0-1: every tool result is model-bound material,
 * so it is assembled under an egress verdict. `remote` defaults to
 * true — a caller that cannot name its endpoint locality gets the
 * fail-closed filtering, never the whole vault.
 */
export interface ToolEgressContext {
  remote: boolean;
  // patrol 1152 P1 + 1412 P2: page history for the carrier scan,
  // required so a direct caller cannot silently skip the history
  // scan; null when the load failed (fail closed)
  history: readonly Snapshot[] | null;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

// a change the assistant wants to make, shown to you before it happens
export interface Proposal {
  title: string;
  pageId: PageId | null;
  before: string;
  after: string;
  /** classification of the applied-change message sent back to the model */
  level: DataLevel;
  apply: () => Promise<AppliedChange>;
}

export interface AppliedChange {
  pageId: PageId;
  message: string;
  undo: () => void;
}

export type ToolOutcome =
  | {
      kind: 'result';
      content: string;
      isError?: boolean;
      /** highest classification inside `content` (generic withheld/error text is L0/L1) */
      level: DataLevel;
      /** set when material was withheld from a remote model, for the disclosure line */
      withheldLevel?: DataLevel;
    }
  | { kind: 'proposal'; proposal: Proposal };

const page = (description: string) => ({ type: 'string', description });

export const TOOL_SPECS: AssistantToolSpec[] = [
  {
    name: 'search_pages',
    description:
      'Search the text and titles of every page. Supports "exact phrases", -word to leave pages out and #tag to keep pages with a tag. Returns matching pages with their ids and the lines that matched.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for.' },
        limit: {
          type: 'integer',
          description: 'Most pages to return, 10 when left out.',
          minimum: 1,
          maximum: 50,
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'list_pages',
    description:
      'List the pages inside a page, or the top level of the vault when no parent is given, with ids, kinds and how many subpages each has.',
    parameters: {
      type: 'object',
      properties: { parent: page('Id or title of the parent page. Leave out for the top level.') },
    },
  },
  {
    name: 'read_page',
    description:
      'Read a page: its title, place in the vault, tags, properties and its whole content as Morrow Markdown. A database page also lists its rows.',
    parameters: {
      type: 'object',
      properties: { page: page('Id or exact title of the page.') },
      required: ['page'],
    },
  },
  {
    name: 'current_page',
    description: 'The page the user has open right now, if any, with its id and title.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'todays_note',
    description: "Find today's daily note, making it if it doesn't exist yet. Returns its id and title.",
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'open_page',
    description: 'Show a page to the user in Morrow.',
    parameters: {
      type: 'object',
      properties: { page: page('Id or exact title of the page.') },
      required: ['page'],
    },
  },
  {
    name: 'create_page',
    description: 'Make a new page with content written in Morrow Markdown. The user approves it first.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The title of the new page.' },
        markdown: {
          type: 'string',
          description: 'The body of the page in Morrow Markdown, without the title.',
        },
        parent: page('Id or title of the page to put it inside. Leave out for the top level.'),
      },
      required: ['title', 'markdown'],
    },
  },
  {
    name: 'edit_page',
    description:
      'Change part of a page: the exact text in find, copied from read_page, is replaced by replace. find must appear exactly once; include more of the surrounding text when it is not unique. The user approves it first.',
    parameters: {
      type: 'object',
      properties: {
        page: page('Id or exact title of the page.'),
        find: {
          type: 'string',
          description: 'Text currently in the page, exactly as read_page returned it.',
        },
        replace: { type: 'string', description: 'The new text, in Morrow Markdown. Empty to remove it.' },
      },
      required: ['page', 'find', 'replace'],
    },
  },
  {
    name: 'append_to_page',
    description: 'Add Morrow Markdown to the end of a page. The user approves it first.',
    parameters: {
      type: 'object',
      properties: {
        page: page('Id or exact title of the page.'),
        markdown: { type: 'string', description: 'What to add, in Morrow Markdown.' },
      },
      required: ['page', 'markdown'],
    },
  },
  {
    name: 'continue_text',
    description:
      'Carry on writing from a place in a page, keeping everything already there. The new text goes right after the exact text in after, on the same line unless it starts with a new line. Use it when asked to continue, finish or complete something. The user approves it first.',
    parameters: {
      type: 'object',
      properties: {
        page: page('Id or exact title of the page.'),
        after: {
          type: 'string',
          description:
            'The text to continue from, exactly as read_page returned it, usually the end of the line being finished. It must appear exactly once.',
        },
        markdown: { type: 'string', description: 'Only the new text, in Morrow Markdown.' },
      },
      required: ['page', 'after', 'markdown'],
    },
  },
  {
    name: 'trash_page',
    description:
      'Move a page, with the pages inside it, to the trash, where the user can still restore it. Works for text pages, databases and canvases. The user approves it first.',
    parameters: {
      type: 'object',
      properties: { page: page('Id or exact title of the page.') },
      required: ['page'],
    },
  },
  {
    name: 'replace_page',
    description:
      "Replace a page's whole content. Only for rewriting most of a page, prefer edit_page for smaller changes. The user approves it first.",
    parameters: {
      type: 'object',
      properties: {
        page: page('Id or exact title of the page.'),
        markdown: {
          type: 'string',
          description: 'The new body of the page in Morrow Markdown, without the title.',
        },
      },
      required: ['page', 'markdown'],
    },
  },
];

class ToolError extends Error {}

const text = (input: Record<string, unknown>, name: string, required = true): string => {
  const value = input[name];
  if (typeof value === 'string') return value;
  if (!required && value === undefined) return '';
  throw new ToolError(`"${name}" is missing or not text.`);
};

function findPage(state: WorkspaceState, reference: string): PageMeta {
  const ref = reference.trim().replace(/^\[\[|\]\]$/g, '');
  const id = state.pages[ref] ? ref : (pageIdByTitle(state, ref) ?? resolveLinkTarget(state, ref));
  const found = id ? state.pages[id] : undefined;
  if (!found || isEffectivelyTrashed(state.pages, found.id))
    throw new ToolError(`No page called "${reference}". Search for it first to find its id.`);
  return found;
}

// the page a read_page call read, for sending its pictures after it;
// a page the model may not see at this locality yields no pictures either
export function pageReadBy(call: ToolCall, ctx: Pick<ToolEgressContext, 'remote'> = { remote: true }): PageId | null {
  if (call.name !== 'read_page') return null;
  try {
    const state = getState();
    const found = guarded(findPage(state, text(call.input, 'page')));
    return pageVisibleToModel(found, state, getSession().unreadable, ctx.remote) ? found.id : null;
  } catch {
    return null;
  }
}

// error text goes to the model, so it never carries a page title: a
// locked page's title is itself withheld material (P0-1/P2 metadata)
function guarded(found: PageMeta): PageMeta {
  if (found.encrypted || getSession().unreadable.has(found.id))
    throw new ToolError('That page is locked. Its content is private and can\'t be read or changed.');
  return found;
}

function writable(found: PageMeta): PageMeta {
  guarded(found);
  if (found.kind === 'canvas')
    throw new ToolError(
      'That page is a canvas and cannot be changed; edit a text page it references by that page’s name.',
    );
  if (found.kind === 'database')
    throw new ToolError('That page is a database, only its row pages can be changed.');
  return found;
}

/** ancestor titles only when every ancestor is model-visible here */
const pathOf = (state: WorkspaceState, id: PageId, ctx: ToolEgressContext) => {
  const ancestors = ancestorsOf(state.pages, id).reverse();
  const unreadable = getSession().unreadable;
  if (!ancestors.every((ancestor) => pageVisibleToModel(ancestor, state, unreadable, ctx.remote)))
    return '';
  return ancestors.map((ancestor) => displayTitle(ancestor)).join(' / ');
};

// wave9: the assistant reads the No-Markup final view, same口径 as
// exports (wave8 finalDoc) — `{--deleted--}` wording is never fed to
// the model via read_page or a proposal diff. Pending revisions are
// decided in the revision bar, not resolved as a side effect here.
export function pageMarkdown(
  state: WorkspaceState,
  doc: DocNode | undefined,
  ctx: Pick<ToolEgressContext, 'remote'> = { remote: true },
): string {
  const unreadable = getSession().unreadable;
  return docToMarkdown(finalDoc(doc ?? emptyDoc()), {
    // a link's rendered title is the target page's material: targets
    // the model may not see here render as a placeholder — linkTarget
    // returning a string also suppresses the stored target/label
    // fallback, which can itself be the withheld title (P0-1)
    linkTarget: (id) => {
      const target = state.pages[id];
      return target && pageVisibleToModel(target, state, unreadable, ctx.remote)
        ? displayTitle(target)
        : 'withheld';
    },
    filePath: (fileId) => fileId,
  });
}

/** any tracked-revision markup in text nodes or text-bearing attrs */
function docHasRevisions(doc: DocNode): boolean {
  if (typeof doc.text === 'string' && hasRevisions(doc.text)) return true;
  if (doc.attrs)
    for (const value of Object.values(doc.attrs))
      if (typeof value === 'string' && hasRevisions(value)) return true;
  if (doc.marks)
    for (const mark of doc.marks)
      if (mark.attrs)
        for (const value of Object.values(mark.attrs))
          if (typeof value === 'string' && hasRevisions(value)) return true;
  return (doc.content ?? []).some(docHasRevisions);
}

// markdown from the assistant into a page. a whole body it wrote may start with frontmatter, or the
// title again for a new page, both are left out; text inside an existing page is taken as it is
function markdownDoc(
  state: WorkspaceState,
  markdown: string,
  whole: { title?: string } | null = null,
): DocNode {
  let source = markdown;
  if (whole) {
    const front = /^\uFEFF?---\n([\s\S]*?)\n---\n?/.exec(source);
    if (front && front[1]!.split('\n').every((line) => !line.trim() || /^[\w -]+:/.test(line))) {
      source = source.slice(front[0].length);
    }
    if (whole.title)
      source = source.replace(new RegExp(`^#\\s+${escapeRegExp(whole.title.trim())}\\s*\\n+`), '');
  }
  const parsed = validateDoc(
    markdownToDoc(source.trim(), {
      resolvePage: (target) => resolveLinkTarget(state, target),
      resolveFile: () => null,
    }),
  );
  if (!parsed.ok) throw new ToolError('That Markdown could not be read. Try simpler Markdown.');
  // wave9: model-authored revision markup must not be planted in the
  // vault — it would surface later as a pending decision nobody made,
  // and the final-view diff the user approves would not show it
  if (docHasRevisions(parsed.value))
    throw new ToolError(
      'That Markdown contains tracked-revision markup ({--…--} / {++…++}), which the assistant cannot write. Send the plain final wording instead.',
    );
  return parsed.value;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const describe = (state: WorkspaceState, item: PageMeta, ctx: ToolEgressContext) => {
  const unreadable = getSession().unreadable;
  const visibleChildren = childrenOf(state.pages, item.id).filter((child) =>
    pageVisibleToModel(child, state, unreadable, ctx.remote),
  ).length;
  return [
    `- ${displayTitle(item)} (id: ${item.id}`,
    item.kind !== 'page' ? `, ${item.kind}` : '',
    item.dailyDate ? `, daily note for ${item.dailyDate}` : '',
    `, ${visibleChildren} subpages)`,
  ].join('');
};

function readPage(state: WorkspaceState, found: PageMeta, ctx: ToolEgressContext): string {
  guarded(found);
  const lines = [`Title: ${displayTitle(found)}`, `Id: ${found.id}`];
  const path = pathOf(state, found.id, ctx);
  if (path) lines.push(`Inside: ${path}`);
  if (found.kind !== 'page') lines.push(`Kind: ${found.kind}`);
  if (found.dailyDate) lines.push(`Daily note for: ${found.dailyDate}`);
  if (found.tags.length) lines.push(`Tags: ${found.tags.join(', ')}`);
  lines.push(
    `Created: ${new Date(found.createdAt).toISOString()}`,
    `Edited: ${new Date(found.updatedAt).toISOString()}`,
  );
  const database = findDatabaseOf(state, found);
  if (database?.database) {
    for (const prop of database.database.properties) {
      const value = found.properties[prop.id];
      if (value !== undefined && value !== null && value !== '')
        lines.push(`${prop.name}: ${JSON.stringify(value)}`);
    }
  }
  for (const [key, value] of Object.entries(found.extra)) lines.push(`${key}: ${JSON.stringify(value)}`);
  if (found.kind === 'canvas') {
    lines.push('', 'This is a canvas of cards and drawings. Its cards are not readable as text here.');
    return lines.join('\n');
  }
  if (found.kind === 'database') {
    // row titles are the rows' material: locked/unreadable rows never
    // list, and remotely neither do rows above the allowed level
    const unreadable = getSession().unreadable;
    const rows = childrenOf(state.pages, found.id).filter((row) =>
      pageVisibleToModel(row, state, unreadable, ctx.remote),
    );
    lines.push('', `Rows (${rows.length}):`, ...rows.slice(0, 200).map((row) => describe(state, row, ctx)));
  }
  lines.push('', '---', pageMarkdown(state, state.docs[found.id], ctx) || '(empty page)');
  return lines.join('\n');
}

const MAX_RESULT = 60_000;
const clip = (value: string) =>
  value.length > MAX_RESULT ? `${value.slice(0, MAX_RESULT)}\n\n[cut short, the page is longer]` : value;

// runs a tool; reading happens straight away, a change comes back as a proposal to approve.
// P0-1 (kimi26): results are assembled under the egress verdict —
// remotely, pages above the allowed level are excluded/withheld
// before any content, title or snippet is formed, and every result
// carries the level of what is actually inside it for chat's gate.
export function runTool(call: ToolCall, ctx: ToolEgressContext): ToolOutcome {
  const state = getState();
  const unreadable = getSession().unreadable;
  const input = call.input;
  const levelOf = (found: PageMeta): DataLevel => pageModelLevel(found, state, unreadable) ?? 'L3';
  const withheld = (level: DataLevel): ToolOutcome => ({
    kind: 'result',
    content: withheldText(level),
    level: 'L0',
    withheldLevel: level,
  });
  // assembled content is carrier-scanned: an allowed page quoting
  // above-level material verbatim raises the result, and remotely
  // the whole result is withheld at that level
  const checked = (content: string, base: DataLevel): ToolOutcome => {
    // patrol 1512 P1: null history (load failed) must reach
    // contentLevel as null -> L3; `?? []` turned it into an empty
    // history and the carrier scan silently passed. A runtime
    // undefined (forged ctx) is null too, never empty.
    const level = contentLevel(state, base, content, ctx.history ?? null, unreadable);
    return ctx.remote && !remoteAllowed(level, state)
      ? withheld(level)
      : { kind: 'result', content, level };
  };
  try {
    if ('__invalid' in input) throw new ToolError('The tool input was not valid JSON.');
    switch (call.name) {
      case 'search_pages': {
        const limit =
          typeof input.limit === 'number' && Number.isFinite(input.limit)
            ? Math.min(50, Math.max(1, Math.floor(input.limit)))
            : 10;
        // wave22: unreadable pages keep their last doc in memory after an
        // external corruption; guarded() withholds them from read_page, so
        // search must withhold their snippets too, before the limit.
        // P0-1: the same exclusion, before the limit, for every page the
        // model may not see at this locality (encrypted/unreadable
        // always; above-level remotely).
        const results = searchWorkspace(state, text(input, 'query'), limit, 3, {
          exclude: (page) => !pageVisibleToModel(page, state, unreadable, ctx.remote),
        });
        if (results.length === 0) return { kind: 'result', content: 'No pages match.', level: 'L0' };
        return checked(
          results
            .map((result) =>
              [
                describe(state, result.page, ctx),
                pathOf(state, result.page.id, ctx)
                  ? `  inside: ${pathOf(state, result.page.id, ctx)}`
                  : '',
                ...result.snippets.map((snippet) => `  …${snippet.before}${snippet.match}${snippet.after}…`),
              ]
                .filter(Boolean)
                .join('\n'),
            )
            .join('\n'),
          highestLevel(results.map((result) => levelOf(result.page))),
        );
      }
      case 'list_pages': {
        const parent = text(input, 'parent', false);
        const parentPage = parent ? guarded(findPage(state, parent)) : null;
        if (parentPage && ctx.remote && !remoteAllowed(levelOf(parentPage), state))
          return withheld(levelOf(parentPage));
        const children = childrenOf(state.pages, parentPage?.id ?? null).filter((child) =>
          pageVisibleToModel(child, state, unreadable, ctx.remote),
        );
        return checked(
          children.length
            ? children.map((child) => describe(state, child, ctx)).join('\n')
            : 'No pages here.',
          children.length ? highestLevel(children.map(levelOf)) : 'L0',
        );
      }
      case 'read_page': {
        const found = guarded(findPage(state, text(input, 'page')));
        const level = levelOf(found);
        if (ctx.remote && !remoteAllowed(level, state)) return withheld(level);
        return checked(clip(readPage(state, found, ctx)), level);
      }
      case 'current_page': {
        const route = activeRoute();
        const open = route.name === 'page' ? state.pages[route.id] : undefined;
        if (!open)
          return {
            kind: 'result',
            content: `No page is open, the user is on the ${route.name} view.`,
            level: 'L0',
          };
        if (!pageVisibleToModel(open, state, unreadable, ctx.remote))
          return {
            kind: 'result',
            content: 'The user has a page open that is withheld from this model.',
            level: 'L0',
            withheldLevel: levelOf(open),
          };
        return {
          kind: 'result',
          content: `The user has "${displayTitle(open)}" open (id: ${open.id}).`,
          level: levelOf(open),
        };
      }
      case 'todays_note': {
        const id = ensureToday();
        const today = id ? getState().pages[id] : undefined;
        if (!today) throw new ToolError("Today's note could not be made.");
        if (!pageVisibleToModel(today, state, unreadable, ctx.remote))
          return withheld(levelOf(today));
        return {
          kind: 'result',
          content: `Today's note is "${displayTitle(today)}" (id: ${today.id}, ${dateKey(new Date())}).`,
          level: levelOf(today),
        };
      }
      case 'open_page': {
        const found = findPage(state, text(input, 'page'));
        openPage(found.id);
        // opening is a local UI act; the title only goes back to a
        // model allowed to see the page
        return pageVisibleToModel(found, state, unreadable, ctx.remote)
          ? { kind: 'result', content: `Opened "${displayTitle(found)}".`, level: levelOf(found) }
          : { kind: 'result', content: 'Opened the page.', level: 'L0', withheldLevel: levelOf(found) };
      }
      case 'create_page':
        return { kind: 'proposal', proposal: proposeCreate(state, input) };
      case 'trash_page':
        return { kind: 'proposal', proposal: proposeTrash(state, input) };
      case 'replace_selection':
        // the tool is only offered while the selection is model-visible;
        // a model naming it anyway gets the withheld verdict, not a proposal
        if (!selectionContext(ctx.remote)) return withheld(selectionLevel() ?? 'L3');
        try {
          return { kind: 'proposal', proposal: proposeSelectionChange(text(input, 'markdown')) };
        } catch (error) {
          throw new ToolError(error instanceof Error ? error.message : String(error));
        }
      case 'edit_page':
      case 'continue_text':
      case 'append_to_page':
      case 'replace_page':
        return { kind: 'proposal', proposal: proposeChange(state, call.name, input) };
      default:
        throw new ToolError(`There is no tool called ${call.name}.`);
    }
  } catch (error) {
    // ToolError messages are written title-free above; an unexpected
    // error's text is unprovenanced, so it is levelled L3 and chat's
    // gate replaces it before any remote send
    return error instanceof ToolError
      ? { kind: 'result', content: error.message, isError: true, level: 'L1' }
      : {
          kind: 'result',
          content: `Something went wrong: ${String(error)}`,
          isError: true,
          level: 'L3',
        };
  }
}

function proposeCreate(state: WorkspaceState, input: Record<string, unknown>): Proposal {
  const title = text(input, 'title').trim() || 'Untitled';
  const markdown = text(input, 'markdown');
  const parentRef = text(input, 'parent', false);
  const parent = parentRef ? findPage(state, parentRef) : null;
  if (parent) guarded(parent);
  const doc = markdownDoc(state, markdown, { title });
  return {
    title: `New page “${title}”${parent ? ` inside “${displayTitle(parent)}”` : ''}`,
    pageId: null,
    before: '',
    after: pageMarkdown(state, doc, { remote: false }),
    // title/content are model-authored; the applied message names only those
    level: 'L1',
    apply: async () => {
      // wave58: the parent may have locked since this was proposed;
      // the session guard does not check a create's parent
      if (parent) {
        const current = getState().pages[parent.id];
        if (!current || isEffectivelyTrashed(getState().pages, current.id))
          throw new Error('The parent page is no longer there. Nothing was changed.');
        guarded(current);
      }
      const id = newId();
      const result = run({
        type: 'page.create',
        id,
        parentId: parent?.id ?? null,
        now: Date.now(),
        title,
        doc,
      });
      if (!result.ok) throw new Error(result.error);
      if (parent) expandPage(parent.id);
      return {
        pageId: id,
        message: `Made "${title}" (id: ${id}).`,
        undo: () => run({ type: 'page.trash', id, now: Date.now() }),
      };
    },
  };
}

function proposeTrash(state: WorkspaceState, input: Record<string, unknown>): Proposal {
  const found = guarded(findPage(state, text(input, 'page')));
  const inside = descendantsOf(state.pages, found.id).length;
  return {
    title: `Move “${displayTitle(found)}”${inside ? ` and the ${inside} page${inside === 1 ? '' : 's'} inside it` : ''} to the trash`,
    pageId: found.id,
    before: found.kind === 'page' ? pageMarkdown(state, state.docs[found.id], { remote: false }) : '',
    after: '',
    level: pageModelLevel(found, state, getSession().unreadable) ?? 'L3',
    apply: async () => {
      // wave58: re-guard at apply, as in proposeChange
      const current = getState().pages[found.id];
      if (!current || isEffectivelyTrashed(getState().pages, current.id))
        throw new Error('The page is no longer there. Nothing was changed.');
      guarded(current);
      const result = run({ type: 'page.trash', id: found.id, now: Date.now() });
      if (!result.ok) throw new Error(result.error);
      return {
        pageId: found.id,
        message: `Moved "${displayTitle(found)}" to the trash. It can be restored from there.`,
        undo: () => run({ type: 'page.restore', id: found.id }),
      };
    },
  };
}

function proposeChange(state: WorkspaceState, tool: string, input: Record<string, unknown>): Proposal {
  const found = writable(findPage(state, text(input, 'page')));
  const original = state.docs[found.id];
  // wave9: editing from the final view would silently accept every
  // pending insertion and drop every pending deletion on apply.
  // Refuse until the arbitrator decides them in the revision bar —
  // same gate as export (exportGate).
  if (original && docHasRevisions(original))
    throw new ToolError(
      'That page has pending tracked revisions. Accept or reject them first; the assistant will not resolve them as a side effect of an edit. Nothing was changed.',
    );
  const before = pageMarkdown(state, original, { remote: false });
  let after: string;
  if (tool === 'edit_page' || tool === 'continue_text') {
    const continuing = tool === 'continue_text';
    const find = text(input, continuing ? 'after' : 'find');
    if (!find) throw new ToolError(`"${continuing ? 'after' : 'find'}" is empty, say where in the page.`);
    const count = before.split(find).length - 1;
    if (count === 0)
      throw new ToolError('That text is not in the page. Read the page again and copy the text exactly.');
    if (count > 1)
      throw new ToolError(
        `That text appears ${count} times. Include more of the text around it so it is unique.`,
      );
    // continuing keeps every word that was there and only adds after it
    const replacement = continuing ? find + text(input, 'markdown') : text(input, 'replace');
    after = before.replace(find, () => replacement);
  } else if (tool === 'append_to_page') {
    after = `${before.trimEnd()}${before.trim() ? '\n\n' : ''}${text(input, 'markdown').trim()}`;
  } else after = text(input, 'markdown');
  const doc = markdownDoc(state, after, tool === 'replace_page' ? {} : null);
  const verb = tool === 'append_to_page' ? 'Add to' : tool === 'replace_page' ? 'Rewrite' : 'Edit';
  return {
    title: `${verb} “${displayTitle(found)}”`,
    pageId: found.id,
    before,
    after: pageMarkdown(state, doc, { remote: false }),
    level: pageModelLevel(found, state, getSession().unreadable) ?? 'L3',
    apply: async () => {
      // wave58: the page may have locked since this was proposed,
      // with its doc untouched; re-guard before writing
      const current = getState().pages[found.id];
      if (!current || isEffectivelyTrashed(getState().pages, current.id))
        throw new Error('The page is no longer there. Nothing was changed.');
      writable(current);
      // the page changed since this was proposed, so the proposal no longer fits it
      if (getState().docs[found.id] !== original)
        throw new Error('The page changed in the meantime. Read it again before changing it.');
      await getSession().keepVersion(found.id);
      const result = run({ type: 'page.setDoc', id: found.id, doc, now: Date.now() });
      if (!result.ok) throw new Error(result.error);
      return {
        pageId: found.id,
        message: `Changed "${displayTitle(found)}". The earlier version is kept in its page history.`,
        undo: () => {
          if (original) run({ type: 'page.setDoc', id: found.id, doc: original, now: Date.now() });
        },
      };
    },
  };
}
