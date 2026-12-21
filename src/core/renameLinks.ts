// wave31: title-keyed wiki references follow a rename on the stored
// side, the way vault files already rewrite [[links]] on disk. A doc
// link written before its page existed is stored as a bare target
// string and resolves by title at render time; renaming that page left
// it dangling (a click then creates a fresh page with the old name).
// The same keying sits in extra: templateFor names its database by
// title, repeat-into names its page by title path. Resolved doc links
// carry the page id and never dangle, and unrelated extra values are
// the user's own text, so neither is touched. Every decision is made
// against the prior state in one pass, so a batch title swap crosses
// both references instead of double-rewriting one. Trashed holders
// follow, so a restored page's links still land. S7 (0712 P1-2): an
// unlocked encrypted holder's doc is in memory and its write goes
// back through the encrypted path, so it follows too — skipping it
// left target-string links dangling into a forked same-name page.
// A locked holder has no doc here and applySync drops unreadable
// extras, so nothing is rewritten outside the password gate.
import { displayTitle } from './model';
import type { DocNode, PageId, WorkspaceState } from './model';
import { INTO_KEY, pageAtPath, pagePath } from './recurring';
import { foldText, resolveLinkTarget } from './search';
import { TEMPLATE_FOR, templateDatabaseName } from './templates';
import { isDescendantOf, livePages } from './tree';
import { findKey } from './vault/frontmatter';

export interface WikiRenameUpdates {
  docs: Array<{ id: PageId; doc: DocNode }>;
  extras: Array<{ id: PageId; extra: Record<string, unknown> }>;
}

interface Rename {
  id: PageId;
  oldName: string;
  newName: string;
}

const sameName = (a: string, b: string) => foldText(a.trim()) === foldText(b.trim());

// the written form of a wiki value: [[name|alias]], [[name]] or bare
function rewriteWikiValue(value: string, name: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith('[[') || !trimmed.endsWith(']]')) return name;
  const inner = trimmed.slice(2, -2);
  const bar = inner.indexOf('|');
  return bar === -1 ? `[[${name}]]` : `[[${name}${inner.slice(bar)}]]`;
}

function docUpdates(prior: WorkspaceState, renames: Map<PageId, Rename>): WikiRenameUpdates['docs'] {
  const updates: WikiRenameUpdates['docs'] = [];
  for (const [id, doc] of Object.entries(prior.docs)) {
    const holder = prior.pages[id];
    if (!holder) continue;
    let changed = false;
    const visit = (node: DocNode): DocNode => {
      if (
        node.type === 'pageLink' &&
        typeof node.attrs?.id !== 'string' &&
        typeof node.attrs?.target === 'string'
      ) {
        const target = node.attrs.target;
        const resolved = resolveLinkTarget(prior, target);
        const rename = resolved ? renames.get(resolved) : undefined;
        if (rename) {
          changed = true;
          // keep the written shape: any path prefix and .md/.canvas
          // suffix stay, only the naming part follows the page
          const clean = target.trim();
          const suffix = /\.(md|canvas)$/i.exec(clean)?.[0] ?? '';
          const stem = suffix ? clean.slice(0, -suffix.length) : clean;
          const slash = stem.lastIndexOf('/');
          const nextTarget = (slash === -1 ? '' : stem.slice(0, slash + 1)) + rename.newName + suffix;
          const attrs: Record<string, unknown> = { ...node.attrs, target: nextTarget };
          // a label that was just the old name follows; an alias is
          // the writer's own words and stays
          if (
            typeof node.attrs.alias !== 'string' &&
            typeof node.attrs.label === 'string' &&
            sameName(node.attrs.label, rename.oldName)
          )
            attrs.label = rename.newName;
          return { ...node, attrs };
        }
      }
      if (!node.content) return node;
      const content = node.content.map(visit);
      return content.some((child, index) => child !== node.content![index]) ? { ...node, content } : node;
    };
    const next = visit(doc);
    if (changed) updates.push({ id, doc: next });
  }
  return updates;
}

function extraUpdates(
  prior: WorkspaceState,
  next: WorkspaceState,
  renames: Map<PageId, Rename>,
): WikiRenameUpdates['extras'] {
  const updates: WikiRenameUpdates['extras'] = [];
  for (const holder of Object.values(prior.pages)) {
    if (holder.encrypted && !prior.docs[holder.id]) continue;
    let extra: Record<string, unknown> | null = null;
    const set = (key: string, value: unknown) => {
      extra = { ...(extra ?? holder.extra), [key]: value };
    };

    // templateFor names its database by title alone; while another
    // live database carried the old name before the rename too, the
    // value could mean either and stays (the wave30 relation guard).
    // A twin that only takes the old name in this batch — a title
    // swap — does not block: the value meant the renamed database
    const templateName = templateDatabaseName(holder);
    if (templateName) {
      for (const rename of renames.values()) {
        if (!sameName(templateName, rename.oldName)) continue;
        const keptByOther = livePages(prior.pages).some(
          (page) =>
            page.id !== rename.id &&
            page.kind === 'database' &&
            sameName(displayTitle(page), rename.oldName) &&
            next.pages[page.id] !== undefined &&
            sameName(displayTitle(next.pages[page.id]!), rename.oldName),
        );
        if (keptByOther) continue;
        const raw = holder.extra[TEMPLATE_FOR];
        if (typeof raw === 'string') set(TEMPLATE_FOR, rewriteWikiValue(raw, rename.newName));
        else if (Array.isArray(raw) && typeof raw[0] === 'string')
          set(TEMPLATE_FOR, [rewriteWikiValue(raw[0], rename.newName), ...raw.slice(1)]);
      }
    }

    // repeat-into resolves by exact title path, then by basename;
    // renaming the page or any ancestor breaks the path and the
    // fallback can land on a same-named page elsewhere
    const intoKey = findKey(holder.extra, INTO_KEY);
    const into = intoKey ? holder.extra[intoKey] : undefined;
    if (intoKey && typeof into === 'string') {
      const resolved = pageAtPath(prior, into);
      if (resolved) {
        const hit = [...renames.values()].find(
          (rename) => rename.id === resolved || isDescendantOf(prior.pages, resolved, rename.id),
        );
        if (hit) {
          const written = into
            .trim()
            .replace(/^\[\[|\]\]$/g, '')
            .split('|')[0]!
            .trim();
          const pathForm = written.includes('/');
          // an ancestor rename only breaks the path form; a plain
          // name still resolves to the same first match
          if (hit.id === resolved || pathForm) {
            const newName = displayTitle(next.pages[resolved]);
            const taken = livePages(next.pages).some(
              (page) => page.id !== resolved && sameName(displayTitle(page), newName),
            );
            const name = pathForm || taken ? pagePath(next, resolved) : newName;
            const value = rewriteWikiValue(into, name);
            if (value !== into) set(intoKey, value);
          }
        }
      }
    }

    if (extra) updates.push({ id: holder.id, extra });
  }
  return updates;
}

// wave32: repeat-into is the one reference a move can break — it is
// written as the full title path and resolves exact-path first, then
// by basename, so moving the page or an ancestor leaves a stale path
// whose fallback can land on a same-named page (a batch swap of two
// same-named pages makes the written path name the other page
// exactly). Doc targets resolve by title/basename only and templateFor
// by title, so a move never changes where they land. The holder's
// current value is read from next, so a rename rewrite earlier in the
// same batch is built on, not clobbered; a value already retargeted
// elsewhere in the batch is the writer's and stays. When the new path
// string is the written one yet resolves elsewhere (two identical
// paths), no rewrite can tell the pages apart and nothing is touched.
export function wikiMoveUpdates(
  prior: WorkspaceState,
  next: WorkspaceState,
  movedIds: Iterable<PageId>,
): Pick<WikiRenameUpdates, 'extras'> {
  const anyParentChanged = [...movedIds].some(
    (id) => prior.pages[id] && next.pages[id] && prior.pages[id]!.parentId !== next.pages[id]!.parentId,
  );
  if (!anyParentChanged) return { extras: [] };
  const liveNext = new Set(livePages(next.pages).map((page) => page.id));
  const updates: WikiRenameUpdates['extras'] = [];
  for (const holder of Object.values(prior.pages)) {
    if (holder.encrypted && !prior.docs[holder.id]) continue;
    const intoKey = findKey(holder.extra, INTO_KEY);
    const priorInto = intoKey ? holder.extra[intoKey] : undefined;
    if (!intoKey || typeof priorInto !== 'string') continue;
    const resolved = pageAtPath(prior, priorInto);
    if (!resolved || !liveNext.has(resolved)) continue;
    const currentHolder = next.pages[holder.id];
    if (!currentHolder) continue;
    const currentInto =
      typeof currentHolder.extra[intoKey] === 'string' ? (currentHolder.extra[intoKey] as string) : priorInto;
    if (currentInto !== priorInto) {
      // a value retargeted in the batch is the writer's: it dangles or
      // names another page by its exact path. A rename rewrite that
      // only basename-resolves to a twin was stolen, not retargeted
      const currentResolved = pageAtPath(next, currentInto);
      const currentWritten = currentInto
        .trim()
        .replace(/^\[\[|\]\]$/g, '')
        .split('|')[0]!
        .trim();
      if (
        currentResolved === null ||
        (currentResolved !== resolved &&
          foldText(currentWritten) === foldText(pagePath(next, currentResolved)))
      )
        continue;
    }
    const written = currentInto
      .trim()
      .replace(/^\[\[|\]\]$/g, '')
      .split('|')[0]!
      .trim();
    const newPath = pagePath(next, resolved);
    const pathChanged = foldText(pagePath(prior, resolved)) !== foldText(newPath);
    const stolen = pageAtPath(next, currentInto) !== resolved;
    // a plain name that still lands on the same page keeps its shape;
    // a path form follows the page so a later twin cannot steal it
    if (!stolen && !(written.includes('/') && pathChanged && foldText(written) !== foldText(newPath)))
      continue;
    const value = rewriteWikiValue(currentInto, newPath);
    if (value !== currentInto)
      updates.push({ id: holder.id, extra: { ...currentHolder.extra, [intoKey]: value } });
  }
  return { extras: updates };
}

export function wikiRenameUpdates(
  prior: WorkspaceState,
  next: WorkspaceState,
  renamedIds: Iterable<PageId>,
): WikiRenameUpdates {
  const renames = new Map<PageId, Rename>();
  for (const id of renamedIds) {
    const before = prior.pages[id];
    const after = next.pages[id];
    if (!before || !after) continue;
    const oldName = displayTitle(before);
    const newName = displayTitle(after);
    if (oldName !== newName) renames.set(id, { id, oldName, newName });
  }
  if (renames.size === 0) return { docs: [], extras: [] };
  return { docs: docUpdates(prior, renames), extras: extraUpdates(prior, next, renames) };
}
