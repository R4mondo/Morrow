// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { ChronologyView, detailBodyText } from './ChronoTimetable';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const meta = (id: string, title: string, properties: Record<string, unknown>) => ({
  id, parentId: 'p', title, icon: null, kind: 'page', order: 0, createdAt: 0, updatedAt: 0,
  trashedAt: null, archivedAt: null, hideTasks: false, favorite: false, properties,
}) as never;
const parent = {
  ...(meta('p', 'Chronology', {}) as object),
  kind: 'database',
  database: { properties: [
    { id: 'party', name: 'Party', type: 'select', options: [{ id: 'both', name: 'Both' }, { id: 'aldermere', name: 'Aldermere' }] },
    { id: 'status', name: 'Status', type: 'select', options: [{ id: 'agreed', name: 'Agreed' }, { id: 'disputed', name: 'Disputed' }] },
  ], views: [] },
} as never;
describe('m2c chrono', () => {
  it('detail panel, phase ticks, both agreed', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const onOpenRow = vi.fn();
    const rows = [
      meta('1', '2025-02-14 Framework agreement signed', { date: '2025-02-14', party: 'both', status: 'agreed', source: '[[C-1]]', amount: 100 }),
      meta('2', '2025-06-01 Payment diverted', { date: '2025-06-01', party: 'aldermere', status: 'disputed' }),
      meta('3', '2025-09-01 Request for Arbitration', { date: '2025-09-01', party: 'aldermere', status: 'agreed' }),
    ];
    await act(async () => root.render(createElement(ChronologyView, {
      rows, parent, suggestion: null, work: { totalSeconds: 0, sessions: 1 },
      onAdd: vi.fn(), onOpenRow, onOpenSource: vi.fn(),
      detailText: () => 'Body text here.\n\nSource:',
      renderSelect: (_r: never, k: string) => createElement('span', null, `${k}`),
      renderDate: (_r: never, v: string) => createElement('span', null, v),
    } as never)));
    expect(host.textContent).toContain('[ Both agreed ]');
    expect(host.querySelectorAll('.ct-phase-dot').length).toBeGreaterThan(1);
    const title = [...host.querySelectorAll('.ct-event-title')].find((b) => b.textContent?.includes('Framework'))!;
    await act(async () => title.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    expect(host.querySelector('.ct-detail')).toBeTruthy();
    expect(host.querySelector('.ct-detail-title')?.textContent).toContain('Framework agreement signed');
    expect(host.textContent).toContain('Body text here.');
    // dangling "Source:" (wikilink dropped by docText) never renders
    expect(host.querySelector('.ct-detail-body')?.textContent).toBe('Body text here.');
    const next = host.querySelector('[aria-label="Next event"]')!;
    await act(async () => next.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    expect(host.querySelector('.ct-detail-title')?.textContent).toContain('Payment diverted');
    const open = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Open document'))!;
    await act(async () => open.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    expect(onOpenRow).toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })));
    expect(host.querySelector('.ct-detail')).toBeNull();
  });

  it('detailBodyText drops only the bare Source: line', () => {
    expect(detailBodyText('A\n\nSource:')).toBe('A');
    expect(detailBodyText('Source:\n\nB')).toBe('B');
    expect(detailBodyText('Source: C-1 Framework Supply Agreement')).toBe(
      'Source: C-1 Framework Supply Agreement',
    );
    expect(detailBodyText('')).toBe('');
  });
});
