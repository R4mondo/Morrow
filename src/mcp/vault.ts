import { decodeHTML, decodeHTMLAttribute } from 'entities';
import MarkdownIt from 'markdown-it';
import { appDataDir, isMcpConfigEnabled } from './config';
import { assembledLevel, effectiveLevel, vaultIsSynthetic } from '../shell/ai';
import type { DataLevel } from '../shell/ai';
import {
  DISCLOSURE_ANCHOR_FILE,
  DISCLOSURE_FILE,
  DisclosureLog,
  summaryForLog,
} from '../shell/disclosure';
// Standalone vault manager for Morrow MCP server.
// Directly interacts with the file system and uses Morrow's core pure logic without requiring Electron.

import { lstat, mkdir, readdir, readFile, rename, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { boundedSnapshotTags } from '../core/history';
import { displayTitle, emptyDoc } from '../core/model';
import type { PageId, PageMeta, Snapshot, WorkspaceState } from '../core/model';
import { applyCommand } from '../core/commands';
import type { Command } from '../core/commands';
import { searchWorkspace } from '../core/search';
import type { SearchResult } from '../core/search';
import { collectTags } from '../core/tags';
import type { TagSummary } from '../core/tags';
import { buildGraph, DEFAULT_GRAPH_OPTIONS } from '../core/graph';
import type { GraphOptions, GraphNode, GraphLink } from '../core/graph';
import { loadVault, MAX_PAGE_BYTES, readRegistry } from '../core/vault/load';
import type { ScannedFile, ScannedFolder, VaultScan, RegistryEntry } from '../core/vault/load';
import { linkTargets, placePages } from '../core/vault/layout';
import type { Placement } from '../core/vault/layout';
import { composeFrontmatter, managedFrontmatter, renderPageText } from '../core/vault/pageFile';
import { splitFrontmatter } from '../core/vault/frontmatter';
import type { PageSource } from '../core/vault/pageFile';
import {
  basename,
  dirname,
  isHiddenPath,
  isInTrash,
  isPageFile,
  MORROW_DIR,
  TRASH_DIR,
} from '../core/vault/paths';
import { childrenOf, descendantsOf, isEffectivelyTrashed, livePages } from '../core/tree';
import { markdownToDoc } from '../core/markdown/parse';
import { docToMarkdown } from '../core/markdown/serialize';
import {
  dailyInsertIndex,
  dailyTitle,
  dateKey,
  findDailyNote,
  findJournal,
  JOURNAL_TITLE,
} from '../core/daily';

const MAX_DEPTH = 64;
const MAX_FILES = 200_000;
const MAX_TEXT_BYTES = 32 * 1024 * 1024;
const TEMP_PREFIX = '.morrow-tmp-';

// wave58: tool content is a page body, never frontmatter — the same
// rule the assistant applies to whole-body markdown. Written verbatim
// under an empty managed block, a leading --- block became the file's
// real frontmatter on reload: Status landed as a database property,
// kind/tags/classification as managed fields, and a non-map block
// bricked the page unreadable.
const bodyOf = (content: string): string => {
  const split = splitFrontmatter(content);
  return split.head ? split.body : content;
};

// S1 (kimi26): the MCP caller is an external agent of unknown
// locality, so material leaves at the remote egress口径
// (app/assistant/egress.ts remoteAllowed): L0/L1 may leave, L2 only
// as whole-vault synthetic demo material, L3 — every unmarked page —
// never. The classification gate lives in this manager so no handler
// can forget it; disclosure accounting lives in the handler layer
// (src/mcp/handler.ts), the only MCP surface.
const LEVEL_RANK: Record<DataLevel, number> = { L0: 0, L1: 1, L2: 2, L3: 3 };
export const highestMcpLevel = (levels: DataLevel[]): DataLevel =>
  levels.reduce<DataLevel>((best, level) => (LEVEL_RANK[level] > LEVEL_RANK[best] ? level : best), 'L0');

/**
 * Patrol 1641: the parser audit withheld a visible page's whole
 * body, and the marker itself told the caller the page exists and
 * links to undisclosable material. Internal sentinel only — every
 * surface converts it to the ordinary not-found answer (read) or
 * drops the result (search), so withheld and missing are the same
 * shape. Never let this message reach a caller.
 */
class AuditWithheldError extends Error {}

/** generic withheld text: no title, id or content of the page */
export const mcpWithheldText = (level: DataLevel): string =>
  `Withheld: that material is classified ${level} and cannot be read or changed over MCP. ` +
  'L3 never leaves this machine and real L2 stays local too; ' +
  'work from lower-classified pages, or classify the page in Morrow first.';


// F1 (1312): bracket-balancing scan for [label](dest), [label][ref]
// and [label] shortcut constructs. A regex only ever balances one
// nesting level, so [a [b [Secret] c] d](Secret.md) kept its dest;
// this scanner walks escapes and code spans and matches brackets at
// any depth, then judges the decoded dest / label text it was given.
function scrubBracketLinks(
  markdown: string,
  isHidden: (target: string) => boolean,
  label: (text: string) => string,
  labelText: (text: string) => string,
  hidden: Set<string>,
): string {
  let out = '';
  let i = 0;
  const n = markdown.length;
  // index just past the bracket matching the one at `open`, or -1
  const matchBracket = (open: number): number => {
    let depth = 0;
    for (let j = open; j < n; j++) {
      const ch = markdown[j]!;
      if (ch === '\\') j++;
      else if (ch === '`') {
        const ticks = /^`+/.exec(markdown.slice(j))![0];
        const close = markdown.indexOf(ticks, j + ticks.length);
        if (close !== -1) j = close + ticks.length - 1;
      } else if (ch === '[') depth++;
      else if (ch === ']' && --depth === 0) return j + 1;
    }
    return -1;
  };
  const matchParen = (open: number): number => {
    let depth = 0;
    for (let j = open; j < n; j++) {
      const ch = markdown[j]!;
      if (ch === '\\') j++;
      else if (ch === '<' && depth === 1) {
        const close = markdown.indexOf('>', j);
        if (close !== -1) j = close;
      } else if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) return j + 1;
    }
    return -1;
  };
  while (i < n) {
    const bang = markdown[i] === '!' && markdown[i + 1] === '[';
    if (markdown[i] !== '[' && !bang) {
      out += markdown[i++];
      continue;
    }
    const open = bang ? i + 1 : i;
    // wiki links were scrubbed already; leave [[...]] whole
    if (markdown[open + 1] === '[') {
      out += markdown.slice(i, open + 2);
      i = open + 2;
      continue;
    }
    const close = matchBracket(open);
    if (close === -1) {
      out += markdown[i++];
      continue;
    }
    const text = markdown.slice(open + 1, close - 1);
    const prefix = bang ? '!' : '';
    if (markdown[close] === '(') {
      const end = matchParen(close);
      if (end !== -1) {
        const inner = markdown.slice(close + 1, end - 1).trim();
        const dest = inner.startsWith('<')
          ? inner.slice(0, inner.indexOf('>') + 1)
          : inner.split(/\s+/)[0]!;
        out += isHidden(dest) ? `${prefix}[${label(text)}](withheld)` : markdown.slice(i, end);
        i = end;
        continue;
      }
    }
    if (markdown[close] === '[') {
      const refEnd = matchBracket(close);
      if (refEnd !== -1) {
        const ref = markdown.slice(close + 1, refEnd - 1);
        // 1332 increment F1: the ref itself names the page —
        // [click][Secret] leaked the title even with the definition
        // scrubbed, and with an open definition too
        const refPlain = labelText(ref);
        out +=
          label(text) === 'withheld' || label(ref) === 'withheld' || hidden.has(refPlain)
            ? `${prefix}[${label(text)}][withheld]`
            : markdown.slice(i, refEnd);
        i = refEnd;
        continue;
      }
    }
    // shortcut reference: [Secret] names the hidden page in plain
    // sight; the footnote form [^Secret] reads the same
    const plain = labelText(text).replace(/^\^/, '');
    out += plain !== '' && hidden.has(plain) ? `${prefix}[withheld]` : markdown.slice(i, close);
    i = close;
  }
  return out;
}

export class McpVaultManager {
  private state: WorkspaceState = { pages: {}, docs: {} };
  private layout: Map<PageId, Placement> = new Map();
  private sources: Map<PageId, PageSource> = new Map();
  private texts: Map<PageId, string> = new Map();
  private folderOnly: Set<PageId> = new Set();
  private reserved: Set<string> = new Set();
  // wave21: pages whose content could not be read at load (locked
  // encrypted, corrupt, oversized, broken canvas). The session guard and
  // the assistant tools refuse to read or change them; MCP must too, or
  // an external caller overwrites ciphertext/corrupt files it cannot see.
  private unreadable: Set<PageId> = new Set();
  // wave23: registry entries for pages a truncated scan could not see
  private oldRegistry = new Map<string, RegistryEntry>();
  private scanTruncated = false;
  // patrol 1152 P1: prepare's registry write waits for the call's
  // disclosure line; history feeds the carrier scan like askAi's
  private pendingRegistry = false;
  private history: Snapshot[] = [];
  private historyUnavailable = false;

  private constructor(public readonly vaultPath: string) {}

  public static async open(customPath?: string): Promise<McpVaultManager> {
    const resolvedPath = await resolveVaultPath(customPath);
    const manager = new McpVaultManager(resolvedPath);
    await manager.reload();
    return manager;
  }

  public async assertEnabled(): Promise<void> {
    const enabled = await isMcpConfigEnabled(this.vaultPath);
    if (!enabled) {
      throw new Error(
        'Morrow MCP is disabled in settings. Please enable the MCP switch in Morrow (Settings > Assistant).',
      );
    }
  }

  /**
   * S1: every handler call starts here — switch re-checked and the
   * vault reloaded from disk, so a page encrypted, edited, created
   * or deleted in the app after this long-lived server opened is
   * never served (or listed, searched, graphed) from stale memory.
   * Mutations reload again inside, as before (wave59).
   */
  public async prepare(): Promise<void> {
    await this.assertEnabled();
    await this.reload({ deferRegistry: true });
  }

  /** write the registry prepare deferred, once the call is recorded */
  public async flushRegistry(): Promise<void> {
    if (!this.pendingRegistry) return;
    this.pendingRegistry = false;
    await this.saveRegistry();
  }

  // ---- classification gate (S1) ----

  public levelOf(page: PageMeta): DataLevel {
    return effectiveLevel(page, this.state);
  }

  /** may this page's material leave to the external caller at all? */
  public levelAllowed(level: DataLevel): boolean {
    return level === 'L0' || level === 'L1' || (level === 'L2' && vaultIsSynthetic(this.state));
  }

  public isVisible(page: PageMeta): boolean {
    // patrol 1152 B1: ancestors count too — an L1 child of an L3
    // parent leaked the parent's title through its file path and
    // search path even though its own body was clean. A page is
    // visible only when its whole chain is.
    const seen = new Set<string>();
    let current: PageMeta | undefined = page;
    while (current) {
      if (seen.has(current.id)) return false;
      seen.add(current.id);
      if (current.encrypted || this.unreadable.has(current.id) || !this.levelAllowed(this.levelOf(current)))
        return false;
      if (!current.parentId) return true;
      current = this.state.pages[current.parentId];
      if (!current) return false;
    }
    return true;
  }

  /** visible live pages, for resources/prompts that enumerate */
  public visiblePages(): PageMeta[] {
    return livePages(this.state.pages).filter((page) => this.isVisible(page));
  }

  /**
   * carrier scan: assembled text quoting above-level material
   * verbatim, deleted wording in history included (patrol 1152 P1:
   * MCP assembledLevel carried no history, so a quote of a deleted
   * L3 version left inside an L1 page). Unreadable history fails
   * closed at L3, the askAi口径.
   */
  public carrierLevel(text: string): DataLevel {
    if (this.historyUnavailable) return 'L3';
    return assembledLevel(this.state, [text], this.history, this.unreadable);
  }

  /**
   * S1: a wiki link's target is the target page's material — links
   * from a visible page to a page MCP may not disclose render as
   * [[withheld]], same口径 as the assistant's pageMarkdown
   * placeholder. Plain prose mentions stay: they are the visible
   * page's own wording at its own level.
   */
  public scrubHiddenLinks(markdown: string): string {
    // E1 (1232) + F1 (1252) + F1 (1312): judge a link by its decoded
    // target and its label's text content, never by spelling variants
    // of the hidden name. Attribute/dest decoding is HTML attribute
    // semantics (patrol 1503 F1: numeric references decode without
    // a semicolon, legacy named ones stay literal against alnum/= —
    // CommonMark unescapeAll required the semicolon and let
    // refres&#104 through), labels are read as text (HTML tags,
    // emphasis, brackets and zero-width splits removed), and inline
    // links are found by bracket balancing, so nesting depth does
    // not matter. %-encoding, paths, backslashes, query/fragment,
    // .markdown, titles, reference definitions (dest on the next
    // line, indented or not), autolinks and every URL-bearing HTML
    // attribute normalize to the same name before comparison.
    const hidden = new Set<string>();
    for (const page of livePages(this.state.pages)) {
      if (this.isVisible(page)) continue;
      for (const name of [
        displayTitle(page),
        page.id,
        ...(Array.isArray(page.extra?.aliases) ? page.extra.aliases.map(String) : []),
      ])
        if (name.trim()) hidden.add(name.trim().normalize('NFKC').toLowerCase());
    }
    if (hidden.size === 0) return markdown;
    const utils = new MarkdownIt().utils;
    const unescape = utils.unescapeAll;
    // single pass: HTML attribute entities first, then markdown
    // backslash escapes only — re-running entity decoding would
    // double-decode &amp;#104; into a refresh the browser never sees
    const decodeAttr = (value: string): string => utils.unescapeMd(decodeHTMLAttribute(value));
    const normalize = (target: string): string => {
      // browsers strip tab/LF/CR out of URLs before resolving them;
      // CSS escapes decode in style url() (Sec\72 et is Secret)
      let value = decodeAttr(target.trim())
        .replace(/[\t\n\r]/g, '')
        .replace(/[\p{Cf}\u034f\ufe00-\ufe0f\u{E0100}-\u{E01EF}]/gu, '')
        .replace(/^<|>$/g, '')
        .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_whole, hex: string) =>
          String.fromCodePoint(parseInt(hex, 16)),
        )
        .replace(/\\/g, '/');
      for (let round = 0; round < 3; round++) {
        try {
          const decoded = decodeURIComponent(value);
          if (decoded === value) break;
          value = decoded;
        } catch {
          break;
        }
      }
      value = value.split(/[?#;]/)[0]!;
      // a scheme without slashes still names the file (file:Secret.md)
      value = value.replace(/^[a-zA-Z][a-zA-Z0-9+-]*:/, '');
      value = value.replace(/[/.]+$/, '');
      value = value.slice(value.lastIndexOf('/') + 1);
      value = value.replace(/\.(md|markdown|canvas)(?::.*)?$/i, '');
      return value.trim().normalize('NFKC').toLowerCase();
    };
    const isHidden = (target: string) => hidden.has(normalize(target));
    // label text content: [**Secret**], [<b>Sec</b>ret],
    // [a [b [Secret] c] d] and invisible splits all read as the
    // hidden name to a renderer. 1352 F1: comments and quoted->
    // tags split the spelling without splitting the rendered text
    // ([Sec<!-- > -->ret], [Sec<span title=">">ret</span>]), and
    // the invisible set is a character class (format chars,
    // combining grapheme joiner, variation selectors), not a list
    // of the five codepoints last round happened to name
    const makeLabelText =
      (decode: (text: string) => string) =>
      (text: string): string =>
        decode(text)
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<\/?[a-zA-Z][^>"']*(?:"[^"]*"|'[^']*')[^>]*>/g, '')
        .replace(/<[^>]*>/g, '')
        .replace(/[*_`~[\]]/g, '')
        .replace(/[\p{Cf}\u034f\ufe00-\ufe0f\u{E0100}-\u{E01EF}]/gu, '')
          .trim()
          .normalize('NFKC')
          .toLowerCase();
    // markdown labels decode as CommonMark; an HTML anchor's label
    // is HTML text, where Sec&#114et renders as Secret (1503)
    const labelText = makeLabelText(unescape);
    const htmlLabelText = makeLabelText(decodeHTML);
    const label = (text: string) => {
      const plain = labelText(text);
      return [...hidden].some((name) => plain === name || plain.includes(name)) ? 'withheld' : text;
    };
    let out = markdown;
    // wiki links, pathed or padded, alias and anchor included; in a
    // table the app itself writes the alias pipe escaped
    // ([[Secret\|alias]]), and the block form is [[Secret^abc]]
    out = out.replace(/(!?)\[\[([^\]]*)\]\]/g, (whole, bang: string, inner: string) =>
      isHidden(inner.split(/\\?\||#|\^/)[0]!) ? `${bang}[[withheld]]` : whole,
    );
    // reference definitions: [r1]: target "title" — CommonMark also
    // allows the destination on the following line, indented or not
    out = out.replace(
      /^([ ]{0,3})\[([^\]]+)\]:[ \t]*(?:\n[ \t]*)?(<[^>\s]+>|\S+)([^\n]*)$/gm,
      (whole, indent: string, ref: string, dest: string) =>
        isHidden(dest) ? `${indent}[${label(ref)}]: withheld` : whole,
    );
    // inline links/images, reference usages and shortcuts, found by
    // scanning with bracket/paren balancing (escapes and code spans
    // skipped) instead of a one-level regex
    out = scrubBracketLinks(out, isHidden, label, labelText, hidden);
    // autolinks pointing at a hidden page file; the decoded target
    // decides, so an entity dot cannot dodge a literal-dot test
    out = out.replace(/<([^<>\s]+)>/g, (whole, dest: string) =>
      isHidden(dest) ? '<withheld>' : whole,
    );
    // every URL-bearing HTML attribute (href/src/srcset/poster/
    // action/formaction/cite/background/data/ping/manifest/longdesc/
    // icon/codebase/dynsrc/lowsrc/profile/xlink:href), srcset
    // candidates judged one by one, style url(...) included
    const URL_ATTRS =
      /^(?:href|src|srcset|poster|action|formaction|cite|background|data|ping|manifest|longdesc|icon|codebase|dynsrc|lowsrc|profile|xlink:href)$/i;
    out = out.replace(/<([a-zA-Z][^<>]*?)>/g, (whole, inner: string) => {
      let changed = false;
      const rewritten = inner.replace(
        /([a-zA-Z][\w:-]*)(\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/g,
        (attrWhole: string, attr: string, eq: string, raw: string) => {
          const quoted = raw.startsWith('"') || raw.startsWith("'");
          const value = quoted ? raw.slice(1, -1) : raw;
          const candidates =
            attr.toLowerCase() === 'srcset'
              ? value.split(',').map((part) => part.trim().split(/\s+/)[0]!)
              : attr.toLowerCase() === 'style'
                ? [...value.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)].map((m) => m[1]!)
                : URL_ATTRS.test(attr)
                  ? value.split(/\s+/)
                  : [];
          if (!candidates.some((candidate) => candidate && isHidden(candidate))) return attrWhole;
          changed = true;
          return `${attr}${eq}"withheld"`;
        },
      );
      return changed ? `<${rewritten}>` : whole;
    });
    // 1332 increment F1, fifth round on the same lesion: the
    // rewrite passes above judge spelling; the renderer judges
    // semantics. Audit the scrubbed output with the parser itself —
    // markdown-it's token stream (link/image dests, reference
    // definitions wherever they sit, HTML constructs) — and if any
    // hidden dest survived a construct the scanner desynced on
    // (brackets inside HTML attributes/comments, quoted > in a tag,
    // meta refresh, style @import, param), withhold the whole body
    // rather than leak. Plain prose mentions are not dests and stay.
    if (
      this.parserAuditLeaks(
        out,
        isHidden,
        (renderedText) => {
          const plain = labelText(renderedText);
          return [...hidden].some((name) => plain === name || plain.includes(name));
        },
        (renderedText) => {
          const plain = htmlLabelText(renderedText);
          return [...hidden].some((name) => plain === name || plain.includes(name));
        },
      )
    )
      throw new AuditWithheldError('audit withheld');
    return out;
  }

  /**
   * Parser-layer audit (1352 F1): does any rendered dest — or a
   * rendered label whose dest was scrubbed to withheld — still name
   * a hidden page? HTML is tokenized the way a browser reads it
   * (quote-aware, `/` is an attribute separator, the FIRST of a
   * duplicated attribute wins) and every attribute value is judged
   * unless the attribute is text-only by HTML semantics (title/alt/
   * aria-label/label/placeholder/name/id/class/for/value — the
   * own-wording surface). A URL-bearing attribute nobody listed
   * (applet code/archive, SVG animate values / set to, srcdoc)
   * therefore fails closed instead of leaking by omission. CSS is
   * judged by every string/url()/bare token it carries, so
   * image-set and @import in comment/escape dress are the same
   * construct as url(). Attribute values that decode to markup
   * (srcdoc) are audited recursively as the document they are.
   */
  private parserAuditLeaks(
    markdown: string,
    isHidden: (target: string) => boolean,
    hiddenLabel: (renderedText: string) => boolean,
    htmlHiddenLabel: (renderedText: string) => boolean,
  ): boolean {
    const md = new MarkdownIt({ html: true });
    // patrol 1503 F1: HTML attribute entity semantics, single pass
    // (see scrubHiddenLinks decodeAttr)
    const decodeAttr = (value: string): string =>
      md.utils.unescapeMd(decodeHTMLAttribute(value));
    const env: { references?: Record<string, { href: string; title: string }> } = {};
    const tokens = md.parse(markdown, env);
    for (const ref of Object.values(env.references ?? {}))
      if (isHidden(ref.href)) return true;
    const TEXT_ATTRS = new Set([
      'title', 'alt', 'aria-label', 'aria-description', 'label',
      'placeholder', 'name', 'id', 'class', 'for', 'value', 'abbr',
      'summary', 'headers', 'aria-valuetext',
    ]);
    // patrol 1422 F1: decode before tokenizing, the order a
    // browser uses — a CSS escape's whitespace terminator is part
    // of the escape (Sec\72 et.md is Secret.md), so splitting on
    // whitespace first judged two harmless halves
    const cssUnescape = (css: string): string =>
      css
        // patrol 1503: CSS input preprocessing folds FF/CR/CRLF to
        // LF first, so a string continuation \<FF> deletes like
        // \<LF> instead of leaving FF as a token separator
        .replace(/\r\n?|\f/g, '\n')
        .replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[\s])?/g, (_whole, hex: string) => {
          const code = parseInt(hex, 16);
          return code === 0 || code > 0x10ffff ? '\uFFFD' : String.fromCodePoint(code);
        })
        .replace(/\\\r?\n/g, '')
        .replace(/\\(.)/g, '$1');
    const cssLeaks = (css: string): boolean => {
      const raw = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
      const candidates: string[] = [];
      for (const text of [raw, cssUnescape(raw)]) {
        candidates.push(
          ...[...text.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? ''),
          ...[...text.matchAll(/url\(\s*([^'")\s]+)\s*\)/gi)].map((m) => m[1]!),
          ...text.split(/[\s{}():;,]+/),
        );
      }
      return candidates.some((c) => c && isHidden(c));
    };
    const attrLeaks = (tag: string, attr: string, rawValue: string, attrs: Map<string, string>): boolean => {
      if (TEXT_ATTRS.has(attr) && !(tag === 'param' && attr === 'value')) return false;
      // patrol 1422 F1: the browser entity-decodes the attribute
      // value before CSS/meta parsing (&quot; is a quote by then,
      // refres&#104; is refresh) — judge the decoded value, with
      // HTML attribute semantics (1503: refres&#104 too)
      const value = decodeAttr(rawValue);
      if (attr === 'style') return cssLeaks(value);
      // a value that decodes to markup is a nested document (srcdoc)
      if (value.includes('<') && htmlLeaks(value, [])) return true;
      if (
        tag === 'meta' &&
        attr === 'content' &&
        decodeAttr(attrs.get('http-equiv') ?? '').trim().toLowerCase() === 'refresh'
      ) {
        // HTML spec: after the delay and its ; or , separator the
        // rest is the target, with or without a url= prefix
        const target = value
          .trim()
          .replace(/^[\d.]+\s*[;,]?\s*/, '')
          .replace(/^url\s*=\s*/i, '')
          .trim()
          .replace(/^['"]|['"]$/g, '');
        if (target && isHidden(target)) return true;
      }
      const candidates =
        attr === 'srcset'
          ? value.split(',').map((part) => part.trim().split(/\s+/)[0]!)
          : [value, ...value.split(/[\s;,]+/)];
      return candidates.some((c) => c && isHidden(c));
    };
    // patrol 1503: an HTML anchor whose dest was scrubbed to
    // withheld still leaks through its label text, the markdown
    // link口径 — track open anchors across tokens (markdown-it
    // splits <a>, label, </a>) and judge the label at the close
    // (or at end of input for an unclosed anchor). An open dest
    // with the same label is own wording and stays.
    type Anchor = { href: string; text: string };
    const anchors: Anchor[] = [];
    const anchorLeaks = (stack: Anchor[]): boolean =>
      stack.some((anchor) => anchor.href === 'withheld' && htmlHiddenLabel(anchor.text));
    const htmlLeaks = (html: string, stack: Anchor[] = anchors): boolean => {
      let i = 0;
      while (i < html.length) {
        const open = html.indexOf('<', i);
        if (open === -1) {
          if (stack.length) stack[stack.length - 1]!.text += html.slice(i);
          // a nested document (srcdoc) ends here; the top-level
          // stack is judged after the token walk
          return stack === anchors ? false : anchorLeaks(stack);
        }
        if (stack.length && open > i) stack[stack.length - 1]!.text += html.slice(i, open);
        if (html.startsWith('<!--', open)) {
          const close = html.indexOf('-->', open + 4);
          i = close === -1 ? html.length : close + 3;
          continue;
        }
        const nameMatch = /^<\/?([a-zA-Z][\w:-]*)/.exec(html.slice(open));
        if (!nameMatch) {
          i = open + 1;
          continue;
        }
        const tag = nameMatch[1]!.toLowerCase();
        let j = open + nameMatch[0].length;
        const attrs = new Map<string, string>();
        while (j < html.length && html[j] !== '>') {
          // whitespace and / both separate attributes in a browser
          // (<a /href="…"> is an href), a trailing / closes the tag
          const sep = /^[\s/]+/.exec(html.slice(j));
          if (sep) {
            j += sep[0].length;
            continue;
          }
          const attrMatch = /^([^\s/>=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/.exec(html.slice(j));
          if (!attrMatch) {
            j++;
            continue;
          }
          const raw = attrMatch[2] ?? '';
          const quoted = raw.startsWith('"') || raw.startsWith("'");
          const name = attrMatch[1]!.toLowerCase();
          // duplicated attributes: the first one is the one a
          // browser uses, later ones are dropped, not overriding
          if (!attrs.has(name)) attrs.set(name, quoted ? raw.slice(1, -1) : raw);
          j += attrMatch[0].length;
        }
        for (const [attr, value] of attrs)
          if (attrLeaks(tag, attr, value, attrs)) return true;
        if (tag === 'a') {
          if (html.startsWith('</', open)) {
            const anchor = stack.pop();
            if (anchor && anchor.href === 'withheld' && htmlHiddenLabel(anchor.text))
              return true;
          } else {
            stack.push({
              href: decodeAttr(attrs.get('href') ?? '').trim(),
              text: '',
            });
          }
        }
        i = j + 1;
        if (tag === 'style' && !html.startsWith('</', open)) {
          const close = html.toLowerCase().indexOf('</style', i);
          const css = close === -1 ? html.slice(i) : html.slice(i, close);
          if (cssLeaks(css)) return true;
          i = close === -1 ? html.length : close;
        }
      }
      return stack === anchors ? false : anchorLeaks(stack);
    };
    type Token = (typeof tokens)[number];
    // rendered label text of the link/image being walked: a label
    // that reads as the hidden name while its dest was scrubbed to
    // withheld is the target's title leaking through the label
    // (a label pointing at an open page is own wording and stays)
    const walk = (list: Token[], labelStack: string[][]): boolean => {
      for (const token of list) {
        if (
          (token.type === 'text' || token.type === 'code_inline') &&
          labelStack.length
        )
          labelStack[labelStack.length - 1]![1] += token.content;
        if (
          anchors.length &&
          (token.type === 'code_inline' ||
            (token.type === 'text' && !token.content.includes('<')))
        )
          anchors[anchors.length - 1]!.text += token.content;
        if (token.type === 'link_open') {
          const href = String(token.attrGet('href') ?? '');
          if (isHidden(href)) return true;
          labelStack.push([href, '']);
        } else if (token.type === 'link_close') {
          const [href, text] = labelStack.pop() ?? ['', ''];
          if (href === 'withheld' && hiddenLabel(text!)) return true;
        } else if (token.type === 'image') {
          const src = String(token.attrGet('src') ?? '');
          if (isHidden(src)) return true;
          const alt = (token.children ?? []).map((child) => child.content).join('');
          if (src === 'withheld' && hiddenLabel(alt)) return true;
          if (labelStack.length) labelStack[labelStack.length - 1]![1] += alt;
          if (anchors.length) anchors[anchors.length - 1]!.text += alt;
        } else if (
          (token.type === 'html_inline' ||
            token.type === 'html_block' ||
            // markdown-it does not recognize every browser tag
            // (<a /href="…"> tokenizes as text); the markdown
            // source still leaves, and a browser reading it as
            // HTML follows the href — audit tag-shaped text too
            // (code spans/fences are their own token types)
            (token.type === 'text' && token.content.includes('<'))) &&
          htmlLeaks(token.content)
        )
          return true;
        if (token.children && token.type !== 'image' && walk(token.children, labelStack))
          return true;
      }
      return false;
    };
    return walk(tokens, []) || anchorLeaks(anchors);
  }

  /**
   * Patrol 1152 B1: search snippets are doc text with the link
   * brackets already stripped, so a hidden title survives there as
   * plain words. Snippets scrub the plain names too (readPage prose
   * mentions stay the visible page's own wording).
   */
  public scrubHiddenTitles(text: string): string {
    let out = this.scrubHiddenLinks(text);
    for (const page of livePages(this.state.pages)) {
      if (this.isVisible(page)) continue;
      const names = [
        displayTitle(page),
        ...(Array.isArray(page.extra?.aliases) ? page.extra.aliases.map(String) : []),
      ].filter((name) => name.trim().length > 0);
      for (const name of names) {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out = out.replace(new RegExp(escaped, 'gi'), 'withheld');
      }
    }
    return out;
  }

  private assertLevel(page: PageMeta): PageMeta {
    // patrol 1152 B1: the whole ancestor chain, not just the page —
    // creating/editing under a visible child of a hidden parent
    // returned the hidden title in the resulting path
    const levels: DataLevel[] = [];
    const seen = new Set<string>();
    let current: PageMeta | undefined = page;
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      levels.push(this.levelOf(current));
      if (!current.parentId) break;
      current = this.state.pages[current.parentId];
      if (!current) levels.push('L3');
    }
    const level = highestMcpLevel(levels);
    if (!this.levelAllowed(level) || !this.isVisible(page)) throw new Error(mcpWithheldText(level));
    return page;
  }

  // ---- disclosure accounting (S1) ----

  private disclosure: DisclosureLog | null = null;

  private disclosureLog(): DisclosureLog {
    if (!this.disclosure) {
      const file = (name: string) => path.join(this.vaultPath, MORROW_DIR, name);
      const read = async (name: string): Promise<string | null> => {
        // a symlinked .morrow must not redirect the log out of the vault
        const linked = await lstat(path.join(this.vaultPath, MORROW_DIR))
          .then((info) => info.isSymbolicLink())
          .catch(() => false);
        if (linked) throw new Error('The vault .morrow folder is a link; disclosure log refused.');
        return readFile(file(name), 'utf8').catch(() => null);
      };
      this.disclosure = new DisclosureLog({
        read: () => read(DISCLOSURE_FILE),
        write: (text) => this.writeAtomic(file(DISCLOSURE_FILE), text),
        readAnchor: () => read(DISCLOSURE_ANCHOR_FILE),
        writeAnchor: (text) => this.writeAtomic(file(DISCLOSURE_ANCHOR_FILE), text),
      });
    }
    return this.disclosure;
  }

  /**
   * Append one disclosure line for an MCP call. The summary is
   * level-aware (summaryForLog): above-level titles/values are
   * withheld from the log itself. Throws when the log cannot be
   * written — callers must then refuse the egress/mutation.
   */
  public async record(
    kind: string,
    level: DataLevel,
    fullSummary: string,
    withheldSummary: string,
  ): Promise<void> {
    const summary = summaryForLog(level, vaultIsSynthetic(this.state), fullSummary, withheldSummary);
    await this.disclosureLog().append('ai', kind, summary);
  }

  public getState(): WorkspaceState {
    return this.state;
  }

  public getLayout(): ReadonlyMap<PageId, Placement> {
    return this.layout;
  }

  public async reload(options: { deferRegistry?: boolean } = {}): Promise<void> {
    const scan = await this.scanDisk();
    const loaded = loadVault(scan, () => randomUUID().slice(0, 8));
    this.state = {
      pages: Object.fromEntries(loaded.pages.map((p) => [p.id, p])),
      docs: loaded.docs,
    };
    this.folderOnly = loaded.folderOnly;
    this.unreadable = new Set(loaded.unreadable);
    this.sources = loaded.sources;
    this.texts = loaded.texts;
    this.reserved = loaded.reserved;
    this.oldRegistry = readRegistry(scan.registry);
    this.scanTruncated = scan.truncated === true;
    this.layout = placePages(this.state, loaded.layout, this.folderOnly, this.reserved);

    await this.loadHistory();
    if (loaded.registryChanged) {
      if (options.deferRegistry) this.pendingRegistry = true;
      else await this.saveRegistry();
    }
  }

  // patrol 1152 P1: page history from .morrow/history, bounded and
  // shape-checked; anything unreadable or over budget marks the
  // carrier unavailable (fail closed) rather than scanning a subset
  private async loadHistory(): Promise<void> {
    this.history = [];
    this.historyUnavailable = false;
    const dir = path.join(this.vaultPath, MORROW_DIR, 'history');
    // patrol 1412 B2: only ENOENT means "no history yet" — any
    // other failure (history path is a file, permissions) is
    // unreadable history and fails closed, never an empty set
    const missing = (error: unknown) =>
      (error as NodeJS.ErrnoException)?.code === 'ENOENT';
    // patrol 1452 P1: the history subdir itself too — a symlink to
    // an empty directory scanned as "no history" while .morrow as a
    // symlink was refused; same口径 for both components
    for (const component of [path.join(this.vaultPath, MORROW_DIR), dir]) {
      const linked = await lstat(component)
        .then((info) => info.isSymbolicLink())
        .catch((error: unknown) => (missing(error) ? false : true));
      if (linked) {
        this.historyUnavailable = true;
        return;
      }
    }
    const entries = await readdir(dir).catch((error: unknown) => {
      if (missing(error)) return null;
      this.historyUnavailable = true;
      return null;
    });
    if (entries === null) return; // no history yet, or unavailable above
    // patrol 1452 P2: gone.JSON is a history file too
    const files = entries.filter((name) => name.toLowerCase().endsWith('.json'));
    if (files.length > 5_000) {
      this.historyUnavailable = true;
      return;
    }
    let bytes = 0;
    for (const name of files) {
      const pageId = name.slice(0, -'.json'.length);
      const info = await stat(path.join(dir, name)).catch(() => null);
      if (!info || !info.isFile() || info.size > 4 * 1024 * 1024) {
        this.historyUnavailable = true;
        return;
      }
      bytes += info.size;
      if (bytes > 16 * 1024 * 1024) {
        this.historyUnavailable = true;
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(path.join(dir, name), 'utf8'));
      } catch {
        this.historyUnavailable = true;
        return;
      }
      const items =
        raw && typeof raw === 'object' && Array.isArray((raw as { snapshots?: unknown }).snapshots)
          ? (raw as { snapshots: unknown[] }).snapshots
          : null;
      if (items === null) {
        this.historyUnavailable = true;
        return;
      }
      for (const item of items) {
        if (!item || typeof item !== 'object') {
          this.historyUnavailable = true;
          return;
        }
        const snap = item as Partial<Snapshot>;
        if (!snap.doc || typeof snap.doc !== 'object') {
          this.historyUnavailable = true;
          return;
        }
        this.history.push({
          id: typeof snap.id === 'string' ? snap.id : pageId,
          pageId,
          title: typeof snap.title === 'string' ? snap.title : '',
          doc: snap.doc,
          createdAt: typeof snap.createdAt === 'number' ? snap.createdAt : 0,
          ...(snap.properties && typeof snap.properties === 'object'
            ? { properties: snap.properties }
            : {}),
          ...(snap.extra && typeof snap.extra === 'object' ? { extra: snap.extra } : {}),
          ...(Array.isArray(snap.tags) &&
          snap.tags.every((tag) => typeof tag === 'string' && tag.length <= 128)
            ? { tags: boundedSnapshotTags(snap.tags) }
            : {}),
        });
      }
    }
  }

  private async scanDisk(): Promise<VaultScan> {
    const files: ScannedFile[] = [];
    const folders: ScannedFolder[] = [];
    const others: string[] = [];
    const symlinks: string[] = [];
    let truncated = false;
    let count = 0;

    const toRelative = (absolute: string) =>
      path.relative(this.vaultPath, absolute).split(path.sep).join('/');

    // wave24: the one hidden-path rule, stranded .morrow-move-*
    // folders included, same as the desktop scanner and load
    const isHidden = isHiddenPath;

    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > MAX_DEPTH || count > MAX_FILES) {
        truncated = true;
        return;
      }
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (++count > MAX_FILES) {
          truncated = true;
          return;
        }
        const absolute = path.join(dir, entry.name);
        const rel = toRelative(absolute);
        if (entry.isSymbolicLink()) {
          if (isPageFile(rel) && !isHidden(rel)) symlinks.push(rel);
          continue;
        }
        if (entry.name.startsWith(TEMP_PREFIX) || isHidden(rel)) {
          continue;
        }

        if (entry.isDirectory()) {
          const info = await stat(absolute).catch(() => null);
          const children = await readdir(absolute).catch(() => ['?']);
          folders.push({
            path: rel,
            mtime: info?.mtimeMs ?? 0,
            empty: children.length === 0,
          });
          await walk(absolute, depth + 1);
        } else if (entry.isFile()) {
          if (isPageFile(rel)) {
            const info = await stat(absolute).catch(() => null);
            if (!info || info.size > MAX_TEXT_BYTES) {
              others.push(rel);
              continue;
            }
            const bytes = await readFile(absolute).catch(() => null);
            if (bytes === null) continue;
            // wave23: lossy utf8 decoding then overwriting destroyed
            // non-UTF-8 bytes; mark the page unreadable instead
            let text: string;
            let invalidUtf8 = false;
            try {
              text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            } catch {
              text = bytes.toString('utf8');
              invalidUtf8 = true;
            }
            files.push({
              path: rel,
              text,
              ...(invalidUtf8 ? { invalidUtf8 } : {}),
              mtime: info.mtimeMs,
              birthtime: info.birthtimeMs || info.ctimeMs,
            });
          } else {
            others.push(rel);
          }
        }
      }
    };

    await walk(this.vaultPath, 0);

    const morrowLinked = await lstat(path.join(this.vaultPath, MORROW_DIR))
      .then((info) => info.isSymbolicLink())
      .catch(() => false);
    const readJson = async (rel: string): Promise<unknown> => {
      if (morrowLinked) return null;
      try {
        const text = await readFile(path.join(this.vaultPath, rel), 'utf8');
        return JSON.parse(text);
      } catch {
        return null;
      }
    };

    return {
      files,
      folders,
      others,
      registry: await readJson(`${MORROW_DIR}/workspace.json`),
      recent: await readJson(`${MORROW_DIR}/recent.json`),
      truncated,
      symlinks,
    };
  }

  public resolvePage(identifier: string): PageMeta | null {
    const trimmed = identifier.trim();
    if (!trimmed) return null;
    // wave21: a trashed page is not addressable by id either, same as
    // the assistant's findPage; it cannot be read back or edited in
    // .trash behind the app's back
    const byId = this.state.pages[trimmed];
    if (byId && !isEffectivelyTrashed(this.state.pages, byId.id)) {
      return byId;
    }
    const lower = trimmed.toLowerCase();
    for (const page of livePages(this.state.pages)) {
      if (page.id.toLowerCase() === lower || displayTitle(page).toLowerCase() === lower) {
        return page;
      }
    }
    return null;
  }

  // same口径 as the assistant tools' guarded(): a locked or unreadable
  // page is private and protected, never reported as empty or rewritten
  private guarded(page: PageMeta): PageMeta {
    if (page.encrypted || this.unreadable.has(page.id)) {
      // patrol 1152 P2-2: no title in the error — an id caller must
      // not learn a locked page's name from the refusal
      throw new Error(
        'That page is locked. Its content could not be read, ' +
          'so it is protected from changes and cannot be read or changed over MCP.',
      );
    }
    return page;
  }

  // same口径 as the assistant tools' writable(): markdown edits only
  // ever land on text pages, never inside a .canvas file or a database
  private writable(page: PageMeta): PageMeta {
    this.guarded(page);
    if (page.kind === 'canvas') {
      throw new Error(
        'That page is a canvas and cannot be changed over MCP; ' +
          'edit a text page it references by that page’s name.',
      );
    }
    if (page.kind === 'database') {
      throw new Error('That page is a database, only its row pages can be changed over MCP.');
    }
    // S1: an external caller that may not read a page may not
    // replace, append to or trash it sight unseen either
    return this.assertLevel(page);
  }

  public listPages(parentId?: string | null): PageMeta[] {
    // wave58: an unknown or trashed parent is not the root — falling
    // back listed the whole top level to a caller naming a page that
    // is not addressable, where every other tool refuses
    // S1: only pages whose material may leave are listed — titles
    // and tags of above-level, locked or unreadable pages included
    if (!parentId) return childrenOf(this.state.pages, null).filter((p) => this.isVisible(p));
    const parent = this.resolvePage(parentId);
    if (!parent) throw new Error(`Parent page "${parentId}" not found in vault.`);
    this.guarded(parent);
    this.assertLevel(parent);
    return childrenOf(this.state.pages, parent.id).filter((p) => this.isVisible(p));
  }

  public readPage(identifier: string): { page: PageMeta; markdown: string; path: string } {
    const read = this.readPageRaw(identifier);
    try {
      return { ...read, markdown: this.scrubHiddenLinks(read.markdown) };
    } catch (error) {
      // patrol 1641: audit-withheld answers exactly as a missing
      // page does, echoing only the caller's own identifier
      if (error instanceof AuditWithheldError)
        // eslint-disable-next-line preserve-caught-error -- the cause is the withheld marker itself; attaching it would re-open the existence oracle
        throw new Error(`Page "${identifier}" not found in vault.`);
      throw error;
    }
  }

  // unscrubbed body for internal read-modify-write (append): writing
  // the scrubbed view back would replace [[Hidden]] with
  // [[withheld]] in the file itself
  private readPageRaw(identifier: string): { page: PageMeta; markdown: string; path: string } {
    const page = this.resolvePage(identifier);
    if (!page) {
      throw new Error(`Page "${identifier}" not found in vault.`);
    }
    this.guarded(page);
    this.assertLevel(page);

    const doc = this.state.docs[page.id] ?? emptyDoc();
    const source = this.sources.get(page.id);
    const placement = this.layout.get(page.id);
    const filePath = placement?.file ?? '';

    const rawMarkdown =
      source && source.body !== null
        ? source.body
        : docToMarkdown(doc, {
            linkTarget: (id) => linkTargets(this.layout).get(id) ?? null,
            titleOf: (id) => (this.state.pages[id] ? displayTitle(this.state.pages[id]!) : null),
          });
    // S1 carrier scan, same口径 as the assistant's checked(): an
    // allowed page quoting above-level material verbatim (or encoded)
    // is withheld whole, title and properties included
    const carried = highestMcpLevel([
      this.levelOf(page),
      this.carrierLevel(
        `${displayTitle(page)}\n${rawMarkdown}\n${JSON.stringify(page.properties)}\n${JSON.stringify(page.extra)}`,
      ),
    ]);
    if (!this.levelAllowed(carried)) throw new Error(mcpWithheldText(carried));

    return { page, markdown: rawMarkdown, path: filePath };
  }

  public searchPages(query: string, limit = 20): SearchResult[] {
    // wave48: same口径 as the assistant's search_pages (wave22) —
    // a locked or unreadable page read_page refuses must not answer
    // an external caller with its title, tags or snippets.
    // S1: the same exclusion, before the limit, for every page above
    // the allowed level; a visible page whose title/snippets carry
    // above-level wording verbatim is dropped too.
    return searchWorkspace(this.state, query, limit, 1, {
      exclude: (page) => !this.isVisible(page),
    })
      .filter((result) =>
        this.levelAllowed(
          this.carrierLevel(
            `${displayTitle(result.page)} ${result.snippets.map((s) => `${s.before}${s.match}${s.after}`).join(' ')}`,
          ),
        ),
      )
      .flatMap((result) => {
        const scrub = (s: { before: string; match: string; after: string }) => ({
          ...s,
          before: this.scrubHiddenTitles(s.before),
          match: this.scrubHiddenTitles(s.match),
          after: this.scrubHiddenTitles(s.after),
        });
        try {
          return [
            {
              ...result,
              snippet: result.snippet ? scrub(result.snippet) : result.snippet,
              snippets: result.snippets.map(scrub),
              firstMatch: result.firstMatch
                ? this.scrubHiddenTitles(result.firstMatch)
                : result.firstMatch,
            },
          ];
        } catch (error) {
          // patrol 1641: an audit-withheld snippet drops the result
          // whole, same as a page that never matched
          if (error instanceof AuditWithheldError) return [];
          throw error;
        }
      });
  }

  public listTags(): TagSummary[] {
    // S1: tags aggregate only over visible pages — a tag used only
    // on above-level pages, and their page ids, stay inside
    const hidden = new Set(
      Object.values(this.state.pages)
        .filter((page) => !this.isVisible(page))
        .map((page) => page.id),
    );
    return collectTags(this.state, hidden);
  }

  public getGraph(options?: Partial<GraphOptions>): { nodes: GraphNode[]; links: GraphLink[] } {
    // S1: the graph is titles + link structure; above-level, locked
    // and unreadable pages are not nodes, links to them do not
    // exist, degrees count only visible links, and a group naming a
    // hidden ancestor collapses to the node itself
    const graph = buildGraph(this.state, { ...DEFAULT_GRAPH_OPTIONS, ...options }, this.unreadable);
    const visible = new Set(this.visiblePages().map((page) => page.id));
    const keptPages = new Set(
      graph.nodes
        .filter((node) => node.kind === 'page' && node.pageId && visible.has(node.pageId))
        .map((n) => n.id),
    );
    const links = graph.links.filter(
      (link) =>
        (keptPages.has(link.source) || link.source.startsWith('#')) &&
        (keptPages.has(link.target) || link.target.startsWith('#')) &&
        (keptPages.has(link.source) || keptPages.has(link.target)),
    );
    const linkedTags = new Set(
      links.flatMap((link) => [link.source, link.target]).filter((id) => id.startsWith('#')),
    );
    const nodes = graph.nodes
      .filter((node) => keptPages.has(node.id) || linkedTags.has(node.id))
      .map((node) => ({
        ...node,
        degree: links.filter((link) => link.source === node.id || link.target === node.id).length,
        group: keptPages.has(node.group) ? node.group : node.id,
      }));
    return { nodes, links };
  }

  public async createPage(params: {
    title: string;
    content?: string;
    parent?: string | null;
    tags?: string[];
  }): Promise<{ page: PageMeta; path: string }> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    const title = params.title.trim();
    if (!title) throw new Error('Page title cannot be empty.');

    let parentId: PageId | null = null;
    if (params.parent) {
      const parentPage = this.resolvePage(params.parent);
      if (!parentPage) {
        throw new Error(`Parent page "${params.parent}" not found.`);
      }
      this.guarded(parentPage);
      this.assertLevel(parentPage);
      parentId = parentPage.id;
    }

    const id = randomUUID().slice(0, 8);
    const now = Date.now();
    const content = params.content ? bodyOf(params.content) : undefined;
    const doc = content ? markdownToDoc(content) : emptyDoc();

    const command: Command = {
      type: 'page.create',
      id,
      parentId,
      title,
      now,
      doc,
      tags: params.tags ?? [],
    };

    const applied = applyCommand(this.state, command);
    if (!applied.ok) {
      throw new Error(`Failed to create page: ${applied.error}`);
    }

    // wave20: a refused write (oversized page) must not leave the
    // in-memory vault claiming a page the disk does not have
    const checkpoint = this.checkpoint();
    this.state = applied.value.state;
    this.layout = placePages(this.state, this.layout, this.folderOnly, this.reserved);

    const page = this.state.pages[id]!;
    const placement = this.layout.get(id);
    if (!placement?.file) {
      this.restore(checkpoint);
      throw new Error(`Failed to calculate file placement for new page ${id}.`);
    }

    try {
      await this.writePageFile(id, content ?? '');
    } catch (error) {
      this.restore(checkpoint);
      throw error;
    }
    await this.saveRegistry();

    return { page, path: placement.file };
  }

  public async editPage(params: {
    page: string;
    content: string;
  }): Promise<{ page: PageMeta; path: string }> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    const page = this.resolvePage(params.page);
    if (!page) {
      throw new Error(`Page "${params.page}" not found.`);
    }
    this.writable(page);

    const now = Date.now();
    const content = bodyOf(params.content);
    const doc = markdownToDoc(content);

    const command: Command = {
      type: 'page.setDoc',
      id: page.id,
      doc,
      now,
    };

    const applied = applyCommand(this.state, command);
    if (!applied.ok) {
      throw new Error(`Failed to update page: ${applied.error}`);
    }

    const checkpoint = this.checkpoint();
    this.state = applied.value.state;
    const placement = this.layout.get(page.id);
    if (!placement?.file) {
      this.restore(checkpoint);
      throw new Error(`Page ${page.id} has no file placement.`);
    }

    // Invalidate cached source body to ensure fresh render
    const source = this.sources.get(page.id);
    if (source) {
      this.sources.set(page.id, { ...source, body: null });
    }

    try {
      await this.writePageFile(page.id, content);
    } catch (error) {
      this.restore(checkpoint);
      throw error;
    }
    return { page: this.state.pages[page.id]!, path: placement.file };
  }

  public async appendToPage(params: {
    page: string;
    content: string;
  }): Promise<{ page: PageMeta; path: string }> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    // writable first: a canvas/database/locked refusal must not be
    // masked by the read gate, and nothing is read for a page that
    // cannot be changed anyway
    const target = this.resolvePage(params.page);
    if (!target) throw new Error(`Page "${params.page}" not found.`);
    this.writable(target);
    const existing = this.readPageRaw(params.page);
    const newContent = existing.markdown.trim()
      ? `${existing.markdown.trimEnd()}\n\n${params.content.trimStart()}`
      : params.content;

    return this.editPage({ page: params.page, content: newContent });
  }

  public async trashPage(identifier: string): Promise<PageMeta> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    const page = this.resolvePage(identifier);
    if (!page) {
      throw new Error(`Page "${identifier}" not found.`);
    }
    this.guarded(page);
    // S1: trashing is a change sight unseen for above-level pages.
    // A visible parent still carries locked/above-level children
    // intact into the trash, as in the app (wave21) — reversible,
    // nothing read, and the disclosure line records the act.
    this.assertLevel(page);

    const now = Date.now();
    const command: Command = {
      type: 'page.trash',
      id: page.id,
      now,
    };

    const applied = applyCommand(this.state, command);
    if (!applied.ok) {
      throw new Error(`Failed to trash page: ${applied.error}`);
    }

    // wave21: the whole subtree travels into .trash, as the tool
    // promises; moving only the target file left subpage files behind
    // to resurrect as ghost folders on reload. A failed move rolls the
    // files and the in-memory state back instead of drifting apart.
    const checkpoint = this.checkpoint();
    const previousLayout = this.layout;
    this.state = applied.value.state;
    this.layout = placePages(this.state, this.layout, this.folderOnly, this.reserved);

    const subtree = [page, ...descendantsOf(this.state.pages, page.id)];
    const moves: Array<{ from: string; to: string }> = [];
    for (const member of subtree) {
      const from = previousLayout.get(member.id)?.file;
      const to = this.layout.get(member.id)?.file;
      if (from && to && from !== to) moves.push({ from, to });
    }
    const done: Array<{ from: string; to: string }> = [];
    try {
      for (const move of moves) {
        const toPath = path.join(this.vaultPath, move.to);
        await this.assertNoSymlinkAncestors(toPath);
        await mkdir(path.dirname(toPath), { recursive: true });
        // never overwrite a file already sitting in the trash
        const occupied = await lstat(toPath).then(
          () => true,
          () => false,
        );
        if (occupied) throw new Error(`"${move.to}" already exists in the trash.`);
        await rename(path.join(this.vaultPath, move.from), toPath);
        done.push(move);
      }
      // wave23: registry first, prune after — pruning first removed the
      // very folders a rollback needed to move files back into
      await this.saveRegistry();
      // the emptied source folders must go too, or reload resurrects
      // them as ghost folder pages; non-empty folders stay untouched
      for (const move of moves) {
        let dir = dirname(move.from);
        while (dir) {
          const pruned = await rmdir(path.join(this.vaultPath, dir)).then(
            () => true,
            () => false,
          );
          if (!pruned) break;
          dir = dirname(dir);
        }
      }
    } catch (error) {
      const failures: unknown[] = [error];
      for (const move of done.reverse()) {
        try {
          await mkdir(path.dirname(path.join(this.vaultPath, move.from)), { recursive: true });
          await rename(path.join(this.vaultPath, move.to), path.join(this.vaultPath, move.from));
        } catch (rollbackError) {
          failures.push(rollbackError);
        }
      }
      this.restore(checkpoint);
      if (failures.length > 1)
        throw new AggregateError(failures, 'Trashing failed and rolling back did not fully succeed.', {
          cause: error,
        });
      throw error;
    }
    return this.state.pages[page.id]!;
  }

  public async todaysNote(): Promise<{ page: PageMeta; markdown: string; path: string }> {
    // wave59: the manager is long-lived while the app keeps writing
    // the same vault — reload before mutating, or a page encrypted,
    // edited, created or deleted after open is overwritten,
    // resurrected or clobbered from stale state (wave21 guard and
    // the desktop expect/history口径). Own writes are on disk, so
    // ids stay stable through the registry.
    await this.reload();
    const today = new Date();
    const key = dateKey(today);
    const existing = findDailyNote(this.state, key);
    if (existing) {
      return this.readPage(existing.id);
    }

    let journal = findJournal(this.state);
    const now = Date.now();

    // S1: creating today's note inside an above-level journal is a
    // change sight unseen, same口径 as create_page's parent gate.
    // A journal/daily this call creates itself is inbound material;
    // reading an existing daily back goes through readPage's gate.
    if (journal) {
      this.guarded(journal);
      this.assertLevel(journal);
    }

    if (!journal) {
      const journalId = randomUUID().slice(0, 8);
      const createJournal: Command = {
        type: 'page.create',
        id: journalId,
        parentId: null,
        now,
        title: JOURNAL_TITLE,
        kind: 'journal',
      };
      const applied = applyCommand(this.state, createJournal);
      if (!applied.ok) {
        throw new Error(`Failed to create Journal: ${applied.error}`);
      }
      this.state = applied.value.state;
      this.layout = placePages(this.state, this.layout, this.folderOnly, this.reserved);
      journal = this.state.pages[journalId]!;
      await this.writePageFile(journalId, '');
    }

    const id = randomUUID().slice(0, 8);
    const siblings = childrenOf(this.state.pages, journal.id);
    const title = dailyTitle(today);

    const command: Command = {
      type: 'page.create',
      id,
      parentId: journal.id,
      now,
      title,
      dailyDate: key,
      index: dailyInsertIndex(siblings, key),
    };

    const applied = applyCommand(this.state, command);
    if (!applied.ok) {
      throw new Error(`Failed to create today's note: ${applied.error}`);
    }

    this.state = applied.value.state;
    this.layout = placePages(this.state, this.layout, this.folderOnly, this.reserved);

    const placement = this.layout.get(id);
    if (!placement?.file) {
      throw new Error('Failed to locate placement for daily note.');
    }

    const initialContent = `# ${title}\n\n`;
    await this.writePageFile(id, initialContent);
    await this.saveRegistry();

    return {
      page: this.state.pages[id]!,
      markdown: initialContent,
      path: placement.file,
    };
  }

  // enough of the in-memory vault to undo a mutation whose write was
  // refused, so memory never claims content the disk does not hold
  private checkpoint() {
    return {
      state: this.state,
      layout: new Map(this.layout),
      sources: new Map(this.sources),
      texts: new Map(this.texts),
      folderOnly: new Set(this.folderOnly),
      reserved: new Set(this.reserved),
      unreadable: new Set(this.unreadable),
    };
  }

  private restore(checkpoint: ReturnType<McpVaultManager['checkpoint']>): void {
    this.state = checkpoint.state;
    this.layout = checkpoint.layout;
    this.sources = checkpoint.sources;
    this.texts = checkpoint.texts;
    this.folderOnly = checkpoint.folderOnly;
    this.reserved = checkpoint.reserved;
    this.unreadable = checkpoint.unreadable;
  }

  private async writePageFile(pageId: PageId, bodyText: string): Promise<void> {
    const page = this.state.pages[pageId];
    const placement = this.layout.get(pageId);
    if (!page || !placement?.file) return;

    const parent = page.parentId ? this.state.pages[page.parentId] : undefined;
    const parentDatabase = parent?.kind === 'database' ? parent.database : null;

    const managed = managedFrontmatter(page, basename(placement.folder), parentDatabase);
    const source = this.sources.get(pageId) ?? null;
    const frontmatter = composeFrontmatter(managed, page.extra, source);

    const fullText = renderPageText(frontmatter, source, bodyText);
    // wave20: the exact rendered text, frontmatter included, must stay
    // within the size Morrow reopens; past it the loader marks the page
    // unreadable and it can no longer be edited, trashed or deleted in
    // the app. Refuse before writing so the old file survives.
    if (fullText.length > MAX_PAGE_BYTES) {
      throw new Error(
        `Page "${displayTitle(page)}" is too large to save: ` +
          `${fullText.length.toLocaleString('en-US')} characters, past the ` +
          `${MAX_PAGE_BYTES.toLocaleString('en-US')} limit Morrow can reopen. ` +
          'Nothing was written; shorten the content and try again.',
      );
    }
    const absolutePath = path.join(this.vaultPath, placement.file);

    await this.writeAtomic(absolutePath, fullText);
    this.texts.set(pageId, fullText);
  }

  // wave23: MCP writes must not follow a symlinked folder out of the
  // vault (the desktop shell checks this; MCP did not). Every existing
  // ancestor between the vault root and the target must be a real folder.
  private async assertNoSymlinkAncestors(absolutePath: string): Promise<void> {
    const relative = path.relative(this.vaultPath, absolutePath);
    const parts = relative.split(path.sep).slice(0, -1);
    let current = this.vaultPath;
    for (const part of parts) {
      current = path.join(current, part);
      const info = await lstat(current).catch(() => null);
      if (!info) return;
      if (info.isSymbolicLink() || !info.isDirectory())
        throw new Error(
          `"${relative.split(path.sep).join('/')}" passes through a link or file, so it was left untouched.`,
        );
    }
  }

  private async writeAtomic(absolutePath: string, text: string): Promise<void> {
    await this.assertNoSymlinkAncestors(absolutePath);
    const existing = await lstat(absolutePath).catch(() => null);
    if (existing?.isSymbolicLink())
      throw new Error('That path is a link to a file elsewhere, so it was left untouched.');
    const dir = path.dirname(absolutePath);
    await mkdir(dir, { recursive: true });
    const tempFile = path.join(dir, `${TEMP_PREFIX}${randomUUID().slice(0, 8)}.tmp`);
    await writeFile(tempFile, text, { encoding: 'utf8', flag: 'wx' });
    await rename(tempFile, absolutePath);
  }

  private async saveRegistry(): Promise<void> {
    const pages: Record<string, RegistryEntry> = {};
    for (const [id, placement] of [...this.layout].sort(([, a], [, b]) =>
      (a.file ?? a.folder).localeCompare(b.file ?? b.folder),
    )) {
      const page = this.state.pages[id];
      if (!page) continue;
      const entry: RegistryEntry = { id, created: page.createdAt, order: page.order };
      if (page.favorite) entry.favorite = true;
      if (page.archivedAt !== null) entry.archived = page.archivedAt;
      if (page.hideTasks) entry.hideTasks = true;
      if (page.trashedAt !== null && isInTrash(placement.folder) && dirname(placement.folder) === TRASH_DIR) {
        entry.trashed = page.trashedAt;
        if (page.parentId) entry.parent = page.parentId;
      }
      if (page.icon && (page.kind === 'canvas' || placement.file === null)) entry.icon = page.icon;
      pages[placement.file ?? placement.folder] = entry;
    }

    if (this.scanTruncated) {
      const knownIds = new Set(Object.values(pages).map((entry) => entry.id));
      for (const [key, entry] of this.oldRegistry)
        if (!(key in pages) && !knownIds.has(entry.id)) pages[key] = entry;
    }
    const registryPath = path.join(this.vaultPath, MORROW_DIR, 'workspace.json');
    const content = `${JSON.stringify({ version: 1, pages }, null, 2)}\n`;
    await this.writeAtomic(registryPath, content);
  }
}

export async function resolveVaultPath(customPath?: string): Promise<string> {
  if (customPath) {
    const resolved = path.resolve(customPath);
    const exists = await stat(resolved)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (!exists) {
      throw new Error(`Specified vault path does not exist or is not a directory: ${resolved}`);
    }
    return resolved;
  }

  if (process.env.MORROW_VAULT) {
    const resolved = path.resolve(process.env.MORROW_VAULT);
    const exists = await stat(resolved)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (exists) return resolved;
  }

  // Look for .morrow in current working directory or ancestors
  let currentDir = process.cwd();
  while (true) {
    const morrowDir = path.join(currentDir, MORROW_DIR);
    const hasMorrow = await stat(morrowDir)
      .then((s) => s.isDirectory())
      .catch(() => false);
    if (hasMorrow) return currentDir;

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) break;
    currentDir = parentDir;
  }

  // Try to read Morrow desktop vault list (absolute appData only —
  // a relative one resolves against cwd, patrol 1152 B2)
  if (path.isAbsolute(appDataDir())) {
    const vaultsJson = path.join(appDataDir(), 'vaults.json');
    try {
      const data = JSON.parse(await readFile(vaultsJson, 'utf8')) as {
        current?: string;
        recent?: Array<{ path: string }>;
      };
      if (data.current) {
        const exists = await stat(data.current)
          .then((s) => s.isDirectory())
          .catch(() => false);
        if (exists) return data.current;
      }
      if (Array.isArray(data.recent) && data.recent[0]?.path) {
        const exists = await stat(data.recent[0].path)
          .then((s) => s.isDirectory())
          .catch(() => false);
        if (exists) return data.recent[0].path;
      }
    } catch {
      // Ignored
    }
  }

  // S1: no cwd fallback. Treating whatever directory the client
  // happened to launch in (home, /) as a vault scanned and wrote
  // registry files there and exposed its tree to the caller.
  throw new Error(
    'No Morrow vault found. Pass --vault <path> (or set MORROW_VAULT), ' + 'or launch inside a vault folder.',
  );
}
