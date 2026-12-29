// Word-style Simplified Ribbon for the Whoop Whoop document reader.
//
// UX & component references (see task notes for licenses):
// - Microsoft Word for the Web Simplified Ribbon & Document Modes
//   (single-row grouped toolbar, Viewing vs Editing mode indicator).
// - Tiptap UI Components (MIT, ueberdosis/tiptap-ui-components) primitive
//   composition pattern (Toolbar / ToolbarGroup / ToolbarSeparator / live
//   useEditorState buttons), implemented directly over this repo's existing
//   @tiptap/react and lucide-react dependencies.
// - Umo Editor (MIT) continuous Web Layout & ONLYOFFICE (AGPL, UX concept
//   only — no code copied) navigation/view separation.
//
// Read-only invariant: when `readOnly` is true (web demo or read-only
// evidence), editing tabs, formatting controls, and mode-switching to
// Editing are never rendered. Only genuine, implemented reading/navigation
// operations appear — no placeholder Comments or Track Changes buttons.

import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  Copy,
  Eye,
  Highlighter,
  Italic,
  List,
  ListOrdered,
  ListTree,
  Lock,
  Minus,
  MoveHorizontal,
  Pencil,
  Plus,
  Quote,
  RemoveFormatting,
  Search,
  Strikethrough,
  Underline,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { docZoomPercent, fontSizeForDocZoom } from './appearance';

type RibbonIconComponent = ComponentType<{ size?: number; strokeWidth?: number; 'aria-hidden'?: boolean }>;

/** V3 symmetric 1.5px Fluent-style curved Undo / Redo arrows. */
function FluentUndoIcon({ size = 15, strokeWidth = 1.5 }: { size?: number; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M5.75 3.5L2.75 6.25L5.75 9"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3.25 6.25H9.5C11.71 6.25 13.5 7.93 13.5 10C13.5 12.07 11.71 13.5 9.5 13.5H7.25"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FluentRedoIcon({ size = 15, strokeWidth = 1.5 }: { size?: number; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M10.25 3.5L13.25 6.25L10.25 9"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12.75 6.25H6.5C4.29 6.25 2.5 7.93 2.5 10C2.5 12.07 4.29 13.5 6.5 13.5H8.75"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export type DocRibbonMode = 'viewing' | 'editing';
type RibbonTab = 'home' | 'view';

export interface DocRibbonProps {
  editor: Editor | null;
  /** Strictly read-only (web demo / original evidence): locks mode to Viewing. */
  readOnly: boolean;
  /** Active mode for editable drafts; forced to 'viewing' when readOnly is true. */
  docMode: DocRibbonMode;
  onDocModeChange?: (mode: DocRibbonMode) => void;
  docTitle: string;
  docText: string;
  headingsCount: number;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  fontSize: number;
  onFontSize: (next: number) => void;
  wideWidth: boolean;
  onToggleWideWidth: () => void;
  onFind: () => void;
  onCopy: (text: string, label: string) => Promise<boolean>;
}

function RibbonSeparator() {
  return <span className="wr-sep" role="separator" aria-orientation="vertical" />;
}

function RibbonButton({
  icon: Icon,
  label,
  shortLabel,
  title,
  active,
  disabled,
  preserveSelection,
  onClick,
  className = '',
}: {
  icon: RibbonIconComponent;
  label: string;
  shortLabel?: string;
  title?: string;
  active?: boolean;
  disabled?: boolean;
  preserveSelection?: boolean;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`wr-btn${active ? ' is-active' : ''}${shortLabel ? ' has-label' : ''}${className ? ` ${className}` : ''}`}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      title={title ?? label}
      disabled={disabled}
      onMouseDown={preserveSelection ? (e) => e.preventDefault() : undefined}
      onClick={onClick}
    >
      <Icon size={14} strokeWidth={1.5} aria-hidden />
      {shortLabel && <span className="wr-btn-label">{shortLabel}</span>}
    </button>
  );
}

/** Read current text selection if it intersects the open document editor. */
function selectedDocText(): string {
  if (typeof document === 'undefined') return '';
  const sel = document.getSelection();
  const root = document.querySelector('.whoop-doc .ProseMirror');
  if (!sel || sel.isCollapsed || !root || sel.rangeCount === 0) return '';
  const range = sel.getRangeAt(0);
  if (!range.intersectsNode(root)) return '';
  return sel.toString().trim();
}

function setParagraphAlign(editor: Editor, align: 'left' | 'center' | 'right') {
  const value = align === 'left' ? null : align;
  const nodeType = editor.isActive('heading') ? 'heading' : 'paragraph';
  editor.chain().focus().updateAttributes(nodeType, { align: value }).run();
}

function HomeEditGroups({ editor, onFind }: { editor: Editor; onFind: () => void }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      let heading = 0;
      for (const lvl of [1, 2, 3] as const) {
        if (e.isActive('heading', { level: lvl })) {
          heading = lvl;
          break;
        }
      }
      const attrs = heading ? e.getAttributes('heading') : e.getAttributes('paragraph');
      const align = (attrs?.align as 'center' | 'right' | 'justify' | null | undefined) ?? 'left';
      return {
        canUndo: e.can().undo(),
        canRedo: e.can().redo(),
        heading,
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        underline: e.isActive('underline'),
        strike: e.isActive('strike'),
        highlight: e.isActive('highlight'),
        bulletList: e.isActive('bulletList'),
        orderedList: e.isActive('orderedList'),
        blockquote: e.isActive('blockquote'),
        align,
      };
    },
  });

  const applyHeading = (value: string) => {
    const lvl = Number(value);
    if (lvl === 1 || lvl === 2 || lvl === 3) {
      editor.chain().focus().setHeading({ level: lvl }).run();
    } else {
      editor.chain().focus().setParagraph().run();
    }
  };

  return (
    <>
      <div className="wr-group" role="group" aria-label="History">
        <RibbonButton
          icon={FluentUndoIcon}
          label="Undo"
          title="Undo (⌘Z)"
          disabled={!state.canUndo}
          preserveSelection
          onClick={() => editor.chain().focus().undo().run()}
        />
        <RibbonButton
          icon={FluentRedoIcon}
          label="Redo"
          title="Redo (⇧⌘Z)"
          disabled={!state.canRedo}
          preserveSelection
          onClick={() => editor.chain().focus().redo().run()}
        />
      </div>
      <RibbonSeparator />
      <div className="wr-group" role="group" aria-label="Paragraph style">
        <select
          className="wr-style-select"
          aria-label="Text style"
          title="Text style"
          value={String(state.heading)}
          onChange={(e) => applyHeading(e.target.value)}
        >
          <option value="0">Normal</option>
          <option value="1">Heading 1</option>
          <option value="2">Heading 2</option>
          <option value="3">Heading 3</option>
        </select>
      </div>
      <RibbonSeparator />
      <div className="wr-group" role="group" aria-label="Font formatting">
        <RibbonButton
          icon={Bold}
          label="Bold"
          title="Bold (⌘B)"
          active={state.bold}
          preserveSelection
          onClick={() => editor.chain().focus().toggleBold().run()}
        />
        <RibbonButton
          icon={Italic}
          label="Italic"
          title="Italic (⌘I)"
          active={state.italic}
          preserveSelection
          onClick={() => editor.chain().focus().toggleItalic().run()}
        />
        <RibbonButton
          icon={Underline}
          label="Underline"
          title="Underline (⌘U)"
          active={state.underline}
          preserveSelection
          onClick={() => editor.chain().focus().toggleUnderline().run()}
        />
        <RibbonButton
          icon={Strikethrough}
          label="Strikethrough"
          title="Strikethrough"
          active={state.strike}
          preserveSelection
          onClick={() => editor.chain().focus().toggleStrike().run()}
        />
        <RibbonButton
          icon={Highlighter}
          label="Highlight"
          title="Highlight"
          active={state.highlight}
          preserveSelection
          onClick={() =>
            editor
              .chain()
              .focus()
              .setHighlightColor(state.highlight ? null : 'yellow')
              .run()
          }
        />
        <RibbonButton
          icon={RemoveFormatting}
          label="Clear formatting"
          title="Clear formatting"
          preserveSelection
          onClick={() => editor.chain().focus().unsetAllMarks().run()}
        />
      </div>
      <RibbonSeparator />
      <div className="wr-group" role="group" aria-label="Paragraph layout">
        <RibbonButton
          icon={List}
          label="Bulleted list"
          title="Bulleted list"
          active={state.bulletList}
          preserveSelection
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        />
        <RibbonButton
          icon={ListOrdered}
          label="Numbered list"
          title="Numbered list"
          active={state.orderedList}
          preserveSelection
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        />
        <RibbonButton
          icon={Quote}
          label="Block quote"
          title="Block quote"
          active={state.blockquote}
          preserveSelection
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        />
        <RibbonButton
          icon={AlignLeft}
          label="Align left"
          title="Align left"
          active={state.align === 'left'}
          preserveSelection
          onClick={() => setParagraphAlign(editor, 'left')}
        />
        <RibbonButton
          icon={AlignCenter}
          label="Align center"
          title="Align center"
          active={state.align === 'center'}
          preserveSelection
          onClick={() => setParagraphAlign(editor, 'center')}
        />
        <RibbonButton
          icon={AlignRight}
          label="Align right"
          title="Align right"
          active={state.align === 'right'}
          preserveSelection
          onClick={() => setParagraphAlign(editor, 'right')}
        />
      </div>
      <RibbonSeparator />
      <div className="wr-group" role="group" aria-label="Find and replace">
        <RibbonButton
          icon={Search}
          label="Find and replace"
          shortLabel="Find"
          title="Find and replace (⌘F)"
          onClick={onFind}
        />
      </div>
    </>
  );
}

export function DocRibbon({
  editor,
  readOnly,
  docMode,
  onDocModeChange,
  docTitle,
  docText,
  headingsCount,
  outlineOpen,
  onToggleOutline,
  fontSize,
  onFontSize,
  wideWidth,
  onToggleWideWidth,
  onFind,
  onCopy,
}: DocRibbonProps) {
  const effectiveMode: DocRibbonMode = readOnly ? 'viewing' : docMode;
  const canShowEditTab = !readOnly && effectiveMode === 'editing' && Boolean(editor);
  const [tab, setTab] = useState<RibbonTab>(() => (!readOnly && effectiveMode === 'editing' ? 'home' : 'view'));
  const [copiedKind, setCopiedKind] = useState<'text' | 'cite' | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number>(0);

  // When switching between Viewing and Editing modes on an editable draft,
  // align the active ribbon tab automatically.
  const activeTab: RibbonTab = canShowEditTab ? tab : 'view';

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const flashCopied = (kind: 'text' | 'cite') => {
    setCopiedKind(kind);
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKind(null), 1600);
  };

  const handleCopyText = async () => {
    const sel = selectedDocText();
    const payload = sel || docText;
    if (!payload) return;
    const ok = await onCopy(payload, sel ? 'selected text to clipboard' : `“${docTitle}” text to clipboard`);
    if (ok) flashCopied('text');
  };

  const handleCopyCitation = async () => {
    const sel = selectedDocText();
    const citation = sel ? `“${sel}” — ${docTitle}` : docTitle;
    const ok = await onCopy(citation, `citation “${docTitle}” to clipboard`);
    if (ok) flashCopied('cite');
  };

  // Standard WAI-ARIA toolbar keyboard navigation (ArrowLeft / ArrowRight / Home / End)
  const onToolbarKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.target instanceof HTMLSelectElement) {
        if (e.key === 'Escape') {
          e.preventDefault();
          barRef.current?.focus();
        }
        return;
      }
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
      const bar = barRef.current;
      if (!bar) return;
      const items = [...bar.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled)')];
      const idx = items.indexOf(document.activeElement as HTMLElement);
      if (idx === -1 || items.length === 0) return;
      e.preventDefault();
      let nextIdx = idx;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % items.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + items.length) % items.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = items.length - 1;
      items[nextIdx]?.focus();
    },
    [],
  );

  const zoomPct = docZoomPercent(fontSize);

  return (
    <div
      ref={barRef}
      className="wr-ribbon"
      role="toolbar"
      aria-label={effectiveMode === 'editing' ? 'Document editing toolbar' : 'Document reading toolbar'}
      onKeyDown={onToolbarKeyDown}
    >
      {canShowEditTab && (
        <>
          <div className="wr-tabs" role="group" aria-label="Ribbon sections">
            <button
              type="button"
              className={`wr-tab${activeTab === 'home' ? ' is-active' : ''}`}
              aria-pressed={activeTab === 'home'}
              onClick={() => setTab('home')}
            >
              Home
            </button>
            <button
              type="button"
              className={`wr-tab${activeTab === 'view' ? ' is-active' : ''}`}
              aria-pressed={activeTab === 'view'}
              onClick={() => setTab('view')}
            >
              View
            </button>
          </div>
          <RibbonSeparator />
        </>
      )}

      {activeTab === 'home' && canShowEditTab && editor ? (
        <HomeEditGroups editor={editor} onFind={onFind} />
      ) : (
        <>
          <div className="wr-group" role="group" aria-label="Find and navigate">
            <RibbonButton
              icon={Search}
              label="Find in document"
              shortLabel="Find"
              title="Find in document (⌘F)"
              onClick={onFind}
            />
            <RibbonButton
              icon={ListTree}
              label={outlineOpen ? 'Hide navigation outline' : 'Show navigation outline'}
              shortLabel={headingsCount > 1 ? `Outline · ${headingsCount}` : 'Outline'}
              title={
                headingsCount > 0
                  ? `${outlineOpen ? 'Hide' : 'Show'} document navigation outline (${headingsCount} heading${headingsCount === 1 ? '' : 's'})`
                  : 'Document navigation outline'
              }
              active={outlineOpen}
              onClick={onToggleOutline}
            />
          </div>

          <RibbonSeparator />

          <div className="wr-group" role="group" aria-label="Copy and cite">
            <RibbonButton
              icon={copiedKind === 'text' ? Check : Copy}
              label="Copy text"
              shortLabel={copiedKind === 'text' ? 'Copied' : 'Copy'}
              title="Copy selected text, or full document text"
              active={copiedKind === 'text'}
              onClick={() => void handleCopyText()}
            />
            <RibbonButton
              icon={copiedKind === 'cite' ? Check : Quote}
              label="Copy citation"
              shortLabel={copiedKind === 'cite' ? 'Copied' : 'Cite'}
              title="Copy document reference (or selected excerpt with reference)"
              active={copiedKind === 'cite'}
              onClick={() => void handleCopyCitation()}
            />
          </div>

          <RibbonSeparator />

          <div className="wr-group" role="group" aria-label="Zoom and page width">
            <div className="wr-zoom" role="group" aria-label="Zoom">
              <RibbonButton
                icon={Minus}
                label="Zoom out"
                title="Zoom out (Ctrl/⌘ + scroll)"
                onClick={() => onFontSize(fontSize - 1)}
                className="wr-zoom-step"
              />
              <button
                type="button"
                className="wr-zoom-pct"
                aria-label={`Zoom ${zoomPct} percent, click to reset to 100 percent`}
                title="Reset zoom to 100%"
                onClick={() => onFontSize(fontSizeForDocZoom(100))}
              >
                {zoomPct}%
              </button>
              <RibbonButton
                icon={Plus}
                label="Zoom in"
                title="Zoom in (Ctrl/⌘ + scroll)"
                onClick={() => onFontSize(fontSize + 1)}
                className="wr-zoom-step"
              />
            </div>
            <RibbonButton
              icon={MoveHorizontal}
              label={wideWidth ? 'Switch to comfortable reading width' : 'Switch to wide page width'}
              shortLabel={wideWidth ? 'Wide' : 'Width'}
              title={
                wideWidth
                  ? 'Wide page width active — click for comfortable reading width'
                  : 'Comfortable reading width — click for wide layout (tables & exhibits)'
              }
              active={wideWidth}
              onClick={onToggleWideWidth}
            />
          </div>
        </>
      )}

      <span className="wr-spacer" />

      {readOnly ? (
        <span
          className="wr-mode is-viewing"
          role="status"
          aria-label="Document mode: Viewing (read-only)"
          title="Read-only viewing mode — original evidence cannot be edited here"
        >
          <Lock size={11.5} aria-hidden />
          <span>Viewing</span>
        </span>
      ) : (
        <button
          type="button"
          className={`wr-mode-btn${effectiveMode === 'editing' ? ' is-editing' : ' is-viewing'}`}
          aria-label={`Document mode: ${effectiveMode === 'editing' ? 'Editing' : 'Viewing'}. Click to switch.`}
          aria-pressed={effectiveMode === 'editing'}
          title={
            effectiveMode === 'editing'
              ? 'Editing draft — click to switch to read-only Viewing mode'
              : 'Viewing draft read-only — click to resume Editing'
          }
          onClick={() => {
            const next: DocRibbonMode = effectiveMode === 'editing' ? 'viewing' : 'editing';
            onDocModeChange?.(next);
            setTab(next === 'editing' ? 'home' : 'view');
          }}
        >
          {effectiveMode === 'editing' ? (
            <>
              <Pencil size={11.5} aria-hidden />
              <span>Editing</span>
            </>
          ) : (
            <>
              <Eye size={11.5} aria-hidden />
              <span>Viewing</span>
            </>
          )}
        </button>
      )}
    </div>
  );
}
