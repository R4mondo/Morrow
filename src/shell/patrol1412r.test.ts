// Patrol 1412 registered residuals (kimi26): calendar force
// refresh joined a non-force flight and silently did nothing;
// outline dateMention with a non-string time rendered
// "[object Object]".
import { describe, expect, it } from 'vitest';
import { outlineHeadings } from './inlineRevision';

describe('1412r outline mention text', () => {
  it('dateMention non-string time does not render [object Object]', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1 },
          content: [
            { type: 'text', text: 'Hearing ' },
            { type: 'dateMention', attrs: { date: '2026-12-21', time: { hour: 9 } } },
          ],
        },
      ],
    };
    const outline = outlineHeadings(doc as never);
    expect(outline[0]!.text).toBe('Hearing 2026-12-21');
    expect(outline[0]!.text).not.toContain('[object Object]');
  });
});
