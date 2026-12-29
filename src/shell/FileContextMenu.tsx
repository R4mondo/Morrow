// Right-click menu for the Files tree, plus the evidence-number badge
// that sits in front of a file name. Self-contained: all styles ship
// with the component under the fo- prefix, so shell.css needs no edit
// for the swarm integration. Palette matches shell.css (paper white,
// #e2e2de hairlines, #f4f2ec hover) with the brief-57 navy for refs.
//
// Usage from Shell renderNode:
//   onContextMenu={(e) => { e.preventDefault();
//     setMenu({ x: e.clientX, y: e.clientY, page }); }}
//   {menu && <FileContextMenu x={menu.x} y={menu.y}
//     title={displayTitle(menu.page)}
//     items={fileMenuItems(menu.page, { folder: node.folder })}
//     onClose={() => setMenu(null)}
//     onAction={(action) => handleFileAction(menu.page, action)} />}
// Selecting an item calls onAction(action) and then onClose(); the
// shell does not need to close the menu itself.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { evidenceRef } from './fileops';
import type { FileMenuItem } from './fileops';

export interface FileContextMenuProps {
  /** viewport coordinates, normally e.clientX / e.clientY */
  x: number;
  y: number;
  items: FileMenuItem[];
  /** optional header, e.g. the file title the menu acts on */
  title?: string;
  onClose: () => void;
  onAction: (action: string) => void;
}

const MENU_CSS = `
.fo-menu{position:fixed;z-index:1200;min-width:216px;max-width:300px;padding:5px;background:#fff;border:1px solid #e2e2de;border-radius:10px;box-shadow:0 10px 32px rgba(28,28,30,.14),0 2px 8px rgba(28,28,30,.08);font:13px/1.35 Inter,system-ui,sans-serif;color:#1c1c1e;outline:none}
.fo-menu-title{padding:6px 9px 7px;font-size:11px;letter-spacing:.04em;color:#8a8a86;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border-bottom:1px solid #f0f0ec;margin-bottom:5px}
.fo-menu-item{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;border:0;background:none;font:inherit;text-align:left;padding:6px 9px;border-radius:6px;cursor:pointer;color:inherit}
.fo-menu-item.fo-active{background:#f4f2ec}
.fo-menu-item:focus-visible{outline:2px solid #25466a;outline-offset:-2px}
.fo-menu-item.fo-danger{color:#8c1d12}
.fo-menu-item.fo-danger.fo-active{background:#fbe3e0}
.fo-menu-item[aria-disabled="true"]{color:#b5b5b0;cursor:default}
.fo-menu-label{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fo-menu-shortcut{flex:none;font-size:11px;color:#a3a39e;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.fo-menu-sep{height:1px;background:#f0f0ec;margin:5px 4px}
.fo-ref-badge{display:inline-flex;align-items:center;justify-content:center;flex:none;min-width:2.7em;box-sizing:border-box;padding:1px 5px;border-radius:5px;background:#eaf0f6;color:#25466a;font:600 11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;letter-spacing:.01em}
.fo-ref-badge.fo-ref-conflict{background:#fdf3d7;color:#946112}
button.fo-ref-badge{border:0;cursor:pointer;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
button.fo-ref-badge:hover{background:#dce7f2}
`;

// injected once, however many menus/badges mount; the fo- prefix keeps
// it from colliding with shell.css, so it is never removed
let stylesInjected = false;
function ensureFoStyles() {
  if (stylesInjected || typeof document === 'undefined') return;
  stylesInjected = true;
  const el = document.createElement('style');
  el.dataset.foStyles = '';
  el.textContent = MENU_CSS;
  document.head.appendChild(el);
}

export function FileContextMenu({ x, y, items, title, onClose, onAction }: FileContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const firstEnabled = items.findIndex((item) => !item.disabled);
  const [active, setActive] = useState(firstEnabled);
  const [pos, setPos] = useState({ left: x, top: y });
  // the shell passes inline callbacks; hold the latest close in a ref so
  // a parent re-render does not re-run the mount effect and steal focus
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useLayoutEffect(ensureFoStyles, []);

  // keep the menu inside the viewport: flip left/up when it would spill
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(margin, Math.min(x, window.innerWidth - width - margin));
    const top = Math.max(margin, Math.min(y, window.innerHeight - height - margin));
    setPos((prev) => (prev.left === left && prev.top === top ? prev : { left, top }));
  }, [x, y, items]);

  useEffect(() => {
    itemRefs.current[firstEnabled]?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      }
    };
    // a context menu or scroll outside the menu, or a resize, dismisses it
    const dismissOutside = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) closeRef.current();
    };
    const dismiss = () => closeRef.current();
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('contextmenu', dismissOutside, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismissOutside, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('contextmenu', dismissOutside, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismissOutside, true);
    };
    // mount-once: firstEnabled is fixed for a mounted menu and closeRef
    // tracks the latest onClose, so nothing here may re-steal focus
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const moveActive = (from: number, step: 1 | -1) => {
    if (!items.length) return;
    let next = from;
    for (let i = 0; i < items.length; i++) {
      next = (next + step + items.length) % items.length;
      if (!items[next]!.disabled) break;
    }
    setActive(next);
    itemRefs.current[next]?.focus();
  };

  const choose = (item: FileMenuItem) => {
    if (item.disabled) return;
    onAction(item.action);
    onClose();
  };

  return (
    <div
      ref={menuRef}
      className="fo-menu"
      role="menu"
      aria-label={title ? `Actions for ${title}` : 'File actions'}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          moveActive(active, 1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          moveActive(active, -1);
        } else if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          const idx = e.key === 'Home' ? firstEnabled : items.map((i) => !i.disabled).lastIndexOf(true);
          if (idx >= 0) {
            setActive(idx);
            itemRefs.current[idx]?.focus();
          }
        } else if (e.key === 'Tab') {
          onClose();
        }
      }}
    >
      {title && <div className="fo-menu-title">{title}</div>}
      {items.map((item, i) => (
        <div key={`${item.action}-${i}`}>
          {item.separatorBefore && i > 0 && <div className="fo-menu-sep" role="separator" />}
          <button
            ref={(el) => {
              itemRefs.current[i] = el;
            }}
            type="button"
            role="menuitem"
            className={`fo-menu-item${i === active && !item.disabled ? ' fo-active' : ''}${item.danger ? ' fo-danger' : ''}`}
            aria-disabled={item.disabled || undefined}
            tabIndex={i === active ? 0 : -1}
            onMouseEnter={() => {
              if (!item.disabled) setActive(i);
            }}
            onClick={() => choose(item)}
          >
            <span className="fo-menu-label">{item.label}</span>
            {item.shortcut && <span className="fo-menu-shortcut">{item.shortcut}</span>}
          </button>
        </div>
      ))}
    </div>
  );
}

export interface EvidenceBadgeProps {
  /** full file title; renders nothing when it carries no reference */
  title: string;
  /** another file uses the same reference — amber conflict styling */
  conflict?: boolean;
  /** when given, the badge is a button (brief 57: click copies citation) */
  onCopy?: (canonical: string) => void;
}

/**
 * The aligned evidence-number column in front of a file name:
 *   <EvidenceBadge title={title} /> <span>{stripEvidenceRef(title)}</span>
 * Keep the full title in the row's title attribute for hover/search.
 */
export function EvidenceBadge({ title, conflict, onCopy }: EvidenceBadgeProps) {
  useLayoutEffect(ensureFoStyles, []);
  const ref = evidenceRef(title);
  if (!ref) return null;
  const className = `fo-ref-badge${conflict ? ' fo-ref-conflict' : ''}`;
  if (!onCopy) {
    return (
      <span
        className={className}
        title={conflict ? `${ref.canonical} is used by another file` : ref.canonical}
      >
        {ref.label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={className}
      title={`Copy citation ${ref.canonical}`}
      aria-label={`Copy citation ${ref.canonical}`}
      onClick={(e) => {
        e.stopPropagation();
        onCopy(ref.canonical);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {ref.label}
    </button>
  );
}
