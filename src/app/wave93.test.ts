// wave93: editor/CustomEmojiText.ts (never attacked before; grep of all
// karpathy-wave ledgers shows zero hits for "CustomEmojiText").
// Encoded promise: ":name: in the text, for a picture of your own by that
// name, is drawn as the picture" — but code is literal everywhere else:
// EmojiSuggest refuses to suggest inside a codeBlock or inline code, and
// Spelling/TextDirection prune spec.code blocks. CustomEmojiText only
// skips the inline code *mark*; a codeBlock's text carries no such mark,
// so :name: inside a code block is drawn as the picture and its letters
// made transparent (editor.css .custom-emoji), hiding the literal code.
import { Schema } from '@tiptap/pm/model';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./customEmoji', () => ({
  customEmoji: (name: string) =>
    name === 'smile' ? { name, path: '.morrow/emoji/smile.png', url: 'blob:smile' } : null,
  loadCustomEmoji: () => Promise.resolve(),
}));

import { customEmojiDecorations } from './editor/CustomEmojiText';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    blockquote: { group: 'block', content: 'block+' },
    codeBlock: { group: 'block', content: 'text*', code: true, marks: '' },
    literalBlock: { group: 'block', content: 'text*', code: true, marks: '' },
    text: { group: 'inline' },
  },
  marks: { code: { code: true } },
});

const para = (text: string) => schema.nodes.paragraph!.create(null, schema.text(text));
const codePara = (text: string) =>
  schema.nodes.paragraph!.create(null, schema.text(text, [schema.marks.code!.create()]));
const block = (kind: 'codeBlock' | 'literalBlock', text: string) =>
  schema.nodes[kind]!.create(null, schema.text(text));
const doc = (...blocks: ReturnType<typeof para>[]) => schema.nodes.doc!.create(null, blocks);
const drawn = (d: ReturnType<typeof doc>) =>
  customEmojiDecorations(d)
    .find()
    .map((decoration) => d.textBetween(decoration.from, decoration.to));

describe('wave93 custom emoji in code', () => {
  it('A1 :name: inside a code block stays literal code, not a picture', () => {
    expect(drawn(doc(block('codeBlock', 'run :smile: now')))).toEqual([]);
  });

  it('A2 :name: in ordinary text is drawn as the picture', () => {
    expect(drawn(doc(para('hi :smile: there')))).toEqual([':smile:']);
  });

  it('A3 :name: in inline code stays literal', () => {
    expect(drawn(doc(codePara('run :smile: now')))).toEqual([]);
  });

  it('A4 mixed page: only the prose occurrences are drawn', () => {
    const page = doc(para(':smile:'), block('codeBlock', ':smile:'), para('again :smile:'));
    expect(drawn(page)).toEqual([':smile:', ':smile:']);
  });

  it('B1 an unknown name is left as written', () => {
    expect(drawn(doc(para(':nosuch: and :smile:')))).toEqual([':smile:']);
  });

  it('B2 adjacent occurrences are both drawn', () => {
    expect(drawn(doc(para(':smile::smile:')))).toEqual([':smile:', ':smile:']);
  });

  it('C1 a code block nested in a quote is still literal', () => {
    const quoted = schema.nodes.blockquote!.create(null, block('codeBlock', ':smile:'));
    expect(drawn(doc(quoted, para(':smile:')))).toEqual([':smile:']);
  });

  it('C2 any spec.code block is literal, whatever its node name', () => {
    expect(drawn(doc(block('literalBlock', ':smile:'), para(':smile:')))).toEqual([':smile:']);
  });

  it('C3 prose after a code block is still drawn (pruning stays local)', () => {
    expect(drawn(doc(block('codeBlock', 'plain code'), para(':smile:')))).toEqual([':smile:']);
  });
});
