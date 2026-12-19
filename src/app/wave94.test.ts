// wave94: editor/MarkdownPaste.ts (never attacked before; grep of all
// karpathy-wave ledgers shows zero hits for "MarkdownPaste").
// Encoded promise: "bullet lists whose every item starts with a written
// checkbox become real checklists" on paste. But the checkbox is matched
// against textContent, which skips inline atoms (page links, pictures),
// while the cut that removes it counts content positions, atoms included.
// A page link sitting before or inside the written checkbox is therefore
// silently deleted by the conversion.
import { Fragment, Schema, Slice } from '@tiptap/pm/model';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { Plugin } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { MarkdownPaste } from './editor/MarkdownPaste';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
      bulletList: { group: 'block', content: 'listItem+' },
    listItem: { content: 'paragraph block*' },
    taskList: { group: 'block', content: 'taskItem+' },
    taskItem: { attrs: { checked: { default: false } }, content: 'paragraph block*' },
    pageLink: { group: 'inline', inline: true, atom: true },
    text: { group: 'inline' },
  },
  marks: { bold: {} },
});

const para = (...content: PMNode[]) => schema.nodes.paragraph!.create(null, content);
const text = (value: string) => schema.text(value);
const link = () => schema.nodes.pageLink!.create();
const item = (...blocks: PMNode[]) => schema.nodes.listItem!.create(null, blocks);
const list = (...items: PMNode[]) => schema.nodes.bulletList!.create(null, items);

// the paste transform exactly as the extension registers it
const plugins = (
  MarkdownPaste as unknown as {
    config: { addProseMirrorPlugins: (this: unknown) => Plugin[] };
  }
).config.addProseMirrorPlugins.call({
  editor: { schema },
  options: { resolvePage: () => null },
});
const paste = (node: PMNode): PMNode => {
  const slice = new Slice(Fragment.from(node), 0, 0);
  const transform = plugins[0]!.props.transformPasted!;
  const out = transform.call(plugins[0]!, slice, undefined as never, false);
  return out!.content.firstChild!;
};
const kinds = (node: PMNode): string[] => {
  const found: string[] = [];
  node.descendants((child) => {
    found.push(child.type.name);
    return true;
  });
  return found;
};

describe('wave94 written checkboxes on paste', () => {
  it('A1 a page link before the checkbox is not deleted by conversion', () => {
    const out = paste(list(item(para(link(), text('[ ] task')))));
    expect(out.type.name).toBe('bulletList');
    expect(kinds(out)).toContain('pageLink');
    expect(out.textContent).toBe('[ ] task');
  });

  it('A2 plain written checkboxes still become a real checklist', () => {
    const out = paste(list(item(para(text('[ ] one'))), item(para(text('[x] two')))));
    expect(out.type.name).toBe('taskList');
    expect(out.child(0).attrs.checked).toBe(false);
    expect(out.child(1).attrs.checked).toBe(true);
    expect(out.textContent).toBe('onetwo');
  });

  it('A3 a page link after the checkbox converts and survives', () => {
    const out = paste(list(item(para(text('[ ] '), link(), text(' task')))));
    expect(out.type.name).toBe('taskList');
    expect(kinds(out)).toContain('pageLink');
    expect(out.textContent).toBe(' task');
  });

  it('A4 one atom-first item keeps the whole list unconverted, link intact', () => {
    const out = paste(
      list(item(para(text('[ ] one'))), item(para(link(), text('[ ] two')))),
    );
    expect(out.type.name).toBe('bulletList');
    expect(kinds(out)).toContain('pageLink');
  });

  it('B1 a checkbox split across marks still converts', () => {
    const split = para(
      text('[ '),
      schema.text('] task', [schema.marks.bold!.create()]),
    );
    const out = paste(list(item(split)));
    expect(out.type.name).toBe('taskList');
    expect(out.textContent).toBe('task');
  });


  it('C1 a page link inside the brackets is not deleted', () => {
    const out = paste(list(item(para(text('['), link(), text('] task')))));
    expect(out.type.name).toBe('bulletList');
    expect(kinds(out)).toContain('pageLink');
  });

  it('C2 a nested list with an atom-first item keeps its link', () => {
    const nested = list(item(para(link(), text('[ ] sub'))));
    const out = paste(list(item(para(text('[ ] top')), nested)));
    expect(out.type.name).toBe('taskList');
    expect(kinds(out)).toContain('pageLink');
    expect(kinds(out)).toContain('bulletList');
  });

  it('C3 a page link where the trailing space belongs converts and survives', () => {
    const out = paste(list(item(para(text('[ ]'), link(), text(' task')))));
    expect(out.type.name).toBe('taskList');
    expect(kinds(out)).toContain('pageLink');
    expect(out.textContent).toBe(' task');
  });
});
